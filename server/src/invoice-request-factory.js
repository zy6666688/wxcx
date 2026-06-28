const { buildDuplicateKey } = require('../../utils/invoice-submission-safety');
const { calculateInvoice, normalizePriceMode, priceModeToIncludeTax } = require('../../utils/invoice-calculator');
const { moneyToChinese } = require('../../utils/money-uppercase');
const {
  getBusinessScenarioConfig,
  getScenarioDefaultFields,
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium,
  normalizeScenarioFields,
  resolveInvoiceTypeByMode
} = require('../../utils/business-scenario-config');
const { applyTaxPolicyToItems, normalizeTaxMethod, resolveTaxPolicy } = require('../../utils/tax-policy');
const { normalizeMenuSelections } = require('./invoice-policy-service');
const { getTaxPolicyRulesFromStore } = require('./tax-mapping-service');
const { STATUS_LABELS } = require('./invoice-request-decorator');
const {
  normalizeAdjustment,
  normalizeBuyerMeta,
  normalizeItems,
  normalizeParty,
  normalizeSourceChannel,
  normalizeSubmissionChecks,
  normalizeTextList
} = require('./invoice-request-normalizer');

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

function resolveRequestTaxContext(store, identity, input, now) {
  const sellerProfile = (store.sellerProfiles || {})[identity.tenantId] || {};
  const sellerTaxpayerType = sellerProfile.taxpayerType || input.sellerTaxpayerType || 'general';
  const invoiceMedium = normalizeInvoiceMedium(input.invoiceMedium || sellerProfile.defaultInvoiceMedium || 'digital');
  const invoiceKind = normalizeInvoiceKind(input.invoiceKind || sellerProfile.defaultInvoiceKind || 'normal');
  const businessScenario = normalizeBusinessScenario(input.businessScenario || sellerProfile.defaultBusinessScenario || 'normal');
  const scenarioFields = normalizeScenarioFields({
    ...getScenarioDefaultFields(businessScenario),
    ...(input.scenarioFields || {})
  });
  const taxMethod = normalizeTaxMethod(sellerProfile.taxMethod || input.taxMethod, sellerTaxpayerType);
  const policy = resolveTaxPolicy({
    sellerTaxpayerType,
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
    seller: normalizeParty((store.sellerProfiles || {})[identity.tenantId] || input.seller || {}),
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

module.exports = {
  appendAudit,
  buildRequest,
  createId,
  createRequestNo,
  resolveRequestTaxContext
};
