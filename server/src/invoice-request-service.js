const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { publish } = require('./issuance-events');
const {
  buildStatusMessage,
  createMessageInStore,
  listRequestMessages
} = require('./client-message-service');
const {
  bindAttachmentsToRequestInStore,
  listInvoiceFilesForRequest,
  listRequestAttachments
} = require('./attachment-service');
const { buildDuplicateKey } = require('../../utils/invoice-submission-safety');
const { applyTaxMappingsToItems } = require('../../utils/tax-mapping-config');
const { calculateInvoice, normalizePriceMode, priceModeToIncludeTax } = require('../../utils/invoice-calculator');
const { moneyToChinese } = require('../../utils/money-uppercase');
const {
  getBusinessScenarioConfig,
  getScenarioDefaultFields,
  getScenarioFieldDefinitions,
  missingScenarioFields,
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium,
  normalizeScenarioFields,
  resolveInvoiceTypeByMode
} = require('../../utils/business-scenario-config');
const { applyTaxPolicyToItems, normalizeTaxMethod, resolveTaxPolicy } = require('../../utils/tax-policy');
const {
  applyInvoicePolicy,
  assertInvoicePolicyPassed,
  normalizeMenuSelections
} = require('./invoice-policy-service');
const { getTaxMappingsFromStore, getTaxPolicyRulesFromStore } = require('./tax-mapping-service');
const { upsertCustomerTemplateInStore } = require('./invoice-memory-service');

const STATUS_LABELS = {
  draft: '草稿',
  submitted: '客户已提交',
  pending: '待接收',
  claimed: '已认领',
  needs_customer_info: '等待客户补资料',
  reviewing: '审核中',
  ready_to_issue: '待开票',
  issuing: '开票中',
  issue_failed: '开票失败待处理',
  cancelled: '已取消',
  rejected: '已退回',
  issued: '已开票'
};

const ALLOWED_STATUSES = Object.keys(STATUS_LABELS);

function hasFormalInvoiceFile(request) {
  return Boolean(
    request.formalInvoiceUrl
    || (Array.isArray(request.formalInvoiceFileIds) && request.formalInvoiceFileIds.length)
  );
}

function clientNextAction(request) {
  const status = request.status;
  const hasFile = hasFormalInvoiceFile(request);
  if (status === 'rejected' || status === 'needs_customer_info') {
    return {
      nextAction: 'supplement',
      nextActionLabel: '请补充资料',
      nextActionDetail: request.rejectionReason || request.manualActionRequired || '请按会计说明补充资料，上传后会重新进入审核。'
    };
  }
  if (status === 'issue_failed') {
    return {
      nextAction: 'supplement',
      nextActionLabel: '请按提示补资料',
      nextActionDetail: request.manualActionRequired || '开票暂未成功，会计正在处理；如需资料会在这里提示。'
    };
  }
  if (status === 'ready_to_issue' || status === 'issuing') {
    return {
      nextAction: 'issue',
      nextActionLabel: '等待开票',
      nextActionDetail: '资料已通过，会计正在税务系统开票。'
    };
  }
  if (status === 'issued') {
    return {
      nextAction: hasFile ? 'completed' : 'upload_file',
      nextActionLabel: hasFile ? '正式发票可下载' : '已开票，等待文件回传',
      nextActionDetail: hasFile ? '正式发票文件已回传，可在申请详情下载。' : '会计已完成开票，正在补充正式发票文件。'
    };
  }
  return {
    nextAction: 'review',
    nextActionLabel: '等待会计审核',
    nextActionDetail: '会计将核对购买方、项目、税率、科目和附件。'
  };
}

function decorateClientRequest(request) {
  const { auditTrail, ...item } = request;
  const next = clientNextAction(item);
  return {
    ...item,
    ...next,
    canSupplement: next.nextAction === 'supplement',
    canDownloadInvoice: item.status === 'issued' && hasFormalInvoiceFile(item)
  };
}

function findRequestCustomer(store, request) {
  const entryCode = String(request.entryCode || '').toUpperCase();
  return (store.tenantCustomers || []).find((customer) => (
    customer.tenantId === request.tenantId
    && (
      (request.customerId && customer.id === request.customerId)
      || (entryCode && String(customer.entryCode || '').toUpperCase() === entryCode)
    )
  ));
}

function requestCustomerSnapshot(customer, request) {
  if (!customer) {
    return {
      id: request.customerId || '',
      entryCode: request.entryCode || ''
    };
  }
  return {
    id: customer.id,
    entryCode: customer.entryCode || '',
    companyName: customer.companyName || '',
    taxNumber: customer.taxNumber || '',
    address: customer.address || '',
    phone: customer.phone || '',
    bankName: customer.bankName || '',
    bankAccount: customer.bankAccount || '',
    defaultBusinessScenario: customer.defaultBusinessScenario || '',
    defaultInvoiceMedium: customer.defaultInvoiceMedium || '',
    defaultInvoiceKind: customer.defaultInvoiceKind || '',
    taxMethod: customer.taxMethod || '',
    tags: customer.tags || [],
    note: customer.note || ''
  };
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function createRequestNo(store) {
  const date = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const values = Object.fromEntries(date.map((part) => [part.type, part.value]));
  const prefix = `INV-${values.year}${values.month}${values.day}-`;
  const sequence = store.invoiceRequests
    .filter((item) => String(item.requestNo || '').startsWith(prefix))
    .length + 1;
  return `${prefix}${String(sequence).padStart(6, '0')}`;
}

function normalizeParty(input = {}) {
  return {
    companyName: String(input.companyName || input.name || '').trim(),
    taxNumber: String(input.taxNumber || '').trim().toUpperCase(),
    address: String(input.address || '').trim(),
    phone: String(input.phone || '').trim(),
    bankName: String(input.bankName || '').trim(),
    bankAccount: String(input.bankAccount || '').trim(),
    headerType: String(input.headerType || '').trim()
  };
}

function normalizeItems(items = [], defaultPriceMode = 'tax_included') {
  return items.map((item, index) => ({
    sequence: index + 1,
    name: String(item.name || '').trim(),
    specification: String(item.specification || '').trim(),
    unit: String(item.unit || '').trim(),
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    priceMode: normalizePriceMode(item.priceMode || defaultPriceMode, item.includeTax !== false),
    enteredUnitPrice: String(item.enteredUnitPrice || item.unitPrice || '').trim(),
    enteredAmount: String(item.enteredAmount || item.amount || '0.00'),
    standardUnitPrice: String(item.standardUnitPrice || item.unitPrice || '').trim(),
    amountWithoutTax: String(item.amountWithoutTax || '0.00'),
    taxRate: String(item.taxRate || ''),
    taxAmount: String(item.taxAmount || '0.00'),
    amount: String(item.amount || '0.00'),
    amountWithTax: String(item.amountWithTax || item.amount || '0.00'),
    taxClassificationCode: String(item.taxClassificationCode || '').trim(),
    taxClassificationName: String(item.taxClassificationName || '').trim(),
    accountSubjectCode: String(item.accountSubjectCode || '').trim(),
    accountSubjectName: String(item.accountSubjectName || '').trim(),
    mappingSource: String(item.mappingSource || '').trim(),
    mappingConfidence: Number(item.mappingConfidence || 0),
    memoryTemplateId: String(item.memoryTemplateId || '').trim(),
    memoryTemplateKey: String(item.memoryTemplateKey || '').trim()
  }));
}

function normalizeSubmissionChecks(checks = []) {
  if (!Array.isArray(checks)) return [];
  return checks.slice(0, 20).map((item) => ({
    key: String(item.key || '').trim().slice(0, 60),
    title: String(item.title || '').trim().slice(0, 80),
    status: String(item.status || '').trim().slice(0, 20),
    detail: String(item.detail || '').trim().slice(0, 300),
    blocking: Boolean(item.blocking || item.status === 'blocked')
  }));
}

function normalizeBuyerMeta(input = {}) {
  return {
    headerType: String(input.headerType || '').trim().slice(0, 30),
    verified: Boolean(input.verified),
    selectedCompanyId: String(input.selectedCompanyId || '').trim().slice(0, 120),
    sourceLabel: String(input.sourceLabel || '').trim().slice(0, 80),
    matchStatus: String(input.matchStatus || '').trim().slice(0, 200),
    verifiedAt: String(input.verifiedAt || '').trim().slice(0, 40)
  };
}

function normalizeAdjustment(input = {}) {
  if (!input || typeof input !== 'object' || !(input.key || input.adjustmentType)) return null;
  return {
    key: String(input.key || input.adjustmentType || '').trim().slice(0, 80),
    label: String(input.label || '商业折扣').trim().slice(0, 80),
    grossAmount: String(input.grossAmount || ''),
    discountAmount: String(input.discountAmount || ''),
    netAmount: String(input.netAmount || ''),
    discountLines: Array.isArray(input.discountLines)
      ? input.discountLines.map((line) => ({
        itemId: String(line.itemId || '').trim().slice(0, 120),
        itemName: String(line.itemName || '').trim().slice(0, 120),
        taxRate: String(line.taxRate || '').trim().slice(0, 20),
        grossAmount: String(line.grossAmount || ''),
        discountAmount: String(line.discountAmount || ''),
        netAmount: String(line.netAmount || '')
      })).slice(0, 100)
      : [],
    sourceIds: Array.isArray(input.sourceIds) ? input.sourceIds.map(String).slice(0, 10) : [],
    warnings: Array.isArray(input.warnings) ? input.warnings.map(String).slice(0, 10) : []
  };
}

function normalizeTextList(input = [], limit = 30) {
  return Array.isArray(input)
    ? input.map((item) => String(item || '').trim()).filter(Boolean).slice(0, limit)
    : [];
}

function normalizeSourceChannel(input, source = {}) {
  const value = String(input || '').trim();
  if (value) return value.slice(0, 40);
  if (source.type === 'batch') return 'batch';
  return 'manual';
}

function resolveRequestTaxContext(store, identity, input, now) {
  const sellerProfile = (store.sellerProfiles || {})[identity.tenantId] || {};
  const invoiceMedium = normalizeInvoiceMedium(input.invoiceMedium || sellerProfile.defaultInvoiceMedium || 'digital');
  const invoiceKind = normalizeInvoiceKind(input.invoiceKind || sellerProfile.defaultInvoiceKind || 'normal');
  const businessScenario = normalizeBusinessScenario(input.businessScenario || sellerProfile.defaultBusinessScenario || 'normal');
  const scenarioFields = normalizeScenarioFields({
    ...getScenarioDefaultFields(businessScenario),
    ...(input.scenarioFields || {})
  });
  const taxMethod = normalizeTaxMethod(input.taxMethod || sellerProfile.taxMethod, input.sellerTaxpayerType || sellerProfile.taxpayerType);
  const policy = resolveTaxPolicy({
    sellerTaxpayerType: input.sellerTaxpayerType || sellerProfile.taxpayerType,
    businessScenario,
    taxMethod,
    itemName: (input.items || [])[0] && (input.items || [])[0].name,
    invoiceKind,
    date: now,
    leaseType: scenarioFields.leaseType,
    sellerIndustry: sellerProfile.industry,
    taxRegion: sellerProfile.taxRegion || sellerProfile.address,
    policyRules: getTaxPolicyRulesFromStore(store)
  });
  return {
    invoiceMedium,
    invoiceKind,
    businessScenario,
    scenarioFields,
    taxMethod,
    policy
  };
}

function appendAudit(request, action, operator, detail = '') {
  request.auditTrail.push({
    id: createId('audit'),
    action,
    operator: String(operator || 'system'),
    detail: String(detail || ''),
    createdAt: new Date().toISOString()
  });
}

function buildRequest(store, identity, input, source = {}) {
  const now = new Date().toISOString();
  const priceMode = normalizePriceMode(input.priceMode, input.includeTax !== false);
  const taxContext = resolveRequestTaxContext(store, identity, input, now);
  const invoiceType = String(input.invoiceType || resolveInvoiceTypeByMode(
    taxContext.invoiceMedium,
    taxContext.invoiceKind
  ));
  const lockedItems = applyTaxPolicyToItems(input.items || [], taxContext.policy);
  const calculation = calculateInvoice(lockedItems, priceMode);
  const request = {
    id: createId('request'),
    requestNo: createRequestNo(store),
    accountId: identity.accountId,
    tenantId: identity.tenantId,
    source: source.type || 'single',
    sourceBatchId: source.batchId || '',
    sourceTaskId: source.taskId || '',
    status: 'pending',
    statusLabel: STATUS_LABELS.pending,
    invoiceType,
    invoiceMedium: taxContext.invoiceMedium,
    invoiceKind: taxContext.invoiceKind,
    businessScenario: taxContext.businessScenario,
    scenarioFields: taxContext.scenarioFields,
    priceMode: calculation.priceMode,
    includeTax: priceModeToIncludeTax(calculation.priceMode),
    businessTag: String(input.businessTag || getBusinessScenarioConfig(taxContext.businessScenario).businessTag || '').trim(),
    entryCode: String(input.entryCode || '').trim().toUpperCase(),
    customerId: String(input.customerId || '').trim(),
    sellerTaxpayerType: taxContext.policy.sellerTaxpayerType,
    taxMethod: taxContext.policy.taxMethod,
    taxPolicyVersion: taxContext.policy.version,
    taxPolicySource: taxContext.policy.source,
    taxRateLocked: true,
    taxRateOverrideReason: String(input.taxRateOverrideReason || '').trim(),
    buyer: normalizeParty(input.buyer || input),
    seller: normalizeParty(input.seller || {}),
    items: normalizeItems(calculation.items || [], calculation.priceMode),
    totalWithoutTax: calculation.amountWithoutTax,
    totalTax: calculation.taxAmount,
    totalAmount: calculation.amountWithTax,
    totalUppercase: moneyToChinese(calculation.amountWithTax || '0'),
    remark: String(input.remark || input.buyer?.remark || '').trim(),
    special: input.special && typeof input.special === 'object' ? input.special : {},
    transport: input.transport && typeof input.transport === 'object' ? input.transport : {},
    adjustment: normalizeAdjustment(input.adjustment),
    evidenceChecklist: normalizeTextList(input.evidenceChecklist),
    riskPrompts: normalizeTextList(input.riskPrompts),
    warnings: Array.isArray(input.warnings) ? input.warnings : [],
    sourceChannel: normalizeSourceChannel(input.sourceChannel, source),
    menuSelections: normalizeMenuSelections(input.menuSelections),
    buyerMeta: normalizeBuyerMeta(input.buyerMeta || {}),
    submissionChecks: normalizeSubmissionChecks(input.submissionChecks),
    submissionSummary: input.submissionSummary && typeof input.submissionSummary === 'object'
      ? {
        blockingCount: Number(input.submissionSummary.blockingCount || 0),
        warningCount: Number(input.submissionSummary.warningCount || 0),
        passedCount: Number(input.submissionSummary.passedCount || 0),
        allPassed: Boolean(input.submissionSummary.allPassed)
      }
      : { blockingCount: 0, warningCount: 0, passedCount: 0, allPassed: true },
    attachmentIds: Array.isArray(input.attachmentIds) ? input.attachmentIds.map(String).slice(0, 50) : [],
    policyChecks: [],
    claimedBy: '',
    claimedAt: '',
    rejectionReason: '',
    issueFailureReason: '',
    manualActionRequired: '',
    formalInvoiceNumber: '',
    formalInvoiceUrl: '',
    issuerProvider: {
      mode: 'manual',
      providerName: '',
      status: 'not_submitted',
      statusLabel: '未提交服务商',
      externalTaskId: '',
      submittedAt: '',
      updatedAt: '',
      completedAt: '',
      lastErrorCode: '',
      lastErrorMessage: ''
    },
    createdAt: now,
    updatedAt: now,
    auditTrail: []
  };
  request.riskControl = {
    duplicateKey: buildDuplicateKey(request),
    duplicateOf: '',
    duplicateCheckedAt: now
  };
  appendAudit(request, 'submitted', identity.accountId, '客户端提交开票申请');
  return request;
}

function validateRequest(input) {
  if (!input.invoiceType) {
    const error = new Error('发票类型不能为空');
    error.statusCode = 400;
    error.code = 'INVOICE_REQUIRED_FIELDS_MISSING';
    throw error;
  }
  if (!input.buyer?.companyName) {
    const error = new Error('购买方名称不能为空');
    error.statusCode = 400;
    error.code = 'BUYER_NOT_VERIFIED';
    throw error;
  }
  if (!input.seller?.companyName) {
    const error = new Error('销售方名称不能为空');
    error.statusCode = 400;
    error.code = 'SELLER_PROFILE_INVALID';
    throw error;
  }
  if (!Array.isArray(input.items) || !input.items.length) {
    const error = new Error('至少需要一条商品明细');
    error.statusCode = 400;
    error.code = 'INVOICE_ITEMS_INVALID';
    throw error;
  }
  if (Number(input.totalAmount) <= 0) {
    const error = new Error('价税合计必须大于 0');
    error.statusCode = 400;
    error.code = 'INVOICE_AMOUNT_INVALID';
    throw error;
  }
  if (Array.isArray(input.submissionChecks)
    && input.submissionChecks.some((item) => item.blocking || item.status === 'blocked')) {
    const error = new Error('提交前检查仍有阻断项');
    error.statusCode = 400;
    error.code = 'SUBMISSION_BLOCKED';
    throw error;
  }
}

async function createInvoiceRequest(identity, input) {
  validateRequest(input);
  const request = await updateBusinessState((store) => {
    const menuSelections = normalizeMenuSelections(input.menuSelections);
    const inputWithMappings = {
      ...input,
      menuSelections,
      items: applyTaxMappingsToItems(
        input.items || [],
        input.invoiceType,
        getTaxMappingsFromStore(store),
        { menuSelections }
      )
    };
    const created = buildRequest(store, identity, inputWithMappings);
    const policyResult = applyInvoicePolicy(store, created);
    assertInvoicePolicyPassed(policyResult);
    const duplicate = store.invoiceRequests.find((item) => (
      item.tenantId === created.tenantId
      && ((item.riskControl && item.riskControl.duplicateKey) || buildDuplicateKey(item)) === created.riskControl.duplicateKey
      && item.status !== 'rejected'
    ));
    if (duplicate) {
      const error = new Error(`检测到疑似重复开票申请：${duplicate.requestNo}`);
      error.statusCode = 409;
      error.code = 'INVOICE_DUPLICATE_RISK';
      throw error;
    }
    bindAttachmentsToRequestInStore(store, created, input.attachmentIds);
    store.invoiceRequests.unshift(created);
    store.invoiceRequests = store.invoiceRequests.slice(0, 5000);
    return created;
  });
  publish('invoice-request', { action: 'created', request });
  return request;
}

function createBatchRequestsInStore(store, batch) {
  const seller = store.sellerProfiles[batch.tenantId] || {};
  const created = [];
  batch.tasks.forEach((task) => {
    const existing = store.invoiceRequests.find(
      (item) => item.sourceBatchId === batch.id && item.sourceTaskId === task.id
    );
    if (existing) {
      created.push(existing);
      return;
    }
    const request = buildRequest(
      store,
      { accountId: batch.accountId, tenantId: batch.tenantId },
      {
        invoiceType: task.invoiceType,
        invoiceMedium: task.invoiceMedium,
        invoiceKind: task.invoiceKind,
        businessScenario: task.businessScenario,
        scenarioFields: task.scenarioFields,
        entryCode: task.entryCode,
        customerId: task.customerId,
        sellerTaxpayerType: task.sellerTaxpayerType,
        taxMethod: task.taxMethod,
        includeTax: task.includeTax,
        priceMode: task.priceMode,
        businessTag: task.businessTag,
        buyer: {
          companyName: task.buyerName,
          taxNumber: task.buyerTaxNumber,
          address: task.buyerAddress,
          phone: task.buyerPhone,
          bankName: task.buyerBankName,
          bankAccount: task.buyerBankAccount
        },
        seller,
        items: task.items,
        totalWithoutTax: task.totalWithoutTax,
        totalTax: task.totalTax,
        totalAmount: task.totalAmount,
        totalUppercase: task.totalUppercase,
        remark: task.remark,
        special: task.special,
        transport: task.transport,
        warnings: task.warnings,
        sourceChannel: 'batch',
        menuSelections: task.menuSelections || [],
        buyerMeta: {
          headerType: 'company',
          verified: true,
          selectedCompanyId: task.buyerTaxNumber || task.buyerName,
          sourceLabel: '批量导入人工确认',
          matchStatus: `批量第 ${task.sequence} 张已包含购买方全称和税号`,
          verifiedAt: batch.submittedAt || new Date().toISOString()
        }
      },
      { type: 'batch', batchId: batch.id, taskId: task.id }
    );
    const policyResult = applyInvoicePolicy(store, request);
    assertInvoicePolicyPassed(policyResult);
    const duplicate = store.invoiceRequests.find((item) => (
      item.tenantId === request.tenantId
      && item.status !== 'rejected'
      && item.id !== request.id
      && ((item.riskControl && item.riskControl.duplicateKey) || buildDuplicateKey(item)) === request.riskControl.duplicateKey
    ));
    if (duplicate) {
      const error = new Error(`第 ${task.sequence} 张疑似重复开票申请：${duplicate.requestNo}`);
      error.statusCode = 409;
      error.code = 'INVOICE_DUPLICATE_RISK';
      throw error;
    }
    store.invoiceRequests.unshift(request);
    created.push(request);
  });
  store.invoiceRequests = store.invoiceRequests.slice(0, 5000);
  return created;
}

async function listClientRequests(identity) {
  const store = await readBusinessState();
  return store.invoiceRequests
    .filter((item) => item.tenantId === identity.tenantId)
    .map(decorateClientRequest);
}

async function listIssuerRequests(filters = {}) {
  const store = await readBusinessState();
  const identity = filters.identity || {};
  return store.invoiceRequests.filter((item) => {
    if (identity && !identity.allTenants && identity.tenantId && item.tenantId !== identity.tenantId) return false;
    if (filters.status && item.status !== filters.status) return false;
    const keyword = String(filters.keyword || '').trim().toLowerCase();
    if (keyword) {
      const haystack = [
        item.requestNo,
        item.buyer?.companyName,
        item.buyer?.taxNumber,
        item.seller?.companyName
      ].join(' ').toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });
}

async function getIssuerRequest(requestId, identity = {}) {
  const store = await readBusinessState();
  const request = store.invoiceRequests.find((item) => item.id === requestId);
  if (!request || (!identity.allTenants && identity.tenantId && request.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  }
  const automationContext = buildAutomationContext(request);
  const customerProfile = requestCustomerSnapshot(findRequestCustomer(store, request), request);
  return {
    ...request,
    customerProfile,
    memoryMatch: automationContext.memoryMatch,
    searchMatch: automationContext.searchMatch,
    riskSummary: automationContext.riskSummary,
    scenarioFieldDetails: automationContext.scenarioFieldDetails,
    missingFields: automationContext.missingFields,
    issuerChecklist: automationContext.issuerChecklist,
    clientMessages: await listRequestMessages(requestId),
    attachments: await listRequestAttachments(requestId),
    invoiceFiles: await listInvoiceFilesForRequest(
      identity.allTenants ? identity : { ...identity, tenantId: request.tenantId },
      requestId
    )
  };
}

function buildAutomationContext(request) {
  const scenarioFields = request.scenarioFields || {};
  const scenarioFieldDetails = getScenarioFieldDefinitions(request.businessScenario)
    .map((field) => ({
      key: field.key,
      label: field.label,
      required: Boolean(field.required),
      value: String(scenarioFields[field.key] || '').trim(),
      missing: field.required && !String(scenarioFields[field.key] || '').trim()
    }));
  const missingFields = [
    ...missingScenarioFields(request.businessScenario, scenarioFields)
      .map((field) => ({ key: field.key, label: field.label, source: 'businessScenario' })),
    ...(request.submissionChecks || [])
      .filter((check) => check.status === 'blocked')
      .map((check) => ({ key: check.key, label: check.title, detail: check.detail, source: 'submissionCheck' }))
  ];
  const item = (request.items || [])[0] || {};
  const policySources = Array.isArray(request.taxPolicySource)
    ? request.taxPolicySource
    : String(request.taxPolicySource || '').split(',').map((source) => source.trim()).filter(Boolean);
  return {
    memoryMatch: {
      sourceChannel: request.sourceChannel || '',
      usedHistory: request.sourceChannel === 'history_memory',
      usedTemplate: Boolean(item.memoryTemplateId || item.memoryTemplateKey),
      templateId: item.memoryTemplateId || '',
      templateKey: item.memoryTemplateKey || ''
    },
    searchMatch: {
      itemName: item.name || '',
      mappingSource: item.mappingSource || '',
      mappingConfidence: item.mappingConfidence || 0,
      taxClassificationCode: item.taxClassificationCode || '',
      taxClassificationName: item.taxClassificationName || '',
      accountSubjectCode: item.accountSubjectCode || '',
      accountSubjectName: item.accountSubjectName || ''
    },
    riskSummary: {
      taxRateLocked: request.taxRateLocked !== false,
      taxRate: item.taxRate || '',
      taxPolicyVersion: request.taxPolicyVersion || '',
      taxPolicySource: policySources,
      requiresIssuerConfirmation: (request.policyChecks || []).some((check) => check.status === 'warning')
        || missingFields.length > 0,
      notes: (request.policyChecks || []).map((check) => check.detail || check.title).filter(Boolean)
    },
    scenarioFieldDetails,
    missingFields,
    issuerChecklist: [
      '核对购买方全称和税号',
      '核对业务场景必填资料',
      '核对锁定税率和政策来源',
      '核对税收分类编码和会计科目',
      '核对附件后再进入自动化开票'
    ]
  };
}

async function getIssuerAutomationPayload(requestId, identity = {}) {
  const request = await getIssuerRequest(requestId, identity);
  const automationContext = buildAutomationContext(request);
  return {
    payload: {
      id: request.id,
      requestNo: request.requestNo,
      invoiceType: request.invoiceType,
      invoiceMedium: request.invoiceMedium,
      invoiceKind: request.invoiceKind,
      status: request.status,
      statusLabel: request.statusLabel,
      source: request.source,
      sourceChannel: request.sourceChannel,
      sourceBatchId: request.sourceBatchId,
      sourceTaskId: request.sourceTaskId,
      entryCode: request.entryCode,
      customerId: request.customerId,
      businessScenario: request.businessScenario,
      scenarioFields: request.scenarioFields || {},
      transport: request.transport || {},
      special: request.special || {},
      adjustment: request.adjustment || null,
      businessTag: request.businessTag || '',
      sellerTaxpayerType: request.sellerTaxpayerType,
      taxMethod: request.taxMethod,
      taxPolicyVersion: request.taxPolicyVersion,
      taxPolicySource: request.taxPolicySource,
      taxRateLocked: request.taxRateLocked,
      priceMode: request.priceMode,
      customer: request.customerProfile || {
        id: request.customerId || '',
        entryCode: request.entryCode || ''
      },
      buyer: request.buyer,
      buyerMeta: request.buyerMeta || {},
      seller: request.seller,
      items: request.items,
      menuSelections: request.menuSelections || [],
      totals: {
        amountWithoutTax: request.totalWithoutTax,
        taxAmount: request.totalTax,
        amountWithTax: request.totalAmount,
        uppercase: request.totalUppercase
      },
      remark: request.remark || '',
      attachments: request.attachments || [],
      evidenceChecklist: request.evidenceChecklist || [],
      riskPrompts: request.riskPrompts || [],
      submissionChecks: request.submissionChecks || [],
      policyChecks: request.policyChecks || [],
      memoryMatch: automationContext.memoryMatch,
      searchMatch: automationContext.searchMatch,
      riskSummary: automationContext.riskSummary,
      scenarioFieldDetails: automationContext.scenarioFieldDetails,
      missingFields: automationContext.missingFields,
      issuerChecklist: automationContext.issuerChecklist
    }
  };
}

async function applyIssuerAutomationResult(requestId, input = {}, identity = {}) {
  const status = String(input.status || '').trim();
  const operator = input.operator || identity.displayName || identity.accountId || 'automation';
  if (status === 'issued' || input.success === true) {
    return {
      request: await updateIssuerRequest(requestId, {
        operator,
        status: 'issued',
        action: 'automation_issued',
        formalInvoiceNumber: input.formalInvoiceNumber,
        formalInvoiceUrl: input.formalInvoiceUrl,
        formalInvoiceFileId: input.formalInvoiceFileId,
        detail: '自动化开票程序回写已开票'
      }, identity)
    };
  }
  return {
    request: await updateIssuerRequest(requestId, {
      operator,
      status: 'issue_failed',
      action: 'automation_failed',
      issueFailureReason: input.issueFailureReason || input.errorMessage || '自动化开票失败',
      manualActionRequired: input.manualActionRequired || '请开票员人工核对后重试',
      detail: '自动化开票程序回写失败'
    }, identity)
  };
}

async function supplementClientRequest(identity, requestId, input = {}) {
  const updated = await updateBusinessState((store) => {
    const item = store.invoiceRequests.find((entry) => (
      entry.id === requestId
      && entry.tenantId === identity.tenantId
      && entry.accountId === identity.accountId
    ));
    if (!item) throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    if (item.status === 'issued') {
      const error = new Error('已开票申请不能再补资料');
      error.statusCode = 409;
      error.code = 'ISSUER_ALREADY_ISSUED';
      throw error;
    }
    if (input.buyer && typeof input.buyer === 'object') {
      item.buyer = { ...item.buyer, ...normalizeParty({ ...item.buyer, ...input.buyer }) };
    }
    if (input.seller && typeof input.seller === 'object') {
      item.seller = { ...item.seller, ...normalizeParty({ ...item.seller, ...input.seller }) };
    }
    if (input.buyerMeta && typeof input.buyerMeta === 'object') {
      item.buyerMeta = normalizeBuyerMeta({ ...item.buyerMeta, ...input.buyerMeta });
    }
    if (input.special && typeof input.special === 'object') {
      item.special = { ...item.special, ...input.special };
    }
    if (input.transport && typeof input.transport === 'object') {
      item.transport = { ...item.transport, ...input.transport };
    }
    if (typeof input.remark === 'string') item.remark = input.remark.trim();
    if (Array.isArray(input.attachmentIds)) {
      const nextIds = Array.from(new Set([
        ...(item.attachmentIds || []),
        ...input.attachmentIds.map(String)
      ])).slice(0, 50);
      item.attachmentIds = nextIds;
      bindAttachmentsToRequestInStore(store, item, nextIds);
    }
    item.status = 'needs_customer_info';
    item.statusLabel = STATUS_LABELS.needs_customer_info;
    item.updatedAt = new Date().toISOString();
    appendAudit(item, 'client_supplemented', identity.accountId, '客户补充开票资料');
    return item;
  });
  publish('invoice-request', { action: 'updated', request: updated });
  return updated;
}

async function resubmitClientRequest(identity, requestId, input = {}) {
  const updated = await updateBusinessState((store) => {
    const item = store.invoiceRequests.find((entry) => (
      entry.id === requestId
      && entry.tenantId === identity.tenantId
      && entry.accountId === identity.accountId
    ));
    if (!item) throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    if (item.status === 'issued') {
      const error = new Error('已开票申请不能重复提交');
      error.statusCode = 409;
      error.code = 'ISSUER_ALREADY_ISSUED';
      throw error;
    }
    if (input.buyer || input.seller || input.buyerMeta || input.special || input.transport || input.attachmentIds) {
      if (input.buyer && typeof input.buyer === 'object') {
        item.buyer = { ...item.buyer, ...normalizeParty({ ...item.buyer, ...input.buyer }) };
      }
      if (input.seller && typeof input.seller === 'object') {
        item.seller = { ...item.seller, ...normalizeParty({ ...item.seller, ...input.seller }) };
      }
      if (input.buyerMeta && typeof input.buyerMeta === 'object') {
        item.buyerMeta = normalizeBuyerMeta({ ...item.buyerMeta, ...input.buyerMeta });
      }
      if (input.special && typeof input.special === 'object') item.special = { ...item.special, ...input.special };
      if (input.transport && typeof input.transport === 'object') item.transport = { ...item.transport, ...input.transport };
      if (Array.isArray(input.attachmentIds)) {
        item.attachmentIds = Array.from(new Set([
          ...(item.attachmentIds || []),
          ...input.attachmentIds.map(String)
        ])).slice(0, 50);
        bindAttachmentsToRequestInStore(store, item, item.attachmentIds);
      }
    }
    const policyResult = applyInvoicePolicy(store, item);
    assertInvoicePolicyPassed(policyResult);
    item.status = 'pending';
    item.statusLabel = STATUS_LABELS.pending;
    item.rejectionReason = '';
    item.issueFailureReason = '';
    item.manualActionRequired = '';
    item.updatedAt = new Date().toISOString();
    appendAudit(item, 'client_resubmitted', identity.accountId, '客户补资料后重新提交');
    return item;
  });
  publish('invoice-request', { action: 'updated', request: updated });
  return updated;
}

async function updateIssuerRequest(requestId, input, identity = {}) {
  let statusMessage = null;
  const request = await updateBusinessState((store) => {
    const item = store.invoiceRequests.find((entry) => entry.id === requestId);
    if (!item || (!identity.allTenants && identity.tenantId && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    }
    const operator = String(input.operator || '').trim();
    if (!operator) throw Object.assign(new Error('请输入开票员姓名'), { statusCode: 400 });
    const status = String(input.status || item.status);
    if (!ALLOWED_STATUSES.includes(status)) {
      throw Object.assign(new Error('不支持的申请状态'), { statusCode: 400 });
    }
    if (item.claimedBy && input.action === 'claim' && item.claimedBy !== operator) {
      throw Object.assign(new Error(`任务已被 ${item.claimedBy} 认领`), { statusCode: 409 });
    }
    if (input.action === 'claim') {
      item.claimedBy = operator;
      item.claimedAt = item.claimedAt || new Date().toISOString();
    }
    if (status === 'rejected' && !String(input.rejectionReason || '').trim()) {
      throw Object.assign(new Error('退回时必须填写原因'), { statusCode: 400 });
    }
    if (status === 'issued') {
      if (!String(input.formalInvoiceNumber || '').trim()) {
        throw Object.assign(new Error('标记已开票前必须填写正式发票号码'), { statusCode: 400 });
      }
      const formalInvoiceFileId = String(input.formalInvoiceFileId || '').trim();
      const formalInvoiceUrl = String(input.formalInvoiceUrl || '').trim();
      if (!formalInvoiceUrl && !formalInvoiceFileId) {
        throw Object.assign(new Error('标记已开票前必须填写正式发票文件地址或上传正式发票文件'), { statusCode: 400 });
      }
      if (formalInvoiceFileId) {
        const file = (store.invoiceFiles || []).find((entry) => (
          entry.id === formalInvoiceFileId && entry.invoiceRequestId === item.id
        ));
        if (!file) throw Object.assign(new Error('正式发票文件不存在'), { statusCode: 404 });
      }
    }
    if (status === 'issue_failed' && !String(input.issueFailureReason || '').trim()) {
      throw Object.assign(new Error('标记开票失败时必须填写失败原因'), { statusCode: 400 });
    }
    const previousStatus = item.status;
    item.status = status;
    item.statusLabel = STATUS_LABELS[status];
    item.rejectionReason = String(input.rejectionReason || item.rejectionReason || '').trim();
    item.issueFailureReason = String(input.issueFailureReason || item.issueFailureReason || '').trim();
    item.manualActionRequired = String(input.manualActionRequired || item.manualActionRequired || '').trim();
    item.formalInvoiceNumber = String(input.formalInvoiceNumber || item.formalInvoiceNumber || '').trim();
    item.formalInvoiceUrl = String(input.formalInvoiceUrl || item.formalInvoiceUrl || '').trim();
    if (input.formalInvoiceFileId) {
      item.formalInvoiceFileIds = Array.from(new Set([
        ...(item.formalInvoiceFileIds || []),
        String(input.formalInvoiceFileId)
      ]));
      if (!item.formalInvoiceUrl) {
        item.formalInvoiceUrl = `/v1/invoice-files/${encodeURIComponent(String(input.formalInvoiceFileId))}/download`;
      }
    }
    item.updatedAt = new Date().toISOString();
    appendAudit(item, input.action || 'status_changed', operator, input.detail || STATUS_LABELS[status]);
    if (status === 'ready_to_issue' || status === 'issuing' || status === 'issued') {
      upsertCustomerTemplateInStore(store, item, operator);
    }
    const messageInput = buildStatusMessage(item, previousStatus, operator);
    if (messageInput) statusMessage = createMessageInStore(store, item, messageInput);
    return item;
  });
  publish('invoice-request', { action: 'updated', request });
  if (statusMessage) publish('client-message', { action: 'created', message: statusMessage });
  return request;
}

function csvCell(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function buildIssuerCsv(requests) {
  const headers = [
    '申请编号', '状态', '发票类型', '票据介质', '发票种类', '业务场景', '价格口径', '特定业务标签',
    '税率锁定', '税率政策版本', '税率政策来源', '购买方名称', '购买方税号', '购买方地址电话',
    '购买方开户行账号', '销售方名称', '销售方税号', '项目名称', '规格型号',
    '税收分类编码', '税收分类名称', '会计科目编码', '会计科目名称',
    '单位', '数量', '录入单价', '录入金额', '标准单价', '税率', '不含税金额', '税额', '价税合计', '备注'
  ];
  const rows = requests.flatMap((request) => request.items.map((item) => [
    request.requestNo,
    request.statusLabel,
    request.invoiceType,
    request.invoiceMedium,
    request.invoiceKind,
    request.businessScenario,
    request.priceMode === 'tax_excluded' ? '不含税单价' : '含税单价',
    request.businessTag,
    request.taxRateLocked ? '是' : '否',
    request.taxPolicyVersion,
    request.taxPolicySource,
    request.buyer.companyName,
    request.buyer.taxNumber,
    `${request.buyer.address} ${request.buyer.phone}`.trim(),
    `${request.buyer.bankName} ${request.buyer.bankAccount}`.trim(),
    request.seller.companyName,
    request.seller.taxNumber,
    item.name,
    item.specification,
    item.taxClassificationCode,
    item.taxClassificationName,
    item.accountSubjectCode,
    item.accountSubjectName,
    item.unit,
    item.quantity,
    item.enteredUnitPrice || item.unitPrice,
    item.enteredAmount || item.amount,
    item.standardUnitPrice || item.unitPrice,
    item.taxRate,
    item.amountWithoutTax,
    item.taxAmount,
    item.amount,
    request.remark
  ]));
  return `\uFEFF${[headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
}

module.exports = {
  STATUS_LABELS,
  buildIssuerCsv,
  createBatchRequestsInStore,
  createInvoiceRequest,
  applyIssuerAutomationResult,
  getIssuerAutomationPayload,
  getIssuerRequest,
  listClientRequests,
  listIssuerRequests,
  resubmitClientRequest,
  supplementClientRequest,
  updateIssuerRequest
};
