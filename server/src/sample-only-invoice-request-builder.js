'use strict';

const { updateBusinessState } = require('./repositories/business-repository');
const { appendAuditEventInStore } = require('./audit-event-service');
const { buildStatusMessage, createMessageInStore } = require('./client-message-runtime');
const { bindAttachmentsToRequestInStore } = require('./sample-only-attachment-service');
const { assertInvoiceInputAllowedForProductMode } = require('./product-mode');
const { assertTenantSampleEditAccessInStore, loadLegalDocuments } = require('./onboarding-service');
const { reserveSampleDraftsInStore } = require('./sample-draft-quota-service');
const { buildDuplicateKey } = require('../../utils/invoice-submission-safety');
const { applyTaxMappingsToItems, MAPPING_FIELDS } = require('../../utils/tax-mapping-config');
const { BUSINESS_SCENARIOS, getScenarioFieldDefinitions } = require('../../utils/business-scenario-config');
const { getSpecialFieldDefinitions } = require('../../utils/invoice-types-config');
const { applyInvoicePolicy, assertInvoicePolicyPassed, normalizeMenuSelections } = require('./invoice-policy-service');
const { getTaxMappingsFromStore } = require('./tax-mapping-service');
const { evaluateRequestComplianceInStore, invalidateComplianceReview } = require('./compliance-service');
const { freezeInvoiceRequestSnapshot } = require('./invoice-request-contract-service');
const {
  STATUS_LABELS,
  appendAudit,
  buildRequest,
  createId,
  refreshSampleSnapshot,
  validateRequest
} = require('./invoice-request-shared');

const SAMPLE_KEYS = new Set([
  'buyer', 'items', 'businessScenario', 'scenarioFields', 'businessData', 'special', 'transport', 'remark',
  'recipientEmail', 'recipientPhone', 'attachmentIds', 'reason', 'operator'
]);
const BUYER_KEYS = new Set(['companyName', 'taxNumber', 'address', 'phone', 'bankName', 'bankAccount', 'headerType']);
const ITEM_KEYS = new Set(['name', 'specification', 'unit', 'quantity', 'unitPrice']);
const TRANSPORT_KEYS = new Set(['vehicleType', 'vehicleNumber', 'departure', 'destination', 'cargoName']);
const MAPPING_KEYS = new Set([...MAPPING_FIELDS, 'mappingSource', 'mappingConfidence', 'taxRate']);

function clone(value) {
  return JSON.parse(JSON.stringify(value ?? null));
}

function patchError(field, client = false) {
  return Object.assign(new Error(`样票字段不允许修改：${field}`), {
    statusCode: 400,
    code: client ? 'CLIENT_SAMPLE_FIELD_FORBIDDEN' : 'ISSUER_SAMPLE_FIELD_FORBIDDEN',
    field
  });
}

function assertObject(value, field, client) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw patchError(field, client);
}

function assertKeys(value, allowed, field, client) {
  assertObject(value, field, client);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw patchError(`${field}.${key}`, client);
}

function itemEntries(value, client) {
  if (Array.isArray(value)) return value.map((item, index) => [index, item]);
  assertObject(value, 'items', client);
  return Object.entries(value).map(([key, item]) => {
    if (!/^\d+$/.test(key)) throw patchError(`items.${key}`, client);
    return [Number(key), item];
  });
}

function assertPatch(input, request, client = false) {
  assertObject(input, 'sample', client);
  for (const key of Object.keys(input)) if (!SAMPLE_KEYS.has(key)) throw patchError(key, client);
  if (input.buyer !== undefined) assertKeys(input.buyer, BUYER_KEYS, 'buyer', client);
  if (input.items !== undefined) {
    const entries = itemEntries(input.items, client);
    if (!entries.length) throw patchError('items', client);
    entries.forEach(([index, item]) => assertKeys(item, ITEM_KEYS, `items.${index}`, client));
  }
  if (input.businessScenario !== undefined && !BUSINESS_SCENARIOS[String(input.businessScenario || '').trim()]) {
    throw patchError('businessScenario', client);
  }
  const scenario = String(input.businessScenario || request.businessScenario || 'normal');
  if (input.scenarioFields !== undefined) {
    const keys = new Set(getScenarioFieldDefinitions(scenario).map((field) => field.key));
    if (request.invoiceType === '数电票（通行费）') keys.add('tollTaxTreatment');
    assertKeys(input.scenarioFields, keys, 'scenarioFields', client);
  }
  if (input.businessData !== undefined) {
    assertKeys(input.businessData, new Set(request.invoiceType === '数电票（通行费）' ? ['tollTaxTreatment'] : []), 'businessData', client);
  }
  if (input.special !== undefined) {
    assertKeys(input.special, new Set(getSpecialFieldDefinitions(request.invoiceType).map((field) => field.key)), 'special', client);
  }
  if (input.transport !== undefined) assertKeys(input.transport, TRANSPORT_KEYS, 'transport', client);
  if (client && input.attachmentIds !== undefined && (!Array.isArray(input.attachmentIds) || input.attachmentIds.length > 50)) {
    throw patchError('attachmentIds', true);
  }
}

function mergeItems(current, patch) {
  if (patch === undefined) return current;
  const next = (current || []).map((item) => ({ ...item }));
  for (const [index, item] of itemEntries(patch, false)) {
    if (!next[index]) throw patchError(`items.${index}`);
    next[index] = { ...next[index], ...item };
    for (const key of MAPPING_KEYS) if (item.name !== undefined && key !== 'taxRate') delete next[index][key];
  }
  return next;
}

function normalizedPatch(request, input, client) {
  assertPatch(input, request, client);
  const result = { ...input };
  delete result.reason;
  delete result.operator;
  if (input.items !== undefined) result.items = mergeItems(request.items, input.items);
  if (input.buyer) result.buyer = { ...(request.buyer || {}), ...input.buyer };
  return result;
}

function calculatedInput(request, patch) {
  const input = {
    ...request,
    ...patch,
    seller: request.seller,
    buyer: { ...(request.buyer || {}), ...(patch.buyer || {}) },
    items: patch.items || request.items || [],
    scenarioFields: { ...(request.scenarioFields || {}), ...(patch.scenarioFields || {}) },
    businessData: { ...(request.businessData || {}), ...(patch.businessData || {}) },
    special: { ...(request.special || {}), ...(patch.special || {}) },
    transport: { ...(request.transport || {}), ...(patch.transport || {}) }
  };
  [
    'templateKey', 'variantKey', 'regionKey', 'contractSha256', 'evidenceBundleSha256',
    'sampleTemplateRef', 'sampleSnapshot', 'sampleTemplate', 'templateContract',
    'partyRoleMode', 'fixedValues', 'valueSources'
  ].forEach((field) => delete input[field]);
  return input;
}

function refreshCapabilities(request) {
  request.canClientWithdraw = request.status === 'pending';
  request.canClientEditSample = ['draft', 'rejected', 'needs_customer_info'].includes(request.status);
  request.canIssuerEditSample = !['cancelled'].includes(request.status);
}

function auditEvent(store, request, identity, action, metadata = {}) {
  appendAuditEventInStore(store, {
    tenantId: request.tenantId,
    accountId: identity.accountId || request.accountId,
    actorRole: (identity.roles || [])[0] || (identity.allTenants ? 'issuer' : 'tenant_owner'),
    action,
    targetType: 'invoice_request',
    targetId: request.id,
    requestId: identity.requestId,
    metadata: {
      productMode: 'sample_only',
      sampleRevision: request.sampleRevision || request.sampleSnapshot?.revision || 1,
      sampleSnapshotHash: request.sampleSnapshot?.snapshotHash || '',
      ...metadata
    }
  });
}

function applyChecks(store, request) {
  const result = applyInvoicePolicy(store, request);
  assertInvoicePolicyPassed(result);
  request.complianceSnapshot = evaluateRequestComplianceInStore(store, request);
  if (request.complianceSnapshot.blockingCount > 0) {
    throw Object.assign(new Error('样票合规评估存在阻断项'), {
      statusCode: 400,
      code: 'COMPLIANCE_BLOCKED',
      details: request.complianceSnapshot.checks.filter((check) => check.status !== 'passed' && check.severity === 'blocking')
    });
  }
}

function rebuild(store, request, identity, patch, source, reason) {
  const before = clone(request);
  const input = calculatedInput(request, patch);
  input.items = applyTaxMappingsToItems(input.items, input.invoiceType, getTaxMappingsFromStore(store), {
    menuSelections: input.menuSelections || []
  });
  const rebuilt = buildRequest(store, identity, input, {
    type: request.source,
    batchId: request.sourceBatchId,
    taskId: request.sourceTaskId
  });
  validateRequest(rebuilt);
  const preserved = ['id', 'requestNo', 'accountId', 'tenantId', 'source', 'sourceBatchId', 'sourceTaskId', 'createdAt', 'status'];
  for (const [key, value] of Object.entries(rebuilt)) if (!preserved.includes(key)) request[key] = clone(value);
  if (Array.isArray(patch.attachmentIds)) {
    request.attachmentIds = Array.from(new Set(patch.attachmentIds.map(String))).slice(0, 50);
    bindAttachmentsToRequestInStore(store, request, request.attachmentIds);
  }
  applyChecks(store, request);
  invalidateComplianceReview(request, reason);
  refreshSampleSnapshot(request);
  request.sampleRevisions = [...(request.sampleRevisions || []), {
    id: createId('sample_revision'),
    version: request.sampleRevision,
    source,
    operator: identity.accountId || 'issuer',
    reason,
    before: { totalAmount: before.totalAmount, buyerName: before.buyer?.companyName || '' },
    after: { totalAmount: request.totalAmount, buyerName: request.buyer?.companyName || '' },
    createdAt: new Date().toISOString()
  }].slice(-50);
}

async function createInvoiceRequest(identity, input) {
  assertInvoiceInputAllowedForProductMode(input);
  return updateBusinessState((store) => {
    const menuSelections = normalizeMenuSelections(input.menuSelections);
    const request = buildRequest(store, identity, {
      ...input,
      menuSelections,
      items: applyTaxMappingsToItems(input.items || [], input.invoiceType, getTaxMappingsFromStore(store), { menuSelections })
    });
    validateRequest(request);
    applyChecks(store, request);
    const duplicate = (store.invoiceRequests || []).find((item) => (
      item.tenantId === request.tenantId && item.status !== 'rejected'
      && ((item.riskControl?.duplicateKey || buildDuplicateKey(item)) === request.riskControl.duplicateKey)
    ));
    if (duplicate) throw Object.assign(new Error(`检测到疑似重复样票申请：${duplicate.requestNo}`), { statusCode: 409, code: 'INVOICE_DUPLICATE_RISK' });
    bindAttachmentsToRequestInStore(store, request, input.attachmentIds);
    reserveSampleDraftsInStore(store, request.tenantId, 1);
    refreshCapabilities(request);
    freezeInvoiceRequestSnapshot(store, request, { entryMode: request.entryMode });
    store.invoiceRequests.unshift(request);
    store.invoiceRequests = store.invoiceRequests.slice(0, 5000);
    auditEvent(store, request, identity, 'sample_created');
    return request;
  });
}

function createBatchRequestsInStore(store, batch) {
  const created = [];
  for (const task of batch.tasks) {
    const existing = store.invoiceRequests.find((item) => item.sourceBatchId === batch.id && item.sourceTaskId === task.id);
    if (existing) { created.push(existing); continue; }
    const request = buildRequest(store, { accountId: batch.accountId, tenantId: batch.tenantId }, {
      ...task,
      buyer: {
        companyName: task.buyerName, taxNumber: task.buyerTaxNumber, address: task.buyerAddress,
        phone: task.buyerPhone, bankName: task.buyerBankName, bankAccount: task.buyerBankAccount
      },
      items: task.items,
      sourceChannel: 'batch',
      buyerMeta: { headerType: 'company', verified: true, selectedCompanyId: task.buyerTaxNumber || task.buyerName }
    }, { type: 'batch', batchId: batch.id, taskId: task.id, batchSequence: task.sequence });
    applyChecks(store, request);
    refreshCapabilities(request);
    freezeInvoiceRequestSnapshot(store, request, { entryMode: 'batch' });
    store.invoiceRequests.unshift(request);
    auditEvent(store, request, { accountId: batch.accountId }, 'sample_created', { sourceBatchId: batch.id });
    created.push(request);
  }
  store.invoiceRequests = store.invoiceRequests.slice(0, 5000);
  return created;
}

async function editClient(identity, requestId, input, resubmit) {
  const legal = (await loadLegalDocuments()).documents;
  return updateBusinessState((store) => {
    const request = store.invoiceRequests.find((item) => item.id === requestId && item.tenantId === identity.tenantId && item.accountId === identity.accountId);
    if (!request) throw Object.assign(new Error('样票申请不存在'), { statusCode: 404 });
    assertTenantSampleEditAccessInStore(store, request.tenantId, legal);
    const patch = normalizedPatch(request, input, true);
    rebuild(store, request, identity, patch, 'client', resubmit ? '客户修改样票后重新提交' : '客户补充样票资料');
    request.status = request.sellerVerification?.status === 'pending' ? 'draft' : (resubmit ? 'pending' : 'needs_customer_info');
    request.statusLabel = STATUS_LABELS[request.status];
    request.updatedAt = new Date().toISOString();
    refreshCapabilities(request);
    freezeInvoiceRequestSnapshot(store, request);
    appendAudit(request, resubmit ? 'client_resubmitted' : 'client_supplemented', identity.accountId, '样票字段已更新');
    auditEvent(store, request, identity, 'sample_edited', { editSource: resubmit ? 'client_resubmit' : 'client_supplement' });
    return request;
  });
}

const supplementClientRequest = (identity, requestId, input = {}) => editClient(identity, requestId, input, false);
const resubmitClientRequest = (identity, requestId, input = {}) => editClient(identity, requestId, input, true);

async function withdrawClientRequest(identity, requestId) {
  const legal = (await loadLegalDocuments()).documents;
  return updateBusinessState((store) => {
    const request = store.invoiceRequests.find((item) => item.id === requestId && item.tenantId === identity.tenantId && item.accountId === identity.accountId);
    if (!request) throw Object.assign(new Error('样票申请不存在'), { statusCode: 404 });
    assertTenantSampleEditAccessInStore(store, request.tenantId, legal);
    if (request.status !== 'pending') throw Object.assign(new Error('当前状态不能撤回'), { statusCode: 409, code: 'CLIENT_WITHDRAW_NOT_ALLOWED' });
    request.status = 'draft';
    request.statusLabel = STATUS_LABELS.draft;
    request.updatedAt = new Date().toISOString();
    refreshCapabilities(request);
    appendAudit(request, 'client_withdrawn', identity.accountId, '客户撤回样票申请');
    auditEvent(store, request, identity, 'sample_state_changed', { stateAction: 'withdraw' });
    return request;
  });
}

async function updateIssuerSample(requestId, input = {}, identity = {}) {
  const legal = (await loadLegalDocuments()).documents;
  return updateBusinessState((store) => {
    const request = store.invoiceRequests.find((item) => item.id === requestId);
    if (!request || (!identity.allTenants && identity.tenantId && request.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('样票申请不存在'), { statusCode: 404 });
    }
    assertTenantSampleEditAccessInStore(store, request.tenantId, legal);
    const operator = String(input.operator || identity.displayName || identity.accountId || '').trim();
    if (!operator) throw Object.assign(new Error('请输入样票审核员姓名'), { statusCode: 400 });
    const patch = normalizedPatch(request, input, false);
    rebuild(store, request, { accountId: request.accountId, tenantId: request.tenantId }, patch, 'issuer', input.reason || '样票字段修订');
    request.updatedAt = new Date().toISOString();
    refreshCapabilities(request);
    freezeInvoiceRequestSnapshot(store, request);
    appendAudit(request, 'issuer_sample_edited', operator, input.reason || '样票字段修订');
    auditEvent(store, request, identity, 'sample_edited', { editSource: 'issuer' });
    const message = buildStatusMessage(request, request.status, operator);
    if (message) createMessageInStore(store, request, message);
    return request;
  });
}

module.exports = {
  createBatchRequestsInStore,
  createInvoiceRequest,
  resubmitClientRequest,
  supplementClientRequest,
  updateIssuerSample,
  withdrawClientRequest
};
