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
const { STATUS_LABELS } = require('./invoice-request-decorator-runtime');
const { isSampleOnlyBuild } = require('./runtime-artifact-contract');
const sampleOnlyBuild = isSampleOnlyBuild();
const {
  normalizeAdjustment,
  normalizeBuyerMeta,
  normalizeItems,
  normalizeParty,
  normalizeSourceChannel,
  normalizeSubmissionChecks,
  normalizeSubmissionSummary,
  normalizeTextList
} = require('./invoice-request-normalizer');
const publicTaxPortalLogin = sampleOnlyBuild
  ? () => ({})
  : require('./tax-portal-secret-service').publicTaxPortalLogin;
const { resolveSellerContextInStore } = require('./seller-profile-runtime');
const { stableHash } = require('./invoice-capability-service');
const config = require('./config');
const { isProductionSampleOnly, isSampleOnly } = require('./product-mode');
const { bindTaxClassificationCatalogItems } = require('./tax-classification-catalog');
const { resolveSampleTemplateRef } = require('./sample-template-service');
const { getSampleTemplate } = require('../../utils/invoice-sample-template-config');

const TOLL_INVOICE_TYPE = '数电票（通行费）';
const USED_VEHICLE_INVOICE_TYPE = '二手车销售统一发票';
const SERVER_SAMPLE_FIELDS = [
  'templateKey', 'variantKey', 'regionKey', 'contractSha256', 'evidenceBundleSha256',
  'sampleTemplateRef', 'sampleSnapshot', 'sampleTemplate', 'templateContract',
  'partyRoleMode', 'fixedValues', 'valueSources'
];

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
  const sellerProfile = resolveSellerContextInStore(store, identity.tenantId).seller || {};
  const sellerTaxpayerType = sellerProfile.taxpayerType || 'general';
  const invoiceMedium = normalizeInvoiceMedium(input.invoiceMedium || sellerProfile.defaultInvoiceMedium || 'digital');
  const invoiceKind = normalizeInvoiceKind(input.invoiceKind || sellerProfile.defaultInvoiceKind || 'normal');
  const businessScenario = normalizeBusinessScenario(input.businessScenario || sellerProfile.defaultBusinessScenario || 'normal');
  const scenarioFields = normalizeScenarioFields({
    ...getScenarioDefaultFields(businessScenario),
    ...(input.scenarioFields || {})
  });
  const taxMethod = normalizeTaxMethod(sellerProfile.taxMethod, sellerTaxpayerType);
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

function hashSampleSnapshot(snapshot = {}) {
  const { snapshotHash, updatedAt, ...frozen } = snapshot;
  return stableHash(frozen);
}

function normalizeTollTaxTreatment(input = {}, invoiceType = '', options = {}) {
  const businessData = input.businessData;
  if (businessData !== undefined
    && (!businessData || typeof businessData !== 'object' || Array.isArray(businessData))) {
    throw Object.assign(new Error('业务数据格式不正确'), {
      statusCode: 400,
      code: 'INVOICE_BUSINESS_DATA_INVALID'
    });
  }
  const unknownBusinessFields = businessData
    ? Object.keys(businessData).filter((key) => key !== 'tollTaxTreatment')
    : [];
  if (unknownBusinessFields.length) {
    throw Object.assign(new Error('业务数据包含不可修改字段'), {
      statusCode: 400,
      code: 'INVOICE_BUSINESS_DATA_FIELD_FORBIDDEN',
      fields: unknownBusinessFields
    });
  }
  const values = [
    input.scenarioFields?.tollTaxTreatment,
    businessData?.tollTaxTreatment,
    input.special?.tollTaxTreatment
  ].map((value) => String(value || '').trim()).filter(Boolean);
  const unique = [...new Set(values)];
  if (unique.length > 1) {
    throw Object.assign(new Error('通行费征税选择存在冲突'), {
      statusCode: 400,
      code: 'TOLL_TAX_TREATMENT_CONFLICT'
    });
  }
  const value = unique[0] || '';
  if (value && !['taxed', 'non_taxed'].includes(value)) {
    throw Object.assign(new Error('通行费税务处理必须是 taxed 或 non_taxed'), {
      statusCode: 400,
      code: 'TOLL_TAX_TREATMENT_INVALID'
    });
  }
  if (invoiceType === TOLL_INVOICE_TYPE && !value && options.required !== false) {
    throw Object.assign(new Error('请选择通行费为征税或不征税'), {
      statusCode: 400,
      code: 'TOLL_TAX_TREATMENT_REQUIRED'
    });
  }
  if (invoiceType !== TOLL_INVOICE_TYPE && value) {
    throw Object.assign(new Error('通行费税务处理仅适用于数电通行费发票'), {
      statusCode: 400,
      code: 'TOLL_TAX_TREATMENT_NOT_APPLICABLE'
    });
  }
  return value;
}

function assertNoClientSampleTemplateFields(input = {}) {
  const fields = SERVER_SAMPLE_FIELDS.filter((key) => Object.prototype.hasOwnProperty.call(input, key));
  if (!fields.length) return;
  throw Object.assign(new Error('样票模板和变体只能由服务端选择'), {
    statusCode: 400,
    code: 'CLIENT_SAMPLE_TEMPLATE_FIELDS_FORBIDDEN',
    fields
  });
}

function normalizeUsedVehicleTradeMode(input = {}, invoiceType = '') {
  const value = String(input.special?.usedVehicleTradeMode || '').trim();
  if (invoiceType !== USED_VEHICLE_INVOICE_TYPE) return value;
  if (!value) {
    throw Object.assign(new Error('请选择二手车交易模式'), {
      statusCode: 400,
      code: 'USED_VEHICLE_TRADE_MODE_REQUIRED'
    });
  }
  if (value !== 'dealer_self_sale') {
    throw Object.assign(new Error('首期仅支持经销企业自营销售二手车样票'), {
      statusCode: 409,
      code: 'USED_VEHICLE_TRADE_MODE_UNAVAILABLE'
    });
  }
  return value;
}

function assertSampleTemplateAvailable(request) {
  const sellerRegion = String(request.seller?.taxRegion || request.seller?.address || '').trim();
  request.regionKey = /^(?:CN-32|32\d{4})$/i.test(sellerRegion) || /江苏|苏州/.test(sellerRegion)
    ? 'CN-32'
    : '';
  const selection = getSampleTemplate(request);
  request.regionKey = selection.regionKey || '';
  if (selection.available !== false) return selection;
  const code = selection.unavailableReason || 'SAMPLE_VARIANT_UNAVAILABLE';
  const messages = {
    SAMPLE_FIELD_PROJECTION_CONFLICT: '专用票面字段与商品或合计数据冲突，请修正后重新生成样票',
    USED_VEHICLE_TRADE_MODE_UNAVAILABLE: '首期仅支持经销企业自营销售二手车样票',
    SAMPLE_VARIANT_REGION_UNAVAILABLE: '当前销售方地区未开放该样票版式'
  };
  throw Object.assign(new Error(selection.selectionRequired
    ? '请选择通行费为征税或不征税'
    : (messages[code] || '当前样票版式不可用')), {
    statusCode: selection.selectionRequired ? 400 : 409,
    code,
    projectionIssues: selection.projectionIssues || []
  });
}

function buildSampleSnapshot(request) {
  const template = assertSampleTemplateAvailable(request);
  const partyRoleMode = template.partyRoleMode
    || getBusinessScenarioConfig(request.businessScenario || 'normal').partyRoleMode
    || 'standard_sale';
  request.partyRoleMode = partyRoleMode;
  const revision = Number(request.sampleRevision || 1);
  const sampleTemplateRef = resolveSampleTemplateRef(request);
  const snapshot = {
    productMode: request.productMode || config.productMode,
    taxClassificationCatalog: { ...(request.taxClassificationCatalog || {}) },
    version: revision,
    revision,
    templateKey: sampleTemplateRef.templateKey,
    variantKey: sampleTemplateRef.variantKey,
    regionKey: request.regionKey || '',
    contractSha256: sampleTemplateRef.contractSha256,
    evidenceBundleSha256: sampleTemplateRef.evidenceBundleSha256 || '',
    sampleTemplateRef,
    invoiceType: request.invoiceType,
    invoiceMedium: request.invoiceMedium || '',
    invoiceKind: request.invoiceKind || '',
    businessScenario: request.businessScenario || 'normal',
    partyRoleMode,
    scenarioFields: { ...(request.scenarioFields || {}) },
    businessData: { ...(request.businessData || {}) },
    priceMode: request.priceMode,
    includeTax: request.includeTax !== false,
    buyer: { ...(request.buyer || {}) },
    seller: { ...(request.seller || {}) },
    sellerVerification: { ...(request.sellerVerification || {}) },
    sellerSourceId: request.sellerSourceId || '',
    sellerSourceHash: request.sellerSourceHash || '',
    unverifiedSeller: request.sellerVerification?.status === 'pending',
    watermarkText: request.sellerVerification?.status === 'pending'
      ? '主体未核验 · 样票 · 非正式发票 · 不可查验'
      : '样票 · 非正式发票 · 不可查验',
    items: (request.items || []).map((item) => ({ ...item })),
    totalWithoutTax: request.totalWithoutTax,
    totalTax: request.totalTax,
    totalAmount: request.totalAmount,
    totalUppercase: request.totalUppercase,
    remark: request.remark || '',
    special: { ...(request.special || {}) },
    transport: { ...(request.transport || {}) },
    submissionSummary: { ...(request.submissionSummary || {}) },
    responsibilitySummary: { ...(request.responsibilitySummary || request.submissionSummary || {}) },
    updatedAt: request.updatedAt || new Date().toISOString()
  };
  snapshot.snapshotHash = hashSampleSnapshot(snapshot);
  return snapshot;
}

function refreshSampleSnapshot(request) {
  request.sampleRevision = Number(request.sampleRevision || 0) + 1;
  request.sampleSnapshot = buildSampleSnapshot(request);
  return request.sampleSnapshot;
}

function buildRequest(store, identity, input, source = {}) {
  assertNoClientSampleTemplateFields(input);
  const now = new Date().toISOString();
  const sellerContext = resolveSellerContextInStore(store, identity.tenantId);
  const sellerProfile = sellerContext.seller;
  if (!sellerProfile) {
    const reason = sellerContext.verification.reason;
    const ambiguous = reason === 'multiple_initial_applications';
    const incomplete = reason === 'initial_application_incomplete';
    const error = new Error(ambiguous
      ? '存在多个待审核首次主体申请，请先由审核人员处理'
      : incomplete
        ? `待审核主体资料不完整：${(sellerContext.blockingFields || []).map((item) => item.label).join('、')}`
        : '请先提交销售方主体申请');
    error.statusCode = 409;
    error.code = ambiguous
      ? 'SELLER_PROFILE_INITIAL_AMBIGUOUS'
      : incomplete ? 'SELLER_DRAFT_PROFILE_INCOMPLETE' : 'SELLER_PROFILE_REQUIRED';
    error.blockingFields = sellerContext.blockingFields || [];
    throw error;
  }
  const entryMode = String(input.entryMode || (source.type === 'batch' ? 'batch' : 'manual')).trim();
  if (sellerContext.verification.status === 'pending'
    && (!isSampleOnly() || (source.type && source.type !== 'single') || entryMode !== 'manual')) {
    throw Object.assign(new Error('待审核主体仅可保存手工单张样票草稿'), {
      statusCode: 403,
      code: 'SELLER_PROFILE_UNVERIFIED'
    });
  }
  const priceMode = normalizePriceMode(input.priceMode, input.includeTax !== false);
  const taxContext = resolveRequestTaxContext(store, identity, input, now);
  const invoiceType = String(input.invoiceType || resolveInvoiceTypeByMode(
    taxContext.invoiceMedium,
    taxContext.invoiceKind
  ));
  const tollTaxTreatment = normalizeTollTaxTreatment(input, invoiceType);
  const usedVehicleTradeMode = normalizeUsedVehicleTradeMode(input, invoiceType);
  if (tollTaxTreatment) taxContext.scenarioFields.tollTaxTreatment = tollTaxTreatment;
  let lockedItems = applyTaxPolicyToItems(input.items || [], taxContext.policy);
  let taxClassificationCatalog = {};
  if (isProductionSampleOnly()) {
    const catalogBinding = bindTaxClassificationCatalogItems(lockedItems, {
      expectedBinding: entryMode === 'scan_order' ? input.taxClassificationCatalog : null
    });
    lockedItems = catalogBinding.items;
    taxClassificationCatalog = catalogBinding.binding;
  }
  const calculation = calculateInvoice(lockedItems, priceMode);
  const request = {
    id: createId('request'),
    requestNo: createRequestNo(store),
    accountId: identity.accountId,
    tenantId: identity.tenantId,
    productMode: config.productMode,
    taxClassificationCatalog,
    entryMode,
    source: source.type || 'single',
    sourceBatchId: source.batchId || '',
    sourceTaskId: source.taskId || '',
    batchSequence: source.batchSequence || '',
    status: sellerContext.verification.status === 'pending' ? 'draft' : 'pending',
    statusLabel: STATUS_LABELS[sellerContext.verification.status === 'pending' ? 'draft' : 'pending'],
    invoiceType,
    invoiceMedium: taxContext.invoiceMedium,
    invoiceKind: taxContext.invoiceKind,
    businessScenario: taxContext.businessScenario,
    scenarioFields: taxContext.scenarioFields,
    businessData: tollTaxTreatment ? { tollTaxTreatment } : {},
    recipientEmail: String(input.recipientEmail || '').trim().slice(0, 160),
    recipientPhone: String(input.recipientPhone || '').trim().slice(0, 40),
    sourceScene: String(input.sourceScene || '').trim().slice(0, 80),
    priceMode: calculation.priceMode,
    includeTax: priceModeToIncludeTax(calculation.priceMode),
    businessTag: String(input.businessTag || getBusinessScenarioConfig(taxContext.businessScenario).businessTag || '').trim(),
    entryCode: String(input.entryCode || '').trim().toUpperCase(),
    customerId: String(input.customerId || '').trim(),
    sellerTaxpayerType: taxContext.policy.sellerTaxpayerType,
    taxMethod: taxContext.policy.taxMethod,
    taxPolicyVersion: taxContext.policy.version,
    taxPolicySource: taxContext.policy.source,
    taxPolicySourceDetails: taxContext.policy.sourceDetails || [],
    taxPolicyRuleId: taxContext.policy.ruleId,
    taxPolicyVerificationStatus: taxContext.policy.verificationStatus || 'verified',
    taxPolicyConflictMessage: taxContext.policy.conflictMessage || '',
    taxRateLocked: true,
    taxRateOverrideReason: String(input.taxRateOverrideReason || '').trim(),
    buyer: normalizeParty(input.buyer || input),
    seller: {
      ...normalizeParty(sellerProfile),
      payee: String(sellerProfile.payee || '').trim(),
      reviewer: String(sellerProfile.reviewer || '').trim(),
      drawer: String(sellerProfile.drawer || '').trim(),
      taxpayerType: String(sellerProfile.taxpayerType || '').trim(),
      taxMethod: String(sellerProfile.taxMethod || '').trim(),
      industry: String(sellerProfile.industry || '').trim(),
      taxRegion: String(sellerProfile.taxRegion || '').trim(),
      defaultInvoiceMedium: String(sellerProfile.defaultInvoiceMedium || '').trim(),
      defaultInvoiceKind: String(sellerProfile.defaultInvoiceKind || '').trim(),
      defaultBusinessScenario: String(sellerProfile.defaultBusinessScenario || '').trim(),
      updatedAt: String(sellerProfile.updatedAt || '').trim(),
      qualifiedInvoiceTypes: Array.isArray(sellerProfile.qualifiedInvoiceTypes)
        ? [...sellerProfile.qualifiedInvoiceTypes]
        : [],
      invoiceQualifications: Array.isArray(sellerProfile.invoiceQualifications)
        ? [...sellerProfile.invoiceQualifications]
        : []
    },
    sellerVerification: { ...sellerContext.verification },
    sellerSourceId: sellerContext.verification.sourceId || '',
    sellerSourceHash: sellerContext.verification.sourceHash || '',
    taxPortalLogin: publicTaxPortalLogin(sellerProfile.taxPortalLogin || {}),
    items: normalizeItems(calculation.items || [], calculation.priceMode),
    totalWithoutTax: calculation.amountWithoutTax,
    totalTax: calculation.taxAmount,
    totalAmount: calculation.amountWithTax,
    totalUppercase: moneyToChinese(calculation.amountWithTax || '0'),
    remark: String(input.remark || input.buyer?.remark || '').trim(),
    special: {
      ...((input.special && typeof input.special === 'object') ? input.special : {}),
      ...(tollTaxTreatment ? { tollTaxTreatment } : {}),
      ...(usedVehicleTradeMode ? { usedVehicleTradeMode } : {})
    },
    transport: input.transport && typeof input.transport === 'object' ? input.transport : {},
    adjustment: normalizeAdjustment(input.adjustment),
    evidenceChecklist: normalizeTextList(input.evidenceChecklist),
    riskPrompts: normalizeTextList(input.riskPrompts),
    warnings: Array.isArray(input.warnings) ? input.warnings : [],
    sourceChannel: normalizeSourceChannel(input.sourceChannel, source),
    menuSelections: normalizeMenuSelections(input.menuSelections),
    buyerMeta: normalizeBuyerMeta(input.buyerMeta || {}),
    submissionChecks: normalizeSubmissionChecks(input.submissionChecks),
    submissionSummary: normalizeSubmissionSummary(input.submissionSummary || {}),
    responsibilitySummary: normalizeSubmissionSummary(input.responsibilitySummary || input.submissionSummary || {}),
    attachmentIds: Array.isArray(input.attachmentIds) ? input.attachmentIds.map(String).slice(0, 50) : [],
    policyChecks: [],
    claimedBy: '',
    claimedAt: '',
    rejectionReason: '',
    issueFailureReason: '',
    manualActionRequired: '',
    formalInvoiceNumber: '',
    formalInvoiceUrl: '',
    sampleRevision: 0,
    sampleSnapshot: null,
    sampleRevisions: [],
    rollbackInfo: null,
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
  refreshSampleSnapshot(request);
  appendAudit(
    request,
    sellerContext.verification.status === 'pending' ? 'draft_saved' : 'submitted',
    identity.accountId,
    sellerContext.verification.status === 'pending' ? '待审核主体保存样票草稿' : '客户端提交开票申请'
  );
  return request;
}

module.exports = {
  appendAudit,
  assertNoClientSampleTemplateFields,
  assertSampleTemplateAvailable,
  buildRequest,
  buildSampleSnapshot,
  createId,
  createRequestNo,
  hashSampleSnapshot,
  normalizeTollTaxTreatment,
  normalizeUsedVehicleTradeMode,
  refreshSampleSnapshot,
  resolveRequestTaxContext
};
