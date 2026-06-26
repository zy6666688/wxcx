const { calculateInvoice, normalizePriceMode, priceModeToIncludeTax } = require('../../utils/invoice-calculator');
const { moneyToChinese } = require('../../utils/money-uppercase');
const { auditInvoice } = require('../../utils/invoice-quality');
const { getAllTypeNames } = require('../../utils/invoice-types-config');
const { buildDuplicateKey } = require('../../utils/invoice-submission-safety');
const { applyTaxMappingsToItems } = require('../../utils/tax-mapping-config');
const {
  getBusinessScenarioConfig,
  getScenarioDefaultFields,
  missingScenarioFields,
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium,
  normalizeScenarioFields
} = require('../../utils/business-scenario-config');
const { applyTaxPolicyToItems, normalizeTaxMethod, resolveTaxPolicy } = require('../../utils/tax-policy');
const { updateStore, readStore } = require('./store');
const { createBatchRequestsInStore } = require('./invoice-request-service');
const { getTaxMappingsFromStore, getTaxPolicyRulesFromStore } = require('./tax-mapping-service');

const MAX_BATCH_SIZE = 500;

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function getUnitPrice(count) {
  if (count <= 20) return 2;
  if (count <= 100) return 1.5;
  if (count <= 500) return 1;
  return 0;
}

function buildQuote(invoiceCount) {
  const unitPrice = getUnitPrice(invoiceCount);
  const serviceFee = Math.round(invoiceCount * unitPrice * 100) / 100;
  return {
    currency: 'CNY',
    invoiceCount,
    unitPrice: unitPrice.toFixed(2),
    serviceFee: serviceFee.toFixed(2),
    externalApiFee: '0.00',
    totalFee: serviceFee.toFixed(2),
    description: invoiceCount <= 20
      ? '标准批量价'
      : invoiceCount <= 100
        ? '成长批量价'
        : '规模批量价'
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
  const errors = unique(importErrors.concat(quality.errors, scenarioErrors));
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

async function confirmBatch(accountId, tenantId, batchId, paymentOrderId) {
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
      return { batch, charged: false, message: '批次已提交，本次未重复扣费' };
    }
    if (batch.invalidCount > 0) {
      const error = new Error('批次中仍有错误发票，请修正后再提交');
      error.statusCode = 409;
      throw error;
    }
    const paymentOrder = store.paymentOrders.find(
      (order) => order.id === paymentOrderId
        && order.tenantId === tenantId
        && order.batchId === batchId
    );
    if (!paymentOrder || paymentOrder.status !== 'PAID') {
      const error = new Error('服务费尚未支付，不能提交开票');
      error.statusCode = 402;
      error.code = 'PAYMENT_REQUIRED';
      throw error;
    }
    const expectedAmountFen = Math.round(Number(batch.quote.totalFee) * 100);
    if (paymentOrder.amountFen !== expectedAmountFen) {
      const error = new Error('支付订单金额与当前批次不一致，请重新下单');
      error.statusCode = 409;
      throw error;
    }
    if (paymentOrder.consumedAt) {
      const error = new Error('支付订单已被其他提交使用');
      error.statusCode = 409;
      throw error;
    }
    paymentOrder.status = 'CONSUMED';
    paymentOrder.consumedAt = new Date().toISOString();
    paymentOrder.updatedAt = paymentOrder.consumedAt;
    batch.status = 'submitted';
    batch.submittedAt = new Date().toISOString();
    batch.updatedAt = batch.submittedAt;
    batch.tasks.forEach((task) => {
      task.status = 'submitted';
    });
    const invoiceRequests = createBatchRequestsInStore(store, batch);
    return {
      batch,
      invoiceRequests,
      charged: true,
      payment: {
        orderId: paymentOrder.id,
        amount: (paymentOrder.amountFen / 100).toFixed(2),
        mode: paymentOrder.mode
      },
      message: '批量开票申请已提交'
    };
  });
}

function createDemoTasks() {
  return [
    {
      buyerName: '苏州星河信息科技有限公司',
      buyerTaxNumber: '91320505MA27FGHJK2',
      buyerAddress: '苏州市高新区科技城科创路18号',
      invoiceType: '增值税电子普通发票',
      includeTax: true,
      items: [
        { name: '*信息技术服务*技术服务费', specification: '标准服务', unit: '项', quantity: 1, unitPrice: 1060, taxRate: '6%' }
      ]
    },
    {
      buyerName: '江苏云帆商务服务有限公司',
      buyerTaxNumber: '91320115MA25LMNPQ3',
      buyerAddress: '南京市江宁区创新大道66号',
      buyerPhone: '025-88886666',
      buyerBankName: '中国建设银行南京江宁支行',
      buyerBankAccount: '6217000000000000000',
      invoiceType: '增值税专用发票',
      includeTax: true,
      items: [
        { name: '*现代服务*代理记账费', specification: '年度服务', unit: '项', quantity: 1, unitPrice: 3000, taxRate: '6%' }
      ]
    },
    {
      buyerName: '待修正客户有限公司',
      buyerTaxNumber: '123',
      invoiceType: '增值税电子普通发票',
      includeTax: true,
      items: [
        { name: '', unit: '项', quantity: 1, unitPrice: 800, taxRate: '6%' }
      ]
    }
  ];
}

module.exports = {
  MAX_BATCH_SIZE,
  buildBatch,
  buildQuote,
  confirmBatch,
  createBatch,
  createDemoTasks,
  getBatch,
  listBatches
  ,
  updateBatchTask
};
