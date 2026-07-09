const { calculateInvoice, normalizePriceMode, priceModeToIncludeTax } = require('../../utils/invoice-calculator');
const { moneyToChinese } = require('../../utils/money-uppercase');
const { auditInvoice } = require('../../utils/invoice-quality');
const { getAllTypeNames, getSpecialFieldDefinitions } = require('../../utils/invoice-types-config');
const { buildDuplicateKey } = require('../../utils/invoice-submission-safety');
const { applyTaxMappingsToItems } = require('../../utils/tax-mapping-config');
const {
  getBusinessScenarioConfig,
  getScenarioDefaultFields,
  missingScenarioFields,
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium,
  normalizeScenarioFields,
  resolveInvoiceTypeByMode
} = require('../../utils/business-scenario-config');
const { applyTaxPolicyToItems, normalizeTaxMethod, resolveTaxPolicy } = require('../../utils/tax-policy');
const { updateStore, readStore } = require('./store');
const { updateBusinessState } = require('./repositories/business-repository');
const { isSampleOnly } = require('./product-mode');
const { reserveSampleDraftsInStore } = require('./sample-draft-quota-service');
const { createBatchRequestsInStore } = require('./invoice-request-builder-runtime');
const { getTaxMappingsFromStore, getTaxPolicyRulesFromStore } = require('./tax-mapping-service');

const MAX_BATCH_SIZE = 500;

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function buildQuote(invoiceCount) {
  return {
    billingMode: 'subscription_quota',
    invoiceCount,
    description: '批量导入不按张报价；正式蓝票按当前月度套餐额度逐张预留和核销。'
  };
}

function unique(messages) {
  return [...new Set((Array.isArray(messages) ? messages : []).filter(Boolean))];
}

function duplicateKey(task, calculation) {
  return buildDuplicateKey({
    tenantId: task.tenantId || '',
    invoiceType: task.invoiceType,
    buyer: {
      companyName: task.buyerName,
      taxNumber: task.buyerTaxNumber
    },
    seller: {},
    totalAmount: calculation.totalAmount || calculation.amountWithTax,
    items: task.items
  });
}

function normalizeTask(input, index, options = {}) {
  const sellerProfile = options.sellerProfile || {};
  const businessScenario = normalizeBusinessScenario(input.businessScenario || sellerProfile.defaultBusinessScenario || 'normal');
  const invoiceMedium = normalizeInvoiceMedium(input.invoiceMedium || sellerProfile.defaultInvoiceMedium || 'digital');
  const invoiceKind = normalizeInvoiceKind(input.invoiceKind || sellerProfile.defaultInvoiceKind || 'normal');
  const scenarioFields = normalizeScenarioFields({
    ...getScenarioDefaultFields(businessScenario),
    ...(input.scenarioFields || {})
  });
  const sellerTaxpayerType = input.sellerTaxpayerType || sellerProfile.taxpayerType || 'general';
  const taxMethod = normalizeTaxMethod(input.taxMethod || sellerProfile.taxMethod, sellerTaxpayerType);
  const task = {
    id: input.id || createId('invoice'),
    sequence: index + 1,
    buyerName: String(input.buyerName || '').trim(),
    buyerTaxNumber: String(input.buyerTaxNumber || '').trim().toUpperCase(),
    buyerAddress: String(input.buyerAddress || '').trim(),
    buyerPhone: String(input.buyerPhone || '').trim(),
    buyerBankName: String(input.buyerBankName || '').trim(),
    buyerBankAccount: String(input.buyerBankAccount || '').trim(),
    invoiceType: (() => {
      const allTypes = getAllTypeNames();
      if (input.invoiceType && allTypes.includes(input.invoiceType)) return input.invoiceType;
      return '增值税电子普通发票';
    })(),
    invoiceMedium,
    invoiceKind,
    businessScenario,
    scenarioFields,
    entryCode: String(input.entryCode || '').trim().toUpperCase(),
    customerId: String(input.customerId || '').trim(),
    sellerTaxpayerType,
    taxMethod,
    priceMode: normalizePriceMode(input.priceMode, input.includeTax !== false),
    includeTax: priceModeToIncludeTax(normalizePriceMode(input.priceMode, input.includeTax !== false)),
    businessTag: String(input.businessTag || getBusinessScenarioConfig(businessScenario).businessTag || '').trim(),
    remark: String(input.remark || '').trim(),
    special: input.special && typeof input.special === 'object' ? { ...input.special } : {},
    transport: input.transport && typeof input.transport === 'object' ? { ...input.transport } : {},
    customFields: Array.isArray(input.customFields) ? input.customFields : [],
    invoiceRequestId: String(input.invoiceRequestId || '').trim(),
    requestNo: String(input.requestNo || '').trim(),
    issuerStatus: String(input.issuerStatus || '').trim(),
    menuSelections: Array.isArray(input.menuSelections) ? input.menuSelections : [],
    items: Array.isArray(input.items)
      ? input.items.map((item, itemIndex) => ({
        ...item,
        id: item.id || `${input.id || `task-${index + 1}`}-item-${itemIndex + 1}`
      }))
      : []
  };
  task.items = applyTaxMappingsToItems(task.items, task.invoiceType, options.taxMappings || [], {
    menuSelections: task.menuSelections
  });
  const taxPolicy = resolveTaxPolicy({
    sellerTaxpayerType: task.sellerTaxpayerType,
    businessScenario: task.businessScenario,
    taxMethod: task.taxMethod,
    itemName: task.items[0] && task.items[0].name,
    invoiceKind: task.invoiceKind,
    date: new Date(),
    leaseType: task.scenarioFields.leaseType,
    sellerIndustry: options.sellerProfile.industry,
    taxRegion: options.sellerProfile.taxRegion || options.sellerProfile.address,
    policyRules: options.taxPolicyRules
  });
  const inputTaxRates = unique(task.items.map((item) => String(item.taxRate || '').trim()).filter(Boolean));
  task.items = applyTaxPolicyToItems(task.items, taxPolicy);
  task.taxPolicyVersion = taxPolicy.version;
  task.taxPolicySource = taxPolicy.source;
  task.taxRateLocked = true;
  const policyWarnings = taxPolicy.requiresIssuerConfirmation
    ? [`${taxPolicy.reason}，需开票员确认适用条件。`]
    : [];
  const calculation = calculateInvoice(task.items, task.priceMode);
  const quality = auditInvoice({
    checkSeller: false,
    buyer: task,
    invoiceType: task.invoiceType,
    items: calculation.items,
    totalWithoutTax: calculation.amountWithoutTax,
    totalTax: calculation.taxAmount,
    totalAmount: calculation.amountWithTax,
    special: task.special,
    transport: task.transport
  });
  const importErrors = unique(input.importErrors || input.errors);
  const importWarnings = unique(input.importWarnings || input.warnings);
  inputTaxRates
    .filter((rate) => rate && rate !== taxPolicy.defaultTaxRate)
    .forEach((rate) => importWarnings.push(`原填税率 ${rate} 已按政策库锁定为 ${taxPolicy.defaultTaxRate}`));
  const scenarioErrors = missingScenarioFields(task.businessScenario, task.scenarioFields)
    .map((field) => `业务信息缺失：${field.label}`);
  const specialErrors = getSpecialFieldDefinitions(task.invoiceType).flatMap((field) => {
    const value = String(task.special[field.key] || '').trim();
    if (field.required && !value) return [`票面信息缺失：${field.label}`];
    if (value && Array.isArray(field.optionValues) && !field.optionValues.includes(value)) {
      return [`票面信息无效：${field.label}`];
    }
    return [];
  });
  const errors = unique(importErrors.concat(quality.errors, scenarioErrors, specialErrors));
  const warnings = unique(importWarnings.concat(quality.warnings, policyWarnings));
  return {
    ...task,
    items: calculation.items,
    importErrors,
    importWarnings,
    errors,
    warnings,
    qualitySummary: errors.length
      ? `${errors.length} 项必须修改`
      : warnings.length
        ? `${warnings.length} 项需要人工核对`
        : quality.summary,
    status: errors.length ? 'invalid' : 'ready',
    totalWithoutTax: calculation.amountWithoutTax,
    totalTax: calculation.taxAmount,
    totalAmount: calculation.amountWithTax,
    totalUppercase: moneyToChinese(calculation.amountWithTax)
  };
}

function buildBatch(accountId, tenantId, input, options = {}) {
  const sourceTasks = Array.isArray(input.tasks) ? input.tasks : [];
  if (!sourceTasks.length) {
    const error = new Error('批次至少需要一张发票');
    error.statusCode = 400;
    throw error;
  }
  if (sourceTasks.length > MAX_BATCH_SIZE) {
    const error = new Error(`单批最多 ${MAX_BATCH_SIZE} 张发票`);
    error.statusCode = 400;
    throw error;
  }
  const tasks = sourceTasks.map((task, index) => ({
    ...normalizeTask(task, index, options),
    tenantId
  }));
  const seen = new Map();
  tasks.forEach((task) => {
    if (task.errors.length) return;
    const key = duplicateKey(task, task);
    if (seen.has(key)) {
      task.warnings.push(`疑似与第 ${seen.get(key)} 张重复，请人工确认`);
    } else {
      seen.set(key, task.sequence);
    }
  });
  const readyCount = tasks.filter((task) => task.status === 'ready').length;
  const invalidCount = tasks.length - readyCount;
  const totalAmount = tasks.reduce((sum, task) => sum + Number(task.totalAmount), 0);
  return {
    id: createId('batch'),
    accountId,
    tenantId,
    name: String(input.name || `批量开票 ${new Date().toLocaleDateString('zh-CN')}`).trim(),
    status: invalidCount ? 'needs_review' : 'ready',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    taskCount: tasks.length,
    readyCount,
    invalidCount,
    warningCount: tasks.filter((task) => task.warnings.length).length,
    totalAmount: totalAmount.toFixed(2),
    quote: buildQuote(readyCount),
    importReport: input.importReport || null,
    tasks
  };
}

function refreshBatch(batch, options = {}) {
  const sourceTasks = batch.tasks.map((task) => ({
    ...task,
    items: task.items.map((item) => ({ ...item }))
  }));
  batch.tasks = sourceTasks.map((task, index) => ({
    ...normalizeTask(task, index, options),
    tenantId: batch.tenantId
  }));
  const seen = new Map();
  batch.tasks.forEach((task) => {
    if (task.errors.length) return;
    const key = duplicateKey(task, task);
    if (seen.has(key)) task.warnings.push(`疑似与第 ${seen.get(key)} 张重复，请人工确认`);
    else seen.set(key, task.sequence);
  });
  batch.taskCount = batch.tasks.length;
  batch.readyCount = batch.tasks.filter((task) => task.status === 'ready').length;
  batch.invalidCount = batch.taskCount - batch.readyCount;
  batch.warningCount = batch.tasks.filter((task) => task.warnings.length).length;
  batch.totalAmount = batch.tasks
    .reduce((sum, task) => sum + Number(task.totalAmount), 0)
    .toFixed(2);
  batch.quote = buildQuote(batch.readyCount);
  batch.status = batch.invalidCount ? 'needs_review' : 'ready';
  batch.updatedAt = new Date().toISOString();
  return batch;
}

const BULK_PATCH_FIELDS = new Set(['invoiceMedium', 'invoiceKind', 'businessScenario', 'priceMode']);

function normalizeBulkPatch(input = {}) {
  return Object.fromEntries(
    Object.entries(input)
      .filter(([key, value]) => BULK_PATCH_FIELDS.has(key) && value !== undefined && value !== '')
      .map(([key, value]) => [key, String(value).trim()])
  );
}

async function createBatch(accountId, tenantId, input) {
  return updateStore((store) => {
    const batch = buildBatch(accountId, tenantId, input, {
      taxMappings: getTaxMappingsFromStore(store),
      taxPolicyRules: getTaxPolicyRulesFromStore(store),
      sellerProfile: (store.sellerProfiles || {})[tenantId] || {}
    });
    store.batches.unshift(batch);
    store.batches = store.batches.slice(0, 200);
    return batch;
  });
}

function belongsToTenant(batch, tenantId, accountId) {
  return batch.tenantId === tenantId || (!batch.tenantId && batch.accountId === accountId);
}

function requestForTask(store, batch, task) {
  return (store.invoiceRequests || []).find((request) => (
    request.sourceBatchId === batch.id && request.sourceTaskId === task.id
  ));
}

function buildBatchResults(store, batch) {
  const sampleOnly = isSampleOnly();
  const requests = new Map((store.invoiceRequests || [])
    .filter((request) => request.sourceBatchId === batch.id)
    .map((request) => [request.sourceTaskId, request]));
  return {
    batch: {
      id: batch.id,
      name: batch.name,
      status: batch.status,
      taskCount: batch.taskCount,
      submittedAt: batch.submittedAt || ''
    },
    results: (batch.tasks || []).map((task) => {
      const request = requests.get(task.id) || {};
      return {
        taskId: task.id,
        sequence: task.sequence,
        buyerName: task.buyerName,
        totalAmount: task.totalAmount,
        taskStatus: task.status,
        invoiceRequestId: request.id || task.invoiceRequestId || '',
        requestNo: request.requestNo || task.requestNo || '',
        issuerStatus: request.status || task.issuerStatus || '',
        sampleRevision: request.sampleRevision || 0,
        samplePreview: request.samplePreview || null,
        formalInvoiceNumber: sampleOnly ? '' : request.formalInvoiceNumber || '',
        formalInvoiceUrl: sampleOnly ? '' : request.formalInvoiceUrl || '',
        formalInvoiceFileId: sampleOnly ? '' : request.formalInvoiceFileId || '',
        failureReason: request.issueFailureReason || request.rejectionReason || request.manualActionRequired || ''
      };
    })
  };
}

async function getBatch(accountId, tenantId, batchId) {
  const store = await readStore();
  const batch = store.batches.find(
    (item) => item.id === batchId && belongsToTenant(item, tenantId, accountId)
  );
  if (!batch) {
    const error = new Error('批次不存在');
    error.statusCode = 404;
    throw error;
  }
  return batch;
}

async function listBatches(accountId, tenantId) {
  const store = await readStore();
  return store.batches
    .filter((batch) => belongsToTenant(batch, tenantId, accountId))
    .map(({ tasks, ...summary }) => summary);
}

async function updateBatchTask(accountId, tenantId, batchId, taskId, input) {
  return updateStore((store) => {
    const batch = store.batches.find(
      (item) => item.id === batchId && belongsToTenant(item, tenantId, accountId)
    );
    if (!batch) {
      const error = new Error('批次不存在');
      error.statusCode = 404;
      throw error;
    }
    if (batch.status === 'submitted') {
      const error = new Error('已提交批次不能修改');
      error.statusCode = 409;
      throw error;
    }
    const index = batch.tasks.findIndex((task) => task.id === taskId);
    if (index < 0) {
      const error = new Error('发票任务不存在');
      error.statusCode = 404;
      throw error;
    }
    batch.tasks[index] = {
      ...batch.tasks[index],
      ...input,
      id: taskId,
      items: Array.isArray(input.items) ? input.items : batch.tasks[index].items
    };
    return refreshBatch(batch, {
      taxMappings: getTaxMappingsFromStore(store),
      taxPolicyRules: getTaxPolicyRulesFromStore(store),
      sellerProfile: (store.sellerProfiles || {})[tenantId] || {}
    });
  });
}

async function bulkUpdateBatchTasks(accountId, tenantId, batchId, input = {}) {
  return updateStore((store) => {
    const batch = store.batches.find(
      (item) => item.id === batchId && belongsToTenant(item, tenantId, accountId)
    );
    if (!batch) {
      const error = new Error('批次不存在');
      error.statusCode = 404;
      throw error;
    }
    if (batch.status === 'submitted') {
      const error = new Error('已提交批次不能修改');
      error.statusCode = 409;
      throw error;
    }
    const patch = normalizeBulkPatch(input.patch || input);
    if (!Object.keys(patch).length) {
      const error = new Error('没有可批量应用的字段');
      error.statusCode = 400;
      throw error;
    }
    const ids = new Set((Array.isArray(input.taskIds) ? input.taskIds : []).map(String).filter(Boolean));
    const statuses = new Set((Array.isArray(input.statuses) ? input.statuses : []).map(String).filter(Boolean));
    const shouldPatch = (task) => (
      ids.size ? ids.has(task.id) : (statuses.size ? statuses.has(task.status) : true)
    );
    let count = 0;
    batch.tasks = batch.tasks.map((task) => {
      if (!shouldPatch(task)) return task;
      count += 1;
      const next = { ...task, ...patch };
      if (patch.invoiceMedium || patch.invoiceKind) {
        next.invoiceType = resolveInvoiceTypeByMode(next.invoiceMedium, next.invoiceKind);
      }
      return next;
    });
    if (!count) {
      const error = new Error('当前筛选范围没有可更新的发票');
      error.statusCode = 400;
      throw error;
    }
    const refreshed = refreshBatch(batch, {
      taxMappings: getTaxMappingsFromStore(store),
      taxPolicyRules: getTaxPolicyRulesFromStore(store),
      sellerProfile: (store.sellerProfiles || {})[tenantId] || {}
    });
    return { batch: refreshed, updatedCount: count };
  });
}

async function confirmBatch(accountId, tenantId, batchId, paymentOrderId, repositoryOptions = {}) {
  return updateBusinessState((store) => {
    const batch = store.batches.find(
      (item) => item.id === batchId && belongsToTenant(item, tenantId, accountId)
    );
    if (!batch) {
      const error = new Error('批次不存在');
      error.statusCode = 404;
      throw error;
    }
    if (batch.status === 'submitted') {
      return { batch, submitted: false, charged: false, message: '批次已提交，本次未重复提交' };
    }
    if (batch.invalidCount > 0) {
      const error = new Error('批次中仍有错误发票，请修正后再提交');
      error.statusCode = 409;
      throw error;
    }
    if (paymentOrderId) {
      const error = new Error('批量页面已取消按张支付；请先购买月度套餐，再提交批量样票申请');
      error.statusCode = 409;
      error.code = 'BATCH_PER_INVOICE_PAYMENT_REMOVED';
      throw error;
    }
    if (isSampleOnly()) {
      const newRequestCount = batch.tasks.filter((task) => !requestForTask(store, batch, task)).length;
      reserveSampleDraftsInStore(store, tenantId, newRequestCount);
    }
    batch.status = 'submitted';
    batch.submittedAt = new Date().toISOString();
    batch.updatedAt = batch.submittedAt;
    batch.tasks.forEach((task) => {
      task.status = 'submitted';
    });
    const invoiceRequests = createBatchRequestsInStore(store, batch);
    batch.tasks.forEach((task) => {
      const request = requestForTask(store, batch, task);
      if (!request) return;
      task.invoiceRequestId = request.id;
      task.requestNo = request.requestNo;
      task.issuerStatus = request.status;
    });
    return {
      batch,
      invoiceRequests,
      submitted: true,
      charged: false,
      payment: null,
      message: '批量开票申请已提交'
    };
  }, {
    directScope: {
      client: repositoryOptions.client,
      tenantId,
      batchId,
      readCollections: ['batches', 'invoiceRequests', 'sellerProfiles', 'tenantSettings'],
      writeCollections: [
        'batches', 'invoiceRequests', 'tenantSettings', 'invoiceRequestEvents', 'auditEvents'
      ]
    }
  });
}

async function getBatchResults(accountId, tenantId, batchId) {
  const store = await readStore();
  const batch = store.batches.find(
    (item) => item.id === batchId && belongsToTenant(item, tenantId, accountId)
  );
  if (!batch) throw Object.assign(new Error('批次不存在'), { statusCode: 404 });
  return buildBatchResults(store, batch);
}

async function getIssuerBatchResults(identity = {}, batchId) {
  const store = await readStore();
  const batch = store.batches.find((item) => (
    item.id === batchId && (identity.allTenants || item.tenantId === identity.tenantId)
  ));
  if (!batch) throw Object.assign(new Error('批次不存在'), { statusCode: 404 });
  return buildBatchResults(store, batch);
}

module.exports = {
  MAX_BATCH_SIZE,
  buildBatch,
  buildQuote,
  confirmBatch,
  createBatch,
  getBatch,
  getBatchResults,
  getIssuerBatchResults,
  listBatches,
  bulkUpdateBatchTasks,
  updateBatchTask
};
