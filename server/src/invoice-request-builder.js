const { updateBusinessState } = require('./repositories/business-repository');
const { isSampleOnlyBuild } = require('./runtime-artifact-contract');
const sampleOnlyBuild = isSampleOnlyBuild();
const publish = sampleOnlyBuild ? () => {} : require('./issuance-events').publish;
const { appendAuditEventInStore } = require('./audit-event-service');
const {
  transitionInvoiceRequestInStore
} = require('./invoice-request-transition-service');
const { directModeEnabled } = require('./repositories/postgres-hot-repository');
const {
  buildStatusMessage,
  createMessageInStore
} = require('./client-message-runtime');
const { bindAttachmentsToRequestInStore } = sampleOnlyBuild
  ? require('./sample-only-attachment-service')
  : require('./attachment-service');
const {
  assertInvoiceInputAllowedForProductMode,
  assertRealIssuanceAllowed,
  isSampleOnly
} = require('./product-mode');
const {
  assertTenantSampleEditAccessInStore,
  loadLegalDocuments
} = require('./onboarding-service');
const { reserveSampleDraftsInStore } = require('./sample-draft-quota-service');
const { buildDuplicateKey } = require('../../utils/invoice-submission-safety');
const { applyTaxMappingsToItems, MAPPING_FIELDS } = require('../../utils/tax-mapping-config');
const {
  BUSINESS_SCENARIOS,
  getScenarioFieldDefinitions
} = require('../../utils/business-scenario-config');
const { getSpecialFieldDefinitions } = require('../../utils/invoice-types-config');
const {
  applyInvoicePolicy,
  assertInvoicePolicyPassed,
  normalizeMenuSelections
} = require('./invoice-policy-service');
const { getTaxMappingsFromStore } = require('./tax-mapping-service');
const { upsertCustomerTemplateInStore } = require('./invoice-memory-service');
const buildLifecycleAction = sampleOnlyBuild
  ? () => {
      throw Object.assign(new Error('样票构建不包含红冲生命周期能力'), {
        statusCode: 403,
        code: 'PRODUCT_SAMPLE_ONLY'
      });
    }
  : require('./invoice-lifecycle-service').buildLifecycleAction;
const { moneyToCents } = require('./invoice-capability-service');
const unavailableExecutionPermitAction = () => {
  throw Object.assign(new Error('样票构建不包含执行许可能力'), {
    statusCode: 403,
    code: 'PRODUCT_SAMPLE_ONLY'
  });
};
const executionPermitService = sampleOnlyBuild
  ? {
      activePermitForRequest: () => null,
      assertRequestSnapshotMutableInStore: () => null,
      authorizeExecutionPermitInStore: unavailableExecutionPermitAction,
      markExecutionPermitResultInStore: unavailableExecutionPermitAction,
      reserveExecutionPermitInStore: unavailableExecutionPermitAction
    }
  : require('./execution-permit-service');
const {
  activePermitForRequest,
  assertRequestSnapshotMutableInStore,
  authorizeExecutionPermitInStore,
  markExecutionPermitResultInStore,
  reserveExecutionPermitInStore
} = executionPermitService;
const { freezeInvoiceRequestSnapshot } = require('./invoice-request-contract-service');
const {
  assertRequestCanIssueInStore,
  evaluateRequestComplianceInStore,
  invalidateComplianceReview
} = require('./compliance-service');
const {
  ALLOWED_STATUSES,
  STATUS_LABELS,
  appendAudit,
  buildRequest,
  createId,
  createRequestNo,
  refreshSampleSnapshot,
  validateRequest
} = require('./invoice-request-shared');

const ISSUED_LOCK_MESSAGE = '已开正式发票，不能普通回退或覆盖正式票信息；请走作废、红冲或重开流程';
const ISSUER_SAMPLE_ALLOWED_KEYS = new Set([
  'buyer', 'items', 'businessScenario', 'scenarioFields', 'businessData', 'special', 'transport', 'remark', 'reason', 'operator'
]);
const ISSUER_BUYER_ALLOWED_KEYS = new Set([
  'companyName', 'taxNumber', 'address', 'phone', 'bankName', 'bankAccount', 'headerType'
]);
const ISSUER_ITEM_ALLOWED_KEYS = new Set(['name', 'specification', 'unit', 'quantity', 'unitPrice']);
const ISSUER_TRANSPORT_ALLOWED_KEYS = new Set([
  'vehicleType', 'vehicleNumber', 'departure', 'destination', 'cargoName'
]);
const CLIENT_SAMPLE_ALLOWED_KEYS = new Set([
  'buyer', 'items', 'businessScenario', 'scenarioFields', 'businessData', 'special', 'transport', 'remark',
  'recipientEmail', 'recipientPhone', 'attachmentIds'
]);
const ITEM_MAPPING_FIELDS = new Set([
  ...MAPPING_FIELDS,
  'mappingSource',
  'mappingConfidence',
  'taxRate'
]);

function requestMutationDirectOptions(tenantId, requestId) {
  return {
    directScope: {
      tenantId,
      requestId,
      globalCollections: ['taxMappings', 'accountSubjects', 'automationCapabilities'],
      readCollections: [
        'invoiceRequests', 'invoiceFiles', 'attachments',
        'executionPermits', 'invoiceLifecycleActions',
        'tenantCustomers', 'tenantSettings', 'sellerProfiles',
        'sellerProfileChangeRequests', 'taxMappings', 'accountSubjects',
        'automationCapabilities', 'clientMessages'
      ],
      writeCollections: [
        'invoiceRequests', 'executionPermits', 'invoiceLifecycleActions',
        'tenantCustomers', 'clientMessages',
        'invoiceRequestEvents', 'auditEvents'
      ]
    }
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value || null));
}

function publicCore(input = {}) {
  return {
    invoiceType: input.invoiceType,
    invoiceMedium: input.invoiceMedium,
    invoiceKind: input.invoiceKind,
    businessScenario: input.businessScenario,
    scenarioFields: input.scenarioFields,
    businessData: input.businessData,
    recipientEmail: input.recipientEmail,
    recipientPhone: input.recipientPhone,
    sourceScene: input.sourceScene,
    entryMode: input.entryMode,
    entryCode: input.entryCode,
    customerId: input.customerId,
    sellerTaxpayerType: input.sellerTaxpayerType,
    taxMethod: input.taxMethod,
    includeTax: input.includeTax,
    priceMode: input.priceMode,
    businessTag: input.businessTag,
    buyer: input.buyer,
    seller: input.seller,
    items: input.items,
    remark: input.remark,
    special: input.special,
    transport: input.transport,
    adjustment: input.adjustment,
    evidenceChecklist: input.evidenceChecklist,
    riskPrompts: input.riskPrompts,
    warnings: input.warnings,
    sourceChannel: input.sourceChannel,
    menuSelections: input.menuSelections,
    buyerMeta: input.buyerMeta,
    submissionChecks: input.submissionChecks,
    submissionSummary: input.submissionSummary,
    responsibilitySummary: input.responsibilitySummary
  };
}

function mergedRequestInput(item, patch = {}) {
  const buyerPatch = patch.buyer && typeof patch.buyer === 'object' ? patch.buyer : {};
  const scenarioChanged = patch.businessScenario !== undefined
    && String(patch.businessScenario) !== String(item.businessScenario || 'normal');
  const merged = {
    ...publicCore(item),
    ...patch,
    buyer: { ...(item.buyer || {}), ...buyerPatch },
    seller: item.seller,
    items: patch.items || item.items || [],
    businessTag: scenarioChanged ? '' : item.businessTag,
    scenarioFields: scenarioChanged
      ? { ...((patch.scenarioFields && typeof patch.scenarioFields === 'object') ? patch.scenarioFields : {}) }
      : {
        ...(item.scenarioFields || {}),
        ...((patch.scenarioFields && typeof patch.scenarioFields === 'object') ? patch.scenarioFields : {})
      },
    businessData: {
      ...(item.businessData || {}),
      ...((patch.businessData && typeof patch.businessData === 'object') ? patch.businessData : {})
    },
    special: { ...(item.special || {}), ...((patch.special && typeof patch.special === 'object') ? patch.special : {}) },
    transport: { ...(item.transport || {}), ...((patch.transport && typeof patch.transport === 'object') ? patch.transport : {}) },
    remark: typeof patch.remark === 'string' ? patch.remark : item.remark
  };
  const treatmentSource = [patch.businessData, patch.special, patch.scenarioFields]
    .find((value) => value && Object.prototype.hasOwnProperty.call(value, 'tollTaxTreatment'));
  if (treatmentSource) {
    const treatment = treatmentSource.tollTaxTreatment;
    merged.businessData.tollTaxTreatment = treatment;
    merged.special.tollTaxTreatment = treatment;
    merged.scenarioFields.tollTaxTreatment = treatment;
  }
  return merged;
}

function copyCalculatedFields(target, source) {
  [
    'invoiceType', 'invoiceMedium', 'invoiceKind', 'businessScenario', 'scenarioFields', 'businessData', 'regionKey',
    'recipientEmail', 'recipientPhone', 'sourceScene',
    'taxClassificationCatalog',
    'priceMode', 'includeTax', 'businessTag', 'sellerTaxpayerType', 'taxMethod',
    'taxPolicyVersion', 'taxPolicySource', 'taxRateLocked', 'taxRateOverrideReason',
    'buyer', 'seller', 'sellerVerification', 'sellerSourceId', 'sellerSourceHash', 'taxPortalLogin',
    'items', 'totalWithoutTax', 'totalTax', 'totalAmount',
    'totalUppercase', 'remark', 'special', 'transport', 'adjustment',
    'evidenceChecklist', 'riskPrompts', 'warnings', 'sourceChannel', 'menuSelections',
    'buyerMeta', 'submissionChecks', 'submissionSummary', 'responsibilitySummary',
    'policyChecks', 'riskControl'
  ].forEach((key) => {
    target[key] = clone(source[key]);
  });
}

function changedFields(before = {}, after = {}) {
  return [
    ['buyer.companyName', before.buyer?.companyName, after.buyer?.companyName],
    ['buyer.taxNumber', before.buyer?.taxNumber, after.buyer?.taxNumber],
    ['buyer.address', before.buyer?.address, after.buyer?.address],
    ['buyer.phone', before.buyer?.phone, after.buyer?.phone],
    ['buyer.bankName', before.buyer?.bankName, after.buyer?.bankName],
    ['buyer.bankAccount', before.buyer?.bankAccount, after.buyer?.bankAccount],
    ['remark', before.remark, after.remark],
    ['businessScenario', before.businessScenario, after.businessScenario],
    ['scenarioFields', before.scenarioFields, after.scenarioFields],
    ['businessData', before.businessData, after.businessData],
    ['regionKey', before.regionKey, after.regionKey],
    ['special', before.special, after.special],
    ['transport', before.transport, after.transport],
    ['attachmentIds', before.attachmentIds, after.attachmentIds],
    ['items', before.items, after.items],
    ['totalAmount', before.totalAmount, after.totalAmount],
    ['seller', before.seller, after.seller],
    ['sellerVerification', before.sellerVerification, after.sellerVerification],
    ['sellerSourceHash', before.sellerSourceHash, after.sellerSourceHash],
    ['taxClassificationCatalog', before.taxClassificationCatalog, after.taxClassificationCatalog]
  ]
    .filter(([, left, right]) => JSON.stringify(left || '') !== JSON.stringify(right || ''))
    .map(([path]) => path);
}

function appendSampleRevision(item, before, source, operator, reason) {
  const snapshot = refreshSampleSnapshot(item);
  item.sampleRevisions = Array.isArray(item.sampleRevisions) ? item.sampleRevisions : [];
  item.sampleRevisions.push({
    id: createId('sample_revision'),
    version: snapshot.version,
    source,
    operator: String(operator || 'system'),
    reason: String(reason || '').trim(),
    changedFields: changedFields(before, item),
    before: {
      totalAmount: before.totalAmount,
      buyerName: before.buyer?.companyName || '',
      buyerTaxNumber: before.buyer?.taxNumber || '',
      remark: before.remark || ''
    },
    after: {
      totalAmount: item.totalAmount,
      buyerName: item.buyer?.companyName || '',
      buyerTaxNumber: item.buyer?.taxNumber || '',
      remark: item.remark || ''
    },
    createdAt: new Date().toISOString()
  });
  item.sampleRevisions = item.sampleRevisions.slice(-50);
}

function recalculateRequestInStore(store, item, identity, patch, revision) {
  const before = clone(item);
  const merged = mergedRequestInput(item, patch);
  merged.items = applyTaxMappingsToItems(
    merged.items || [],
    merged.invoiceType,
    getTaxMappingsFromStore(store),
    { menuSelections: merged.menuSelections || [] }
  );
  const rebuilt = buildRequest(store, identity, merged, {
    type: item.source,
    batchId: item.sourceBatchId,
    taskId: item.sourceTaskId
  });
  validateRequest(rebuilt);
  copyCalculatedFields(item, rebuilt);
  if (Array.isArray(patch.attachmentIds)) {
    item.attachmentIds = Array.from(new Set(patch.attachmentIds.map(String))).slice(0, 50);
    bindAttachmentsToRequestInStore(store, item, item.attachmentIds);
  }
  const policyResult = applyInvoicePolicy(store, item);
  assertInvoicePolicyPassed(policyResult);
  item.complianceSnapshot = evaluateRequestComplianceInStore(store, item);
  item.riskControl = {
    ...(item.riskControl || {}),
    duplicateKey: buildDuplicateKey(item),
    duplicateCheckedAt: new Date().toISOString()
  };
  invalidateComplianceReview(item, revision.reason);
  appendSampleRevision(item, before, revision.source, revision.operator, revision.reason);
}

function samplePatchError(message, field, code = 'ISSUER_SAMPLE_FIELD_FORBIDDEN') {
  return Object.assign(new Error(message), { statusCode: 400, code, field });
}

function assertSampleObject(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw samplePatchError(`开票员样票编辑字段 ${field} 格式错误`, field, 'ISSUER_SAMPLE_PATCH_INVALID');
  }
}

function assertAllowedKeys(value, allowed, prefix) {
  assertSampleObject(value, prefix);
  Object.keys(value).forEach((key) => {
    if (!allowed.has(key)) {
      throw samplePatchError(`开票员样票编辑不允许修改 ${prefix}.${key}`, `${prefix}.${key}`);
    }
  });
}

function issuerItemPatchEntries(value) {
  if (Array.isArray(value)) return value.map((item, index) => [index, item]);
  assertSampleObject(value, 'items');
  return Object.entries(value).map(([key, item]) => {
    if (!/^\d+$/.test(key)) {
      throw samplePatchError(`开票员样票编辑商品索引无效：${key}`, `items.${key}`, 'ISSUER_SAMPLE_PATCH_INVALID');
    }
    return [Number(key), item];
  });
}

function assertScalarObjectValues(value, prefix) {
  Object.entries(value).forEach(([key, fieldValue]) => {
    if (fieldValue !== null && typeof fieldValue === 'object') {
      throw samplePatchError(`开票员样票编辑字段 ${prefix}.${key} 格式错误`, `${prefix}.${key}`, 'ISSUER_SAMPLE_PATCH_INVALID');
    }
  });
}

function assertIssuerSamplePatch(input = {}, request = {}) {
  assertSampleObject(input, 'sample');
  Object.keys(input).forEach((key) => {
    if (!ISSUER_SAMPLE_ALLOWED_KEYS.has(key)) {
      throw samplePatchError(`开票员样票编辑不允许修改 ${key}`, key);
    }
  });
  if (input.buyer !== undefined) {
    assertAllowedKeys(input.buyer, ISSUER_BUYER_ALLOWED_KEYS, 'buyer');
    assertScalarObjectValues(input.buyer, 'buyer');
  }
  if (input.items !== undefined) {
    const entries = issuerItemPatchEntries(input.items);
    if (!entries.length) throw samplePatchError('样票至少需要一条商品明细', 'items', 'ISSUER_SAMPLE_PATCH_INVALID');
    entries.forEach(([index, itemPatch]) => {
      assertAllowedKeys(itemPatch, ISSUER_ITEM_ALLOWED_KEYS, `items.${index}`);
      assertScalarObjectValues(itemPatch, `items.${index}`);
    });
  }
  if (input.businessScenario !== undefined && !BUSINESS_SCENARIOS[String(input.businessScenario || '').trim()]) {
    throw samplePatchError('不支持的业务场景', 'businessScenario', 'ISSUER_SAMPLE_PATCH_INVALID');
  }
  const candidateScenario = String(input.businessScenario || request.businessScenario || 'normal');
  if (input.scenarioFields !== undefined) {
    const allowed = new Set(getScenarioFieldDefinitions(candidateScenario).map((field) => field.key));
    if (request.invoiceType === '数电票（通行费）') allowed.add('tollTaxTreatment');
    assertAllowedKeys(input.scenarioFields, allowed, 'scenarioFields');
    assertScalarObjectValues(input.scenarioFields, 'scenarioFields');
  }
  if (input.businessData !== undefined) {
    const allowed = new Set(request.invoiceType === '数电票（通行费）'
      ? ['tollTaxTreatment']
      : []);
    assertAllowedKeys(input.businessData, allowed, 'businessData');
    assertScalarObjectValues(input.businessData, 'businessData');
  }
  if (input.special !== undefined) {
    const allowed = new Set(getSpecialFieldDefinitions(request.invoiceType).map((field) => field.key));
    assertAllowedKeys(input.special, allowed, 'special');
    assertScalarObjectValues(input.special, 'special');
  }
  if (input.transport !== undefined) {
    assertAllowedKeys(input.transport, ISSUER_TRANSPORT_ALLOWED_KEYS, 'transport');
    assertScalarObjectValues(input.transport, 'transport');
  }
  ['remark', 'reason', 'operator'].forEach((key) => {
    if (input[key] !== undefined && typeof input[key] !== 'string') {
      throw samplePatchError(`开票员样票编辑字段 ${key} 格式错误`, key, 'ISSUER_SAMPLE_PATCH_INVALID');
    }
  });
}

function assertClientSamplePatch(input = {}, request = {}) {
  try {
    assertSampleObject(input, 'sample');
    Object.keys(input).forEach((key) => {
      if (!CLIENT_SAMPLE_ALLOWED_KEYS.has(key)) {
        throw samplePatchError(`客户样票编辑不允许修改 ${key}`, key);
      }
    });
    const sharedPatch = Object.fromEntries(
      Object.entries(input).filter(([key]) => ISSUER_SAMPLE_ALLOWED_KEYS.has(key) && !['operator', 'reason'].includes(key))
    );
    assertIssuerSamplePatch(sharedPatch, request);
    ['recipientEmail', 'recipientPhone'].forEach((key) => {
      if (input[key] !== undefined && typeof input[key] !== 'string') {
        throw samplePatchError(`客户样票编辑字段 ${key} 格式错误`, key, 'ISSUER_SAMPLE_PATCH_INVALID');
      }
    });
    if (input.attachmentIds !== undefined) {
      if (!Array.isArray(input.attachmentIds)
        || input.attachmentIds.length > 50
        || input.attachmentIds.some((value) => !['string', 'number'].includes(typeof value))) {
        throw samplePatchError('客户样票附件字段格式错误', 'attachmentIds', 'ISSUER_SAMPLE_PATCH_INVALID');
      }
    }
  } catch (error) {
    if (error.code === 'ISSUER_SAMPLE_FIELD_FORBIDDEN') error.code = 'CLIENT_SAMPLE_FIELD_FORBIDDEN';
    if (error.code === 'ISSUER_SAMPLE_PATCH_INVALID') error.code = 'CLIENT_SAMPLE_PATCH_INVALID';
    throw error;
  }
}

function mergeIssuerItemPatch(currentItems = [], patchItems) {
  const entries = issuerItemPatchEntries(patchItems);
  const replaceAll = Array.isArray(patchItems);
  const nextItems = replaceAll ? [] : currentItems.map((item) => ({ ...item }));
  entries.forEach(([index, patch]) => {
    if (!replaceAll && !nextItems[index]) {
      throw samplePatchError(`商品第 ${index + 1} 行不存在`, `items.${index}`, 'ISSUER_SAMPLE_PATCH_INVALID');
    }
    const current = currentItems[index] || {};
    const merged = { ...current, ...patch };
    if (patch.name !== undefined && String(patch.name).trim() !== String(current.name || '').trim()) {
      ITEM_MAPPING_FIELDS.forEach((key) => { delete merged[key]; });
    }
    nextItems[index] = merged;
  });
  return nextItems;
}

function normalizeIssuerSamplePatch(request, input, operator) {
  const patch = { ...input };
  if (input.items !== undefined) patch.items = mergeIssuerItemPatch(request.items || [], input.items);
  if (input.buyer !== undefined) {
    const buyer = { ...(request.buyer || {}), ...input.buyer };
    patch.buyerMeta = {
      ...(request.buyerMeta || {}),
      headerType: buyer.headerType || 'company',
      verified: true,
      selectedCompanyId: buyer.taxNumber || buyer.companyName || '',
      sourceLabel: '开票员样票修订',
      matchStatus: `已由${operator}核对购买方资料`,
      verifiedAt: new Date().toISOString()
    };
  }
  return patch;
}

function normalizeClientSamplePatch(request, input) {
  const patch = { ...input };
  if (input.items !== undefined) patch.items = mergeIssuerItemPatch(request.items || [], input.items);
  if (input.buyer !== undefined) {
    const before = request.buyer || {};
    const after = { ...before, ...input.buyer };
    const identityChanged = ['companyName', 'taxNumber', 'headerType']
      .some((key) => String(before[key] || '') !== String(after[key] || ''));
    if (identityChanged) {
      patch.buyerMeta = {
        ...(request.buyerMeta || {}),
        headerType: after.headerType || 'company',
        verified: false,
        selectedCompanyId: '',
        sourceLabel: '',
        matchStatus: '购买方抬头已修改，请重新核验',
        verifiedAt: ''
      };
    }
  }
  return patch;
}

function updateRequestCapabilities(item) {
  item.canClientWithdraw = item.status === 'pending';
  item.canClientEditSample = item.status === 'draft' || ['rejected', 'needs_customer_info', 'issue_failed'].includes(item.status);
  item.canIssuerEditSample = !['issued', 'cancelled'].includes(item.status);
  item.canRollback = ['ready_to_issue', 'issuing', 'issue_failed', 'reviewing', 'claimed'].includes(item.status);
  item.postIssueActionRequired = item.status === 'issued'
    ? '已开正式发票，票面错误或业务变化请走作废、红冲或重开流程。'
    : '';
  return item;
}

function negateMoney(value) {
  const number = Math.abs(Number(value || 0));
  return `-${number.toFixed(2)}`;
}

function createRedLetterItem(item = {}) {
  return {
    ...clone(item),
    unitPrice: negateMoney(item.unitPrice || item.amountWithTax || item.amount || 0),
    enteredUnitPrice: negateMoney(item.enteredUnitPrice || item.unitPrice || item.amountWithTax || item.amount || 0),
    enteredAmount: negateMoney(item.enteredAmount || item.amountWithTax || item.amount || 0),
    amountWithoutTax: negateMoney(item.amountWithoutTax),
    taxAmount: negateMoney(item.taxAmount),
    amount: negateMoney(item.amountWithTax || item.amount),
    amountWithTax: negateMoney(item.amountWithTax || item.amount)
  };
}

function redItemKey(item = {}, index = 0) {
  const businessKey = [item.taxClassificationCode, item.name, item.specification, item.unit]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join('|');
  return businessKey || `index:${index}`;
}

function usedRedRequests(store, original) {
  return (store.invoiceRequests || []).filter((item) => (
    item.tenantId === original.tenantId
    && item.sourceChannel === 'red_letter'
    && item.special && item.special.originalInvoiceRequestId === original.id
    && !['rejected', 'cancelled'].includes(item.status)
  ));
}

function assertRedBalance(original, priorRequests, candidate) {
  const usedAmountCents = priorRequests.reduce((sum, item) => sum + moneyToCents(item.totalAmount || '0'), 0);
  const usedTaxCents = priorRequests.reduce((sum, item) => sum + moneyToCents(item.totalTax || '0'), 0);
  const requestedAmountCents = moneyToCents(candidate.totalAmount || '0');
  const requestedTaxCents = moneyToCents(candidate.totalTax || '0');
  if (usedAmountCents + requestedAmountCents > moneyToCents(original.totalAmount || '0')
    || usedTaxCents + requestedTaxCents > moneyToCents(original.totalTax || '0')) {
    throw Object.assign(new Error('累计红字金额或税额超过原蓝票可红余额'), {
      statusCode: 409,
      code: 'RED_LETTER_BALANCE_EXCEEDED'
    });
  }
  const originalQuantity = new Map((original.items || []).map((item, index) => [
    redItemKey(item, index),
    Math.abs(Number(item.quantity || 0))
  ]));
  const usedQuantity = new Map();
  [...priorRequests, candidate].forEach((request) => {
    (request.items || []).forEach((item, index) => {
      const key = redItemKey(item, index);
      usedQuantity.set(key, Number(usedQuantity.get(key) || 0) + Math.abs(Number(item.quantity || 0)));
    });
  });
  for (const [key, quantity] of usedQuantity.entries()) {
    const sourceQuantity = Number(originalQuantity.get(key) || 0);
    if (sourceQuantity && quantity > sourceQuantity + 1e-8) {
      throw Object.assign(new Error('累计红字数量超过原蓝票可红数量'), {
        statusCode: 409,
        code: 'RED_LETTER_QUANTITY_EXCEEDED'
      });
    }
  }
}

function rememberCustomerRecipientInStore(store, request) {
  const email = String(request.recipientEmail || '').trim();
  const phone = String(request.recipientPhone || '').trim();
  if (!email && !phone) return;
  const entryCode = String(request.entryCode || '').toUpperCase();
  const taxNumber = String(request.buyer && request.buyer.taxNumber || '').toUpperCase();
  const customer = (store.tenantCustomers || []).find((item) => (
    item.tenantId === request.tenantId
    && (
      (request.customerId && item.id === request.customerId)
      || (entryCode && String(item.entryCode || '').toUpperCase() === entryCode)
      || (taxNumber && String(item.taxNumber || '').toUpperCase() === taxNumber)
    )
  ));
  if (!customer) return;
  if (email) customer.recipientEmail = email;
  if (phone) customer.recipientPhone = phone;
  customer.lastRequestAt = request.createdAt;
  customer.updatedAt = new Date().toISOString();
}

function appendRequestAuditEvent(store, request, identity = {}, action, metadata = {}) {
  appendAuditEventInStore(store, {
    tenantId: request.tenantId,
    accountId: identity.accountId || request.accountId,
    actorRole: (identity.roles || [])[0] || (identity.allTenants ? 'issuer' : 'tenant_owner'),
    action,
    targetType: 'invoice_request',
    targetId: request.id,
    requestId: identity.requestId,
    metadata: {
      entryMode: request.entryMode || request.sourceChannel || 'manual',
      productMode: request.productMode || '',
      sampleRevision: request.sampleRevision || request.sampleSnapshot?.revision || 1,
      sampleSnapshotHash: request.sampleSnapshot?.snapshotHash || '',
      ...metadata
    }
  });
}

function appendCreatedRequestEvent(store, request, operator, eventType = 'invoice_request_created') {
  store.invoiceRequestEvents = Array.isArray(store.invoiceRequestEvents) ? store.invoiceRequestEvents : [];
  store.invoiceRequestEvents.unshift({
    id: createId('request_event'),
    tenantId: request.tenantId,
    accountId: request.accountId,
    invoiceRequestId: request.id,
    requestNo: request.requestNo,
    status: request.status,
    eventType,
    operator: String(operator || request.accountId || 'system'),
    detail: request.statusLabel || request.status,
    createdAt: new Date().toISOString()
  });
}

async function createInvoiceRequest(identity, input, repositoryOptions = {}) {
  assertInvoiceInputAllowedForProductMode(input);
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
    validateRequest(created);
    const policyResult = applyInvoicePolicy(store, created);
    if (!(created.sourceChannel === 'pdf_reverse_sample' && created.special && created.special.pdfReverseImport === true)) {
      assertInvoicePolicyPassed(policyResult);
    }
    created.complianceSnapshot = evaluateRequestComplianceInStore(store, created);
    if (created.complianceSnapshot.blockingCount > 0) {
      const error = new Error('开票合规评估存在阻断项');
      error.statusCode = 400;
      error.code = 'COMPLIANCE_BLOCKED';
      error.details = created.complianceSnapshot.checks.filter((check) => (
        check.status !== 'passed' && check.severity === 'blocking'
      ));
      throw error;
    }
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
    updateRequestCapabilities(created);
    freezeInvoiceRequestSnapshot(store, created, { entryMode: created.entryMode });
    rememberCustomerRecipientInStore(store, created);
    if (isSampleOnly()) reserveSampleDraftsInStore(store, created.tenantId, 1);
    store.invoiceRequests.unshift(created);
    store.invoiceRequests = store.invoiceRequests.slice(0, 5000);
    appendRequestAuditEvent(
      store,
      created,
      identity,
      isSampleOnly() ? 'sample_created' : 'invoice_request_created'
    );
    appendCreatedRequestEvent(
      store,
      created,
      identity.accountId,
      isSampleOnly() ? 'sample_created' : 'invoice_request_created'
    );
    return created;
  }, {
    directScope: {
      client: repositoryOptions.client,
      tenantId: identity.tenantId,
      readCollections: [
        'invoiceRequests', 'invoiceLifecycleActions', 'executionPermits',
        'sellerProfiles', 'taxMappings', 'attachments', 'tenantCustomers',
        'tenantSettings'
      ],
      globalCollections: ['taxMappings'],
      writeCollections: [
        'invoiceRequests', 'attachments', 'tenantCustomers', 'tenantSettings',
        'invoiceRequestEvents', 'auditEvents'
      ]
    }
  });
  publish('invoice-request', { action: 'created', request });
  return request;
}

async function createRedLetterRequest(identity, requestId, input = {}, repositoryOptions = {}) {
  assertRealIssuanceAllowed();
  const created = await updateBusinessState((store) => {
    const original = store.invoiceRequests.find((item) => (
      item.id === requestId && item.tenantId === identity.tenantId
    ));
    if (!original) throw Object.assign(new Error('蓝字开票申请不存在'), { statusCode: 404 });
    if (original.status !== 'issued') {
      const error = new Error('只有已开具的蓝字发票可以发起红字申请');
      error.statusCode = 409;
      error.code = 'RED_LETTER_SOURCE_NOT_ISSUED';
      throw error;
    }
    const reason = String(input.reason || '').trim();
    if (!reason) throw Object.assign(new Error('请填写红字申请原因'), { statusCode: 400 });
    const buyerConfirmationStatus = String(input.buyerConfirmationStatus || 'not_confirmed').trim();
    if (!['not_confirmed', 'usage_confirmed', 'booked'].includes(buyerConfirmationStatus)) {
      throw Object.assign(new Error('购买方确认状态不正确'), { statusCode: 400, code: 'RED_BUYER_CONFIRMATION_INVALID' });
    }
    const now = new Date().toISOString();
    const priorRedRequests = usedRedRequests(store, original);
    const activeRed = priorRedRequests.find((item) => item.status !== 'issued');
    if (activeRed) {
      const error = new Error(`该蓝字发票已有红字申请处理中：${activeRed.requestNo}`);
      error.statusCode = 409;
      error.code = 'RED_LETTER_ALREADY_EXISTS';
      throw error;
    }
    const mode = String(input.mode || 'full').trim();
    if (mode === 'full' && priorRedRequests.length) {
      throw Object.assign(new Error('原蓝票已有部分红冲记录；继续红冲必须按剩余项目明细发起部分红冲'), {
        statusCode: 409,
        code: 'RED_LETTER_REMAINDER_DETAIL_REQUIRED'
      });
    }
    let redSource = original;
    if (mode === 'partial') {
      if (!Array.isArray(input.items) || !input.items.length) {
        throw Object.assign(new Error('部分红冲必须填写本次红冲的商品、数量和金额明细'), {
          statusCode: 400,
          code: 'RED_LETTER_PARTIAL_ITEMS_REQUIRED'
        });
      }
      redSource = buildRequest(store, identity, {
        ...publicCore(original),
        buyer: original.buyer,
        seller: original.seller,
        items: input.items,
        buyerMeta: original.buyerMeta,
        sourceChannel: 'red_letter'
      }, { type: 'red_letter' });
    }
    const request = {
      ...clone(original),
      id: createId('request'),
      requestNo: createRequestNo(store),
      source: 'red_letter',
      sourceBatchId: '',
      sourceTaskId: '',
      batchSequence: '',
      status: 'pending',
      statusLabel: STATUS_LABELS.pending,
      sourceChannel: 'red_letter',
      entryMode: 'red_letter',
      totalWithoutTax: negateMoney(redSource.totalWithoutTax),
      totalTax: negateMoney(redSource.totalTax),
      totalAmount: negateMoney(redSource.totalAmount),
      totalUppercase: `负${redSource.totalUppercase || ''}`,
      items: (redSource.items || []).map(createRedLetterItem),
      remark: String(input.remark || `红字申请，冲销蓝字发票 ${original.formalInvoiceNumber || original.requestNo}`).trim(),
      special: {
        ...(original.special || {}),
        redLetter: true,
        originalInvoiceRequestId: original.id,
        originalRequestNo: original.requestNo,
        originalInvoiceNumber: original.formalInvoiceNumber || '',
        reason,
        note: String(input.note || '').trim().slice(0, 500),
        mode,
        buyerConfirmationStatus
      },
      claimedBy: '',
      claimedAt: '',
      rejectionReason: '',
      issueFailureReason: '',
      manualActionRequired: '',
      formalInvoiceNumber: '',
      formalInvoiceUrl: '',
      formalInvoiceFileIds: [],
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
      duplicateKey: `red_letter:${original.id}`,
      duplicateOf: original.id,
      duplicateCheckedAt: now
    };
    assertRedBalance(original, priorRedRequests, request);
    const lifecycleAction = buildLifecycleAction(original, {
      actionType: 'red_letter',
      reason,
      mode: input.mode || 'full',
      buyerUsageConfirmed: buyerConfirmationStatus === 'usage_confirmed',
      buyerBooked: buyerConfirmationStatus === 'booked',
      note: input.note,
      sourceBlueInvoiceId: original.id,
      blueInvoiceNumber: original.formalInvoiceNumber
    }, identity);
    lifecycleAction.invoiceRequestId = request.id;
    lifecycleAction.requestNo = request.requestNo;
    request.redLetterStatus = lifecycleAction.status;
    request.special.lifecycleActionId = lifecycleAction.id;
    refreshSampleSnapshot(request);
    updateRequestCapabilities(request);
    appendAudit(request, 'red_letter_requested', identity.accountId, reason);
    freezeInvoiceRequestSnapshot(store, request, { entryMode: 'batch' });
    store.invoiceRequests.unshift(request);
    store.invoiceLifecycleActions = store.invoiceLifecycleActions || [];
    store.invoiceLifecycleActions.unshift(lifecycleAction);
    original.redLetterStatus = lifecycleAction.status;
    original.redLetterRequestId = request.id;
    original.redLetterRequestNo = request.requestNo;
    original.updatedAt = now;
    appendAudit(original, 'red_letter_requested', identity.accountId, reason);
    appendCreatedRequestEvent(store, request, identity.accountId, 'red_letter_request_created');
    store.invoiceRequests = store.invoiceRequests.slice(0, 5000);
    return { request, lifecycleAction };
  }, {
    directScope: {
      client: repositoryOptions.client,
      tenantId: identity.tenantId,
      readCollections: [
        'invoiceRequests', 'invoiceLifecycleActions', 'executionPermits',
        'sellerProfiles', 'taxMappings', 'tenantSettings'
      ],
      globalCollections: ['taxMappings'],
      writeCollections: [
        'invoiceRequests', 'invoiceLifecycleActions', 'invoiceRequestEvents', 'auditEvents'
      ]
    }
  });
  publish('invoice-request', { action: 'created', request: created.request });
  return created;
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
      { type: 'batch', batchId: batch.id, taskId: task.id, batchSequence: task.sequence }
    );
    const policyResult = applyInvoicePolicy(store, request);
    assertInvoicePolicyPassed(policyResult);
    request.complianceSnapshot = evaluateRequestComplianceInStore(store, request);
    if (request.complianceSnapshot.blockingCount > 0) {
      const error = new Error(`第 ${task.sequence} 张合规评估存在阻断项`);
      error.statusCode = 400;
      error.code = 'COMPLIANCE_BLOCKED';
      throw error;
    }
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
    appendRequestAuditEvent(store, request, {
      accountId: batch.accountId,
      tenantId: batch.tenantId
    }, isSampleOnly() ? 'sample_created' : 'invoice_request_created', { sourceBatchId: batch.id });
    appendCreatedRequestEvent(
      store,
      request,
      batch.accountId,
      isSampleOnly() ? 'sample_created' : 'invoice_request_created'
    );
    created.push(request);
  });
  store.invoiceRequests = store.invoiceRequests.slice(0, 5000);
  return created;
}

async function supplementClientRequest(identity, requestId, input = {}) {
  const updated = await updateBusinessState((store) => {
    const item = store.invoiceRequests.find((entry) => (
      entry.id === requestId
      && entry.tenantId === identity.tenantId
      && entry.accountId === identity.accountId
    ));
    if (!item) throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    assertRequestSnapshotMutableInStore(store, item);
    if (item.status === 'issued') {
      const error = new Error('已开票申请不能再补资料');
      error.statusCode = 409;
      error.code = 'ISSUER_ALREADY_ISSUED';
      throw error;
    }
    assertClientSamplePatch(input, item);
    const samplePatch = normalizeClientSamplePatch(item, input);
    recalculateRequestInStore(store, item, identity, samplePatch, {
      source: 'client',
      operator: identity.accountId,
      reason: '客户补充开票资料'
    });
    const pendingSeller = item.sellerVerification?.status === 'pending';
    transitionInvoiceRequestInStore(store, {
      tenantId: item.tenantId,
      requestId: item.id,
      toStatus: pendingSeller ? 'draft' : 'needs_customer_info',
      actor: identity,
      reason: '客户补充开票资料',
      action: 'client_supplemented'
    });
    updateRequestCapabilities(item);
    freezeInvoiceRequestSnapshot(store, item);
    appendAudit(item, 'client_supplemented', identity.accountId, '客户补充开票资料');
    appendRequestAuditEvent(store, item, identity, 'sample_edited', { editSource: 'client_supplement' });
    return item;
  }, requestMutationDirectOptions(identity.tenantId, requestId));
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
    assertRequestSnapshotMutableInStore(store, item);
    if (item.status !== 'draft' && !['rejected', 'needs_customer_info', 'issue_failed'].includes(item.status)) {
      const error = new Error('当前状态不能由客户直接修改，请等待开票员退回或撤回后再改');
      error.statusCode = 409;
      error.code = 'CLIENT_EDIT_NOT_ALLOWED';
      throw error;
    }
    assertClientSamplePatch(input, item);
    const samplePatch = normalizeClientSamplePatch(item, input);
    recalculateRequestInStore(store, item, identity, samplePatch, {
      source: 'client',
      operator: identity.accountId,
      reason: '客户修改样票后重新提交'
    });
    const policyResult = applyInvoicePolicy(store, item);
    assertInvoicePolicyPassed(policyResult);
    item.complianceSnapshot = evaluateRequestComplianceInStore(store, item);
    if (item.complianceSnapshot.blockingCount > 0) {
      const error = new Error('开票合规评估存在阻断项');
      error.statusCode = 400;
      error.code = 'COMPLIANCE_BLOCKED';
      error.details = item.complianceSnapshot.checks.filter((check) => (
        check.status !== 'passed' && check.severity === 'blocking'
      ));
      throw error;
    }
    const pendingSeller = item.sellerVerification?.status === 'pending';
    transitionInvoiceRequestInStore(store, {
      tenantId: item.tenantId,
      requestId: item.id,
      toStatus: pendingSeller ? 'draft' : 'pending',
      actor: identity,
      reason: '客户修改样票后重新提交',
      action: 'client_resubmitted'
    });
    item.rejectionReason = '';
    item.issueFailureReason = '';
    item.manualActionRequired = '';
    item.rollbackInfo = null;
    item.updatedAt = new Date().toISOString();
    updateRequestCapabilities(item);
    freezeInvoiceRequestSnapshot(store, item);
    appendAudit(item, 'client_resubmitted', identity.accountId, '客户补资料后重新提交');
    appendRequestAuditEvent(store, item, identity, 'sample_edited', { editSource: 'client_resubmit' });
    return item;
  }, requestMutationDirectOptions(identity.tenantId, requestId));
  publish('invoice-request', { action: 'updated', request: updated });
  return updated;
}

async function withdrawClientRequest(identity, requestId) {
  const updated = await updateBusinessState((store) => {
    const item = store.invoiceRequests.find((entry) => (
      entry.id === requestId
      && entry.tenantId === identity.tenantId
      && entry.accountId === identity.accountId
    ));
    if (!item) throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    if (item.status !== 'pending') {
      const error = new Error('只有会计接收前的申请可以撤回修改');
      error.statusCode = 409;
      error.code = 'CLIENT_WITHDRAW_NOT_ALLOWED';
      throw error;
    }
    transitionInvoiceRequestInStore(store, {
      tenantId: item.tenantId,
      requestId: item.id,
      toStatus: 'draft',
      actor: identity,
      reason: '客户撤回申请准备修改样票',
      action: 'sample_state_changed',
      metadata: { stateAction: 'withdraw' }
    });
    invalidateComplianceReview(item, '客户撤回修改');
    updateRequestCapabilities(item);
    appendAudit(item, 'client_withdrawn', identity.accountId, '客户撤回申请准备修改样票');
    return item;
  }, requestMutationDirectOptions(identity.tenantId, requestId));
  publish('invoice-request', { action: 'updated', request: updated });
  return updated;
}

async function updateIssuerSample(requestId, input = {}, identity = {}) {
  const legalDocuments = isSampleOnly() ? (await loadLegalDocuments()).documents : null;
  let statusMessage = null;
  const request = await updateBusinessState((store) => {
    const item = store.invoiceRequests.find((entry) => entry.id === requestId);
    if (!item || (!identity.allTenants && identity.tenantId && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    }
    if (legalDocuments) assertTenantSampleEditAccessInStore(store, item.tenantId, legalDocuments);
    if (item.status === 'issued') {
      const error = new Error(ISSUED_LOCK_MESSAGE);
      error.statusCode = 409;
      error.code = 'ISSUED_POST_ACTION_REQUIRED';
      throw error;
    }
    assertRequestSnapshotMutableInStore(store, item);
    const operator = String(input.operator || identity.displayName || identity.accountId || '').trim();
    if (!operator) throw Object.assign(new Error('请输入开票员姓名'), { statusCode: 400 });
    assertIssuerSamplePatch(input, item);
    const samplePatch = normalizeIssuerSamplePatch(item, input, operator);
    recalculateRequestInStore(store, item, {
      accountId: item.accountId,
      tenantId: item.tenantId
    }, samplePatch, {
      source: 'issuer',
      operator,
      reason: String(input.reason || '开票员修正样票字段').trim()
    });
    if (item.complianceSnapshot.blockingCount > 0) {
      throw Object.assign(new Error('样票修订后合规评估存在阻断项'), {
        statusCode: 400,
        code: 'COMPLIANCE_BLOCKED',
        details: item.complianceSnapshot.checks.filter((check) => (
          check.status !== 'passed' && check.severity === 'blocking'
        ))
      });
    }
    item.updatedAt = new Date().toISOString();
    updateRequestCapabilities(item);
    freezeInvoiceRequestSnapshot(store, item);
    appendAudit(item, 'issuer_sample_edited', operator, String(input.reason || '开票员修正样票字段'));
    appendRequestAuditEvent(store, item, identity, 'sample_edited', { editSource: 'issuer' });
    const messageInput = buildStatusMessage(item, item.status, operator);
    if (messageInput) statusMessage = createMessageInStore(store, item, messageInput);
    return item;
  }, identity.allTenants ? {} : {
    directScope: {
      tenantId: identity.tenantId,
      readCollections: [
        'invoiceRequests', 'invoiceFiles', 'executionPermits',
        'invoiceLifecycleActions', 'sellerProfiles', 'clientMessages'
      ],
      writeCollections: [
        'invoiceRequests', 'executionPermits', 'invoiceLifecycleActions',
        'clientMessages', 'invoiceRequestEvents', 'auditEvents'
      ]
    }
  });
  publish('invoice-request', { action: 'updated', request });
  if (statusMessage) publish('client-message', { action: 'created', message: statusMessage });
  return request;
}

async function rollbackIssuerRequest(requestId, input = {}, identity = {}) {
  let statusMessage = null;
  const request = await updateBusinessState((store) => {
    const item = store.invoiceRequests.find((entry) => entry.id === requestId);
    if (!item || (!identity.allTenants && identity.tenantId && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    }
    if (item.status === 'issued') {
      const error = new Error(ISSUED_LOCK_MESSAGE);
      error.statusCode = 409;
      error.code = 'ISSUED_POST_ACTION_REQUIRED';
      throw error;
    }
    const operator = String(input.operator || identity.displayName || identity.accountId || '').trim();
    if (!operator) throw Object.assign(new Error('请输入开票员姓名'), { statusCode: 400 });
    const reason = String(input.reason || input.rejectionReason || '').trim();
    if (!reason) throw Object.assign(new Error('回退时必须填写原因'), { statusCode: 400 });
    const nextStatus = String(input.nextStatus || '').trim();
    const allowed = {
      ready_to_issue: ['reviewing'],
      issuing: ['reviewing'],
      issue_failed: ['reviewing'],
      reviewing: ['needs_customer_info'],
      claimed: ['needs_customer_info']
    };
    if (!(allowed[item.status] || []).includes(nextStatus)) {
      const error = new Error('不支持的人工回退状态');
      error.statusCode = 400;
      error.code = 'ROLLBACK_STATUS_NOT_ALLOWED';
      throw error;
    }
    const previousStatus = item.status;
    transitionInvoiceRequestInStore(store, {
      tenantId: item.tenantId,
      requestId: item.id,
      toStatus: nextStatus,
      actor: { ...identity, displayName: operator },
      reason,
      action: 'sample_state_changed',
      metadata: { stateAction: 'issuer_rollback' }
    });
    item.rollbackInfo = {
      reason,
      missingTypes: Array.isArray(input.missingTypes) ? input.missingTypes.map(String).slice(0, 20) : [],
      nextStatus,
      notifyCustomer: input.notifyCustomer !== false,
      customerMessage: String(input.customerMessage || reason).trim(),
      previousStatus,
      operator,
      createdAt: new Date().toISOString()
    };
    item.manualActionRequired = item.rollbackInfo.customerMessage;
    if (nextStatus === 'needs_customer_info') item.rejectionReason = reason;
    item.updatedAt = new Date().toISOString();
    invalidateComplianceReview(item, '开票申请人工回退');
    updateRequestCapabilities(item);
    appendAudit(item, 'issuer_rollback', operator, reason);
    if (item.rollbackInfo.notifyCustomer) {
      statusMessage = createMessageInStore(store, item, {
        type: 'action_required',
        title: '开票申请需要补充',
        content: item.rollbackInfo.customerMessage,
        sender: operator,
        actionRequired: true
      });
    }
    return item;
  }, requestMutationDirectOptions(identity.tenantId || input.tenantId, requestId));
  publish('invoice-request', { action: 'updated', request });
  if (statusMessage) publish('client-message', { action: 'created', message: statusMessage });
  return request;
}

async function updateIssuerRequest(requestId, input, identity = {}) {
  if (directModeEnabled() && (!Number.isInteger(Number(input.expectedVersion)) || Number(input.expectedVersion) < 1)) {
    throw Object.assign(new Error('expectedVersion is required'), {
      statusCode: 400,
      code: 'INVOICE_REQUEST_VERSION_REQUIRED'
    });
  }
  const requestedStatus = String(input.status || '').trim();
  if (['ready_to_issue', 'issuing', 'issued', 'issue_failed'].includes(requestedStatus)
    || input.formalInvoiceNumber || input.formalInvoiceUrl || input.formalInvoiceFileId) {
    assertRealIssuanceAllowed();
  }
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
    if (['ready_to_issue', 'issuing', 'issued', 'issue_failed'].includes(status)
      || input.formalInvoiceNumber || input.formalInvoiceUrl || input.formalInvoiceFileId) {
      assertRealIssuanceAllowed(item);
    }
    if (item.claimedBy && input.action === 'claim' && item.claimedBy !== operator) {
      throw Object.assign(new Error(`任务已被 ${item.claimedBy} 认领`), { statusCode: 409 });
    }
    const previousStatus = item.status;
    if (previousStatus === 'issued' && status !== 'issued') {
      const error = new Error(ISSUED_LOCK_MESSAGE);
      error.statusCode = 409;
      error.code = 'ISSUED_POST_ACTION_REQUIRED';
      throw error;
    }
    if (previousStatus === 'issued' && (
      input.formalInvoiceNumber || input.formalInvoiceUrl || input.formalInvoiceFileId
    )) {
      const error = new Error(ISSUED_LOCK_MESSAGE);
      error.statusCode = 409;
      error.code = 'ISSUED_POST_ACTION_REQUIRED';
      throw error;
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
    if (status === 'ready_to_issue' || status === 'issuing' || status === 'issued') {
      freezeInvoiceRequestSnapshot(store, item);
      assertRequestCanIssueInStore(store, item);
    }
    let executionPermit = activePermitForRequest(store, item.id);
    if (status === 'issuing' || status === 'issued') {
      if (!executionPermit) {
        executionPermit = reserveExecutionPermitInStore(store, item, {
          channel: 'manual',
          attemptRef: `manual:${item.id}:${item.sampleRevision || 1}`,
          countsTowardAutoLimit: false
        });
      }
      if (executionPermit.status === 'reserved') {
        authorizeExecutionPermitInStore(store, item, executionPermit.id);
      }
      item.executionPermitId = executionPermit.id;
    }
    if (status === 'issue_failed' && executionPermit && executionPermit.status === 'result_unknown'
      && !String(input.resultEvidenceReference || '').trim()) {
      throw Object.assign(new Error('税局结果未知时不能直接标记失败；必须先提供税局或服务商未开票证据'), {
        statusCode: 409,
        code: 'RESULT_UNKNOWN_EVIDENCE_REQUIRED'
      });
    }
    transitionInvoiceRequestInStore(store, {
      tenantId: item.tenantId,
      requestId: item.id,
      toStatus: status,
      expectedVersion: input.expectedVersion,
      actor: { ...identity, displayName: operator },
      reason: input.rejectionReason || input.issueFailureReason || input.detail || '',
      action: input.action || 'status_changed',
      correlationRequestId: identity.requestId,
      metadata: {
        entryMode: item.entryMode || item.sourceChannel || 'manual',
        productMode: item.productMode || '',
        sampleRevision: item.sampleRevision || item.sampleSnapshot?.revision || 1,
        sampleSnapshotHash: item.sampleSnapshot?.snapshotHash || ''
      }
    });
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
    if (status === 'issued' && executionPermit) {
      markExecutionPermitResultInStore(store, item, executionPermit.id, 'issued', {
        formalInvoiceNumber: item.formalInvoiceNumber,
        resultReference: input.formalInvoiceFileId || item.formalInvoiceUrl
      });
    } else if (status === 'issue_failed' && executionPermit) {
      markExecutionPermitResultInStore(store, item, executionPermit.id, 'failed', {
        reason: input.resultEvidenceReference || input.issueFailureReason
      });
    } else if (status === 'cancelled' && executionPermit) {
      markExecutionPermitResultInStore(store, item, executionPermit.id, 'cancelled', {
        reason: input.detail || 'cancelled_by_issuer'
      });
    }
    item.updatedAt = new Date().toISOString();
    if (previousStatus !== status && !['ready_to_issue', 'issuing', 'issued'].includes(status)) {
      invalidateComplianceReview(item, '开票申请状态回退');
    }
    updateRequestCapabilities(item);
    appendAudit(item, input.action || 'status_changed', operator, input.detail || STATUS_LABELS[status]);
    const redLifecycle = item.sourceChannel === 'red_letter'
      ? (store.invoiceLifecycleActions || []).find((entry) => entry.invoiceRequestId === item.id && entry.actionType === 'red_letter')
      : null;
    if (redLifecycle && status === 'issuing') {
      redLifecycle.status = 'submitting';
      redLifecycle.updatedAt = item.updatedAt;
    }
    if (redLifecycle && status === 'issue_failed') {
      redLifecycle.status = 'manual_required';
      redLifecycle.updatedAt = item.updatedAt;
    }
    if (redLifecycle && status === 'issued') {
      redLifecycle.status = 'issued';
      redLifecycle.redInvoiceNumber = item.formalInvoiceNumber;
      redLifecycle.updatedAt = item.updatedAt;
    }
    if (status === 'ready_to_issue' || status === 'issuing' || status === 'issued') {
      upsertCustomerTemplateInStore(store, item, operator);
    }
    if (item.sourceChannel === 'red_letter' && status === 'issued' && item.special && item.special.originalInvoiceRequestId) {
      const original = store.invoiceRequests.find((entry) => (
        entry.id === item.special.originalInvoiceRequestId && entry.tenantId === item.tenantId
      ));
      if (original) {
        original.redLetterStatus = 'issued';
        original.redLetterRequestId = item.id;
        original.redLetterRequestNo = item.requestNo;
        original.redLetterInvoiceNumber = item.formalInvoiceNumber;
        original.updatedAt = item.updatedAt;
        appendAudit(original, 'red_letter_issued', operator, item.formalInvoiceNumber);
      }
    }
    const messageInput = buildStatusMessage(item, previousStatus, operator);
    if (messageInput) statusMessage = createMessageInStore(store, item, messageInput);
    return item;
  }, requestMutationDirectOptions(identity.tenantId || input.tenantId));
  publish('invoice-request', { action: 'updated', request });
  if (statusMessage) publish('client-message', { action: 'created', message: statusMessage });
  return request;
}


module.exports = {
  createBatchRequestsInStore,
  createInvoiceRequest,
  createRedLetterRequest,
  rollbackIssuerRequest,
  resubmitClientRequest,
  supplementClientRequest,
  updateIssuerRequest,
  updateIssuerSample,
  withdrawClientRequest
};
