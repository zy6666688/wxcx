'use strict';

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
const { readStore, updateStore } = require('./store');
const { reserveSampleDraftsInStore } = require('./sample-draft-quota-service');
const { createBatchRequestsInStore } = require('./invoice-request-builder-runtime');
const { getTaxMappingsFromStore, getTaxPolicyRulesFromStore } = require('./tax-mapping-service');
const { resolveSellerContextInStore } = require('./seller-profile-runtime');

const MAX_BATCH_SIZE = 500;
const CLIENT_SELLER_FIELDS = new Set(['seller', 'sellerTaxpayerType', 'taxMethod', 'taxPortalLogin']);
const BULK_PATCH_FIELDS = new Set(['invoiceMedium', 'invoiceKind', 'businessScenario', 'priceMode']);

function codedError(message, statusCode, code) {
  return Object.assign(new Error(message), { statusCode, code });
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function unique(messages) {
  return [...new Set((Array.isArray(messages) ? messages : []).filter(Boolean))];
}

function assertNoClientSellerFields(input = {}) {
  const fields = Object.keys(input || {}).filter((key) => CLIENT_SELLER_FIELDS.has(key));
  if (fields.length) {
    const error = codedError('销售方及计税身份只能来自已审核的服务端档案', 400, 'CLIENT_SELLER_FIELDS_FORBIDDEN');
    error.fields = fields;
    throw error;
  }
}

function approvedSeller(store, tenantId) {
  const context = resolveSellerContextInStore(store, tenantId);
  if (!context.seller || context.verification.status !== 'approved') {
    throw codedError('主体审核通过后才能创建或确认批量样票', 403, 'SELLER_PROFILE_UNVERIFIED');
  }
  return context.seller;
}

function duplicateKey(task) {
  return buildDuplicateKey({
    tenantId: task.tenantId,
    invoiceType: task.invoiceType,
    buyer: { companyName: task.buyerName, taxNumber: task.buyerTaxNumber },
    seller: {},
    totalAmount: task.totalAmount,
    items: task.items
  });
}

function normalizeTask(input, index, options) {
  assertNoClientSellerFields(input);
  const seller = options.seller;
  const businessScenario = normalizeBusinessScenario(
    input.businessScenario || seller.defaultBusinessScenario || 'normal'
  );
  const invoiceMedium = normalizeInvoiceMedium(
    input.invoiceMedium || seller.defaultInvoiceMedium || 'digital'
  );
  const invoiceKind = normalizeInvoiceKind(input.invoiceKind || seller.defaultInvoiceKind || 'normal');
  const invoiceType = getAllTypeNames().includes(input.invoiceType)
    ? input.invoiceType
    : resolveInvoiceTypeByMode(invoiceMedium, invoiceKind);
  const scenarioFields = normalizeScenarioFields({
    ...getScenarioDefaultFields(businessScenario),
    ...(input.scenarioFields || {})
  });
  const taxMethod = normalizeTaxMethod(seller.taxMethod, seller.taxpayerType);
  const task = {
    id: input.id || createId('invoice'),
    sequence: index + 1,
    tenantId: options.tenantId,
    buyerName: String(input.buyerName || '').trim(),
    buyerTaxNumber: String(input.buyerTaxNumber || '').trim().toUpperCase(),
    buyerAddress: String(input.buyerAddress || '').trim(),
    buyerPhone: String(input.buyerPhone || '').trim(),
    buyerBankName: String(input.buyerBankName || '').trim(),
    buyerBankAccount: String(input.buyerBankAccount || '').trim(),
    invoiceType,
    invoiceMedium,
    invoiceKind,
    businessScenario,
    scenarioFields,
    businessData: input.businessData && typeof input.businessData === 'object' ? { ...input.businessData } : {},
    entryCode: String(input.entryCode || '').trim().toUpperCase(),
    customerId: String(input.customerId || '').trim(),
    sellerTaxpayerType: seller.taxpayerType,
    taxMethod,
    priceMode: normalizePriceMode(input.priceMode, input.includeTax !== false),
    businessTag: String(input.businessTag || getBusinessScenarioConfig(businessScenario).businessTag || '').trim(),
    remark: String(input.remark || '').trim(),
    special: input.special && typeof input.special === 'object' ? { ...input.special } : {},
    transport: input.transport && typeof input.transport === 'object' ? { ...input.transport } : {},
    customFields: Array.isArray(input.customFields) ? input.customFields : [],
    menuSelections: Array.isArray(input.menuSelections) ? input.menuSelections : [],
    items: Array.isArray(input.items)
      ? input.items.map((item, itemIndex) => ({
        ...item,
        id: item.id || `${input.id || `task-${index + 1}`}-item-${itemIndex + 1}`
      }))
      : []
  };
  task.includeTax = priceModeToIncludeTax(task.priceMode);
  task.items = applyTaxMappingsToItems(task.items, task.invoiceType, options.taxMappings, {
    menuSelections: task.menuSelections
  });
  const policy = resolveTaxPolicy({
    sellerTaxpayerType: seller.taxpayerType,
    businessScenario,
    taxMethod,
    itemName: task.items[0]?.name,
    invoiceKind,
    date: new Date(),
    leaseType: scenarioFields.leaseType,
    sellerIndustry: seller.industry,
    taxRegion: seller.taxRegion || seller.address,
    policyRules: options.taxPolicyRules
  });
  const inputTaxRates = unique(task.items.map((item) => String(item.taxRate || '').trim()).filter(Boolean));
  task.items = applyTaxPolicyToItems(task.items, policy);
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
    .filter((rate) => rate && rate !== policy.defaultTaxRate)
    .forEach((rate) => importWarnings.push(`原填税率 ${rate} 已按政策库锁定为 ${policy.defaultTaxRate}`));
  const scenarioErrors = missingScenarioFields(businessScenario, scenarioFields)
    .map((field) => `业务信息缺失：${field.label}`);
  const specialErrors = getSpecialFieldDefinitions(invoiceType).flatMap((field) => {
    const value = String(task.special[field.key] || '').trim();
    if (field.required && !value) return [`票面信息缺失：${field.label}`];
    if (value && Array.isArray(field.optionValues) && !field.optionValues.includes(value)) {
      return [`票面信息无效：${field.label}`];
    }
    return [];
  });
  const errors = unique(importErrors.concat(quality.errors, scenarioErrors, specialErrors));
  const warnings = unique(importWarnings.concat(
    quality.warnings,
    policy.requiresIssuerConfirmation ? [`${policy.reason}，需审核员确认适用条件。`] : []
  ));
  return {
    ...task,
    items: calculation.items,
    taxPolicyVersion: policy.version,
    taxPolicySource: policy.source,
    taxRateLocked: true,
    importErrors,
    importWarnings,
    errors,
    warnings,
    qualitySummary: errors.length
      ? `${errors.length} 项必须修改`
      : (warnings.length ? `${warnings.length} 项需要人工核对` : quality.summary),
    status: errors.length ? 'invalid' : 'ready',
    totalWithoutTax: calculation.amountWithoutTax,
    totalTax: calculation.taxAmount,
    totalAmount: calculation.amountWithTax,
    totalUppercase: moneyToChinese(calculation.amountWithTax)
  };
}

function buildOptions(store, tenantId) {
  return {
    tenantId,
    seller: approvedSeller(store, tenantId),
    taxMappings: getTaxMappingsFromStore(store),
    taxPolicyRules: getTaxPolicyRulesFromStore(store)
  };
}

function summarize(batch) {
  const seen = new Map();
  batch.tasks.forEach((task) => {
    if (task.errors.length) return;
    const key = duplicateKey(task);
    if (seen.has(key)) task.warnings.push(`疑似与第 ${seen.get(key)} 张重复，请人工确认`);
    else seen.set(key, task.sequence);
  });
  batch.taskCount = batch.tasks.length;
  batch.readyCount = batch.tasks.filter((task) => task.status === 'ready').length;
  batch.invalidCount = batch.taskCount - batch.readyCount;
  batch.warningCount = batch.tasks.filter((task) => task.warnings.length).length;
  batch.totalAmount = batch.tasks.reduce((sum, task) => sum + Number(task.totalAmount || 0), 0).toFixed(2);
  batch.status = batch.invalidCount ? 'needs_review' : 'ready';
  batch.updatedAt = new Date().toISOString();
  batch.quotaEstimate = { edition: 'free_sample', newSampleCount: batch.readyCount, paymentRequired: false };
  return batch;
}

function buildBatch(accountId, tenantId, input, options) {
  const sourceTasks = Array.isArray(input.tasks) ? input.tasks : [];
  if (!sourceTasks.length) throw codedError('批次至少需要一张样票', 400, 'BATCH_EMPTY');
  if (sourceTasks.length > MAX_BATCH_SIZE) {
    throw codedError(`单批最多 ${MAX_BATCH_SIZE} 张样票`, 400, 'BATCH_LIMIT_EXCEEDED');
  }
  const now = new Date().toISOString();
  return summarize({
    id: createId('batch'),
    accountId,
    tenantId,
    productMode: 'sample_only',
    name: String(input.name || `批量样票 ${new Date().toLocaleDateString('zh-CN')}`).trim(),
    createdAt: now,
    updatedAt: now,
    importReport: input.importReport || null,
    tasks: sourceTasks.map((task, index) => normalizeTask(task, index, options))
  });
}

function refreshBatch(batch, options) {
  batch.tasks = batch.tasks.map((task, index) => {
    const safe = { ...task, items: (task.items || []).map((item) => ({ ...item })) };
    delete safe.seller;
    delete safe.sellerTaxpayerType;
    delete safe.taxMethod;
    delete safe.taxPortalLogin;
    return normalizeTask(safe, index, options);
  });
  return summarize(batch);
}

function normalizeBulkPatch(input = {}) {
  return Object.fromEntries(Object.entries(input)
    .filter(([key, value]) => BULK_PATCH_FIELDS.has(key) && value !== undefined && value !== '')
    .map(([key, value]) => [key, String(value).trim()]));
}

function findBatch(store, accountId, tenantId, batchId) {
  const batch = (store.batches || []).find((item) => (
    item.id === batchId && item.tenantId === tenantId && item.accountId === accountId
  ));
  if (!batch) throw codedError('批次不存在', 404, 'BATCH_NOT_FOUND');
  return batch;
}

function assertEditable(batch) {
  if (batch.status === 'submitted') throw codedError('已提交批次不能修改', 409, 'BATCH_ALREADY_SUBMITTED');
}

function requestForTask(store, batch, task) {
  return (store.invoiceRequests || []).find((request) => (
    request.tenantId === batch.tenantId
    && request.sourceBatchId === batch.id
    && request.sourceTaskId === task.id
  ));
}

async function createBatch(accountId, tenantId, input, internal = {}) {
  return updateStore((store) => {
    const tasks = (Array.isArray(input.tasks) ? input.tasks : []).map((task) => {
      if (internal.source !== 'import') return task;
      const safe = { ...task };
      CLIENT_SELLER_FIELDS.forEach((field) => delete safe[field]);
      return safe;
    });
    const batch = buildBatch(accountId, tenantId, { ...input, tasks }, buildOptions(store, tenantId));
    store.batches = store.batches || [];
    store.batches.unshift(batch);
    store.batches = store.batches.slice(0, 200);
    return batch;
  });
}

async function getBatch(accountId, tenantId, batchId) {
  return findBatch(await readStore(), accountId, tenantId, batchId);
}

async function listBatches(accountId, tenantId) {
  return (await readStore()).batches
    .filter((batch) => batch.tenantId === tenantId && batch.accountId === accountId)
    .map(({ tasks, ...summary }) => summary);
}

async function updateBatchTask(accountId, tenantId, batchId, taskId, input = {}) {
  assertNoClientSellerFields(input);
  return updateStore((store) => {
    const batch = findBatch(store, accountId, tenantId, batchId);
    assertEditable(batch);
    const index = batch.tasks.findIndex((task) => task.id === taskId);
    if (index < 0) throw codedError('样票任务不存在', 404, 'BATCH_TASK_NOT_FOUND');
    batch.tasks[index] = {
      ...batch.tasks[index],
      ...input,
      id: taskId,
      items: Array.isArray(input.items) ? input.items : batch.tasks[index].items
    };
    return refreshBatch(batch, buildOptions(store, tenantId));
  });
}

async function bulkUpdateBatchTasks(accountId, tenantId, batchId, input = {}) {
  const rawPatch = input.patch || input;
  assertNoClientSellerFields(rawPatch);
  const patch = normalizeBulkPatch(rawPatch);
  if (!Object.keys(patch).length) throw codedError('没有可批量应用的字段', 400, 'BATCH_PATCH_EMPTY');
  return updateStore((store) => {
    const batch = findBatch(store, accountId, tenantId, batchId);
    assertEditable(batch);
    const ids = new Set((Array.isArray(input.taskIds) ? input.taskIds : []).map(String).filter(Boolean));
    const statuses = new Set((Array.isArray(input.statuses) ? input.statuses : []).map(String).filter(Boolean));
    let updatedCount = 0;
    batch.tasks = batch.tasks.map((task) => {
      const selected = ids.size ? ids.has(task.id) : (statuses.size ? statuses.has(task.status) : true);
      if (!selected) return task;
      updatedCount += 1;
      const next = { ...task, ...patch };
      if (patch.invoiceMedium || patch.invoiceKind) {
        next.invoiceType = resolveInvoiceTypeByMode(next.invoiceMedium, next.invoiceKind);
      }
      return next;
    });
    if (!updatedCount) throw codedError('当前筛选范围没有可更新的样票', 400, 'BATCH_PATCH_NO_MATCH');
    return { batch: refreshBatch(batch, buildOptions(store, tenantId)), updatedCount };
  });
}

async function confirmBatch(accountId, tenantId, batchId, paymentOrderId) {
  if (paymentOrderId) throw codedError('样票版不接受支付订单', 403, 'PRODUCT_SAMPLE_ONLY');
  return updateStore((store) => {
    const batch = findBatch(store, accountId, tenantId, batchId);
    approvedSeller(store, tenantId);
    if (batch.status === 'submitted') {
      return { batch, submitted: false, message: '批次已提交，本次未重复创建样票' };
    }
    if (batch.invalidCount > 0) {
      throw codedError('批次中仍有错误样票，请修正后再提交', 409, 'BATCH_INVALID_TASKS');
    }
    const newRequestCount = batch.tasks.filter((task) => !requestForTask(store, batch, task)).length;
    reserveSampleDraftsInStore(store, tenantId, newRequestCount);
    const invoiceRequests = createBatchRequestsInStore(store, batch);
    batch.status = 'submitted';
    batch.submittedAt = new Date().toISOString();
    batch.updatedAt = batch.submittedAt;
    batch.tasks.forEach((task) => {
      task.status = 'submitted';
      const request = requestForTask(store, batch, task);
      if (!request) return;
      task.invoiceRequestId = request.id;
      task.requestNo = request.requestNo;
      task.issuerStatus = request.status;
    });
    return { batch, invoiceRequests, submitted: true, message: '批量样票已创建' };
  });
}

function buildBatchResults(store, batch) {
  const requests = new Map((store.invoiceRequests || [])
    .filter((request) => request.tenantId === batch.tenantId && request.sourceBatchId === batch.id)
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
        sampleStatus: request.status || task.issuerStatus || '',
        sampleRevision: request.sampleRevision || 0,
        samplePreview: request.samplePreview || null,
        blockReason: request.rejectionReason || ''
      };
    })
  };
}

async function getBatchResults(accountId, tenantId, batchId) {
  const store = await readStore();
  return buildBatchResults(store, findBatch(store, accountId, tenantId, batchId));
}

module.exports = {
  MAX_BATCH_SIZE,
  buildBatch,
  bulkUpdateBatchTasks,
  confirmBatch,
  createBatch,
  getBatch,
  getBatchResults,
  listBatches,
  updateBatchTask
};
