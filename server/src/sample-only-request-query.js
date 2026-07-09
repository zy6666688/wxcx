'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readBusinessState } = require('./repositories/business-repository');
const { listRequestMessages } = require('./client-message-runtime');
const { listRequestAttachments } = require('./sample-only-attachment-service');
const { getScenarioFieldDefinitions, missingScenarioFields } = require('../../utils/business-scenario-config');
const { getSampleTemplate } = require('../../utils/invoice-sample-template-config');
const { stableHash } = require('./invoice-capability-service');
const { resolveSampleTemplateRef } = require('./sample-template-service');
const config = require('./config');
const {
  assertTenantSampleEditAccessInStore,
  loadLegalDocuments
} = require('./onboarding-service');

const SAMPLE_ASSET_ROOT = path.resolve(__dirname, '..', 'public');
const CLIENT_EDITABLE_STATUSES = new Set(['draft', 'rejected', 'needs_customer_info']);
const ISSUER_EDITABLE_STATUSES = new Set(['draft', 'submitted', 'pending', 'claimed', 'reviewing', 'rejected', 'needs_customer_info']);
const SAMPLE_AUDIT_ACTIONS = new Set([
  'sample_created',
  'sample_edited',
  'sample_state_changed',
  'client_supplemented',
  'client_resubmitted',
  'client_withdrawn',
  'issuer_sample_edited'
]);

function resolveSampleTemplateImageUrl(template = {}) {
  const imagePath = String(template.imagePath || '').trim();
  const publicBaseUrl = String(config.publicBaseUrl || '').trim().replace(/\/+$/, '');
  return publicBaseUrl && imagePath
    ? `${publicBaseUrl}${imagePath.startsWith('/') ? '' : '/'}${imagePath}`
    : imagePath;
}

function sampleAssetContract(imagePath = '') {
  const relativePath = String(imagePath || '').trim().replace(/^[/\\]+/, '');
  if (!relativePath) return { imageSha256: '', imageMissingKey: 'missing:' };
  const filePath = path.resolve(SAMPLE_ASSET_ROOT, relativePath);
  const prefix = `${SAMPLE_ASSET_ROOT}${path.sep}`.toLowerCase();
  if (!filePath.toLowerCase().startsWith(prefix)) {
    return { imageSha256: '', imageMissingKey: `missing:${imagePath}` };
  }
  try {
    if (!fs.statSync(filePath).isFile()) throw new Error('not_file');
    return {
      imageSha256: crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex'),
      imageMissingKey: ''
    };
  } catch (_) {
    return { imageSha256: '', imageMissingKey: `missing:${imagePath}` };
  }
}

function previewValue(preview, fieldPath = '') {
  const parts = String(fieldPath).split('.');
  if (parts[0] === 'form') {
    if (parts[1] === 'special') return preview.special?.[parts[2]] || '';
    if (parts[1] === 'scenarioFields') return preview.scenarioFields?.[parts[2]] || '';
    if (parts[1] === 'invoiceName') return preview.invoiceType || '';
    if (parts[1] === 'invoiceNumber') return '不可用';
    if (parts[1] === 'invoiceDate') return preview.invoiceDate || String(preview.createdAt || '').slice(0, 10);
    if (parts[1] === 'companyName') return preview.buyer?.companyName || '';
    if (parts[1] === 'taxNumber') return preview.buyer?.taxNumber || '';
    if (parts[1] === 'address') return preview.buyer?.address || '';
    if (parts[1] === 'phone') return preview.buyer?.phone || '';
    if (parts[1] === 'bankName') return preview.buyer?.bankName || '';
    if (parts[1] === 'bankAccount') return preview.buyer?.bankAccount || '';
    if (parts[1] === 'remark') return preview.remark || '';
    if (parts[1] === 'drawer') return preview.drawer || preview.seller?.drawer || '';
    return preview[parts[1]] || '';
  }
  if (parts[0] === 'seller') {
    const seller = preview.seller || {};
    if (parts[1] === 'addressPhone') return [seller.address, seller.phone].filter(Boolean).join(' ');
    if (parts[1] === 'bankAccount') return [seller.bankName, seller.bankAccount].filter(Boolean).join(' ');
    return seller[parts[1]] || '';
  }
  if (parts[0] === 'items') return (preview.items || [])[Number(parts[1])]?.[parts[2]] || '';
  if (parts[0] === 'totals') {
    const aliases = {
      amountWithoutTax: 'totalWithoutTax',
      taxAmount: 'totalTax',
      amountWithTax: 'totalAmount',
      uppercaseAmount: 'totalUppercase'
    };
    return preview[aliases[parts[1]] || parts[1]] || '';
  }
  if (parts[0] === 'transport') return preview.transport?.[parts[1]] || '';
  return '';
}

function buildRemark(preview, metadata) {
  const base = String(preview.remark || '').trim();
  if (!metadata?.scenarioLabel) return base;
  const values = [`业务场景：${metadata.scenarioLabel}`];
  (metadata.fields || []).forEach(({ fieldPath, label }) => {
    const value = String(previewValue(preview, fieldPath) || '').trim();
    if (value) values.push(`${label}：${value}`);
  });
  if (base) values.push(`补充备注：${base}`);
  return values.join('；');
}

function layoutPercent(field = {}, page = {}) {
  if (field.layoutPercent && Object.keys(field.layoutPercent).length) return { ...field.layoutPercent };
  const width = Number(page.width || 0);
  const height = Number(page.height || 0);
  if (!width || !height) return {};
  return {
    x: Number(field.x || 0) / width * 100,
    y: Number(field.y || 0) / height * 100,
    w: Number(field.w || 0) / width * 100,
    h: Number(field.h || 0) / height * 100
  };
}

function buildFrozenTemplate(preview, contract = {}) {
  const remarkValue = buildRemark(preview, contract.remarkMetadata);
  const aliases = {};
  Object.entries(contract.fieldAliases || {}).forEach(([sourcePath, targetPath]) => {
    if (targetPath !== 'form.remark' && !aliases[targetPath]) aliases[targetPath] = sourcePath;
  });
  const valueFor = (fieldPath) => {
    if (fieldPath === 'form.remark') return remarkValue;
    if (Object.prototype.hasOwnProperty.call(contract.fixedValues || {}, fieldPath)) {
      return contract.fixedValues[fieldPath];
    }
    const sourcePath = contract.valueSources?.[fieldPath] || aliases[fieldPath] || '';
    const projected = sourcePath ? previewValue(preview, sourcePath) : '';
    return String(projected ?? '').trim() ? projected : previewValue(preview, fieldPath);
  };
  return {
    ...contract,
    page: { ...(contract.page || {}) },
    backgroundReasons: [...(contract.backgroundReasons || [])],
    fieldAliases: { ...(contract.fieldAliases || {}) },
    fixedValues: { ...(contract.fixedValues || {}) },
    valueSources: { ...(contract.valueSources || {}) },
    remarkMetadata: contract.remarkMetadata ? {
      scenarioLabel: contract.remarkMetadata.scenarioLabel || '',
      fields: (contract.remarkMetadata.fields || []).map((field) => ({ ...field }))
    } : null,
    fields: (contract.fields || []).map((field) => ({
      ...field,
      layoutPercent: layoutPercent(field, contract.page),
      value: valueFor(field.fieldPath)
    })),
    imageUrl: resolveSampleTemplateImageUrl(contract)
  };
}

function stalePreview(preview, reason) {
  return {
    ...preview,
    sampleTemplate: null,
    sampleTemplateStatus: 'stale',
    sampleTemplateStale: true,
    sampleTemplateStaleReason: reason,
    sampleTemplateStaleMessage: '样票模板或证据已变化，请重新保存生成新版本。'
  };
}

function evidenceHash(snapshot = {}) {
  if (Object.hasOwn(snapshot, 'evidenceBundleSha256')) return snapshot.evidenceBundleSha256 || '';
  if (Object.hasOwn(snapshot.sampleTemplateRef || {}, 'evidenceBundleSha256')) {
    return snapshot.sampleTemplateRef.evidenceBundleSha256 || '';
  }
  if (Object.hasOwn(snapshot.template || {}, 'evidenceBundleSha256')) {
    return snapshot.template.evidenceBundleSha256 || '';
  }
  return null;
}

function buildSamplePreview(request = {}) {
  const snapshot = request.sampleSnapshot;
  if (!snapshot) return null;
  const sellerVerification = snapshot.sellerVerification || request.sellerVerification || {};
  const preview = {
    invoiceType: snapshot.invoiceType || request.invoiceType || '',
    invoiceMedium: snapshot.invoiceMedium || request.invoiceMedium || '',
    invoiceKind: snapshot.invoiceKind || request.invoiceKind || '',
    layoutTemplate: snapshot.templateKey || snapshot.template?.key || '',
    businessScenario: snapshot.businessScenario || request.businessScenario || 'normal',
    partyRoleMode: snapshot.partyRoleMode || request.partyRoleMode || 'standard_sale',
    scenarioFields: { ...(snapshot.scenarioFields || {}) },
    businessData: { ...(snapshot.businessData || {}) },
    regionKey: snapshot.regionKey || request.regionKey || '',
    priceMode: snapshot.priceMode || request.priceMode || '',
    includeTax: snapshot.includeTax !== false,
    buyer: { ...(snapshot.buyer || {}) },
    seller: { ...(snapshot.seller || {}) },
    items: (snapshot.items || request.items || []).map((item) => ({ ...item })),
    totalWithoutTax: snapshot.totalWithoutTax ?? request.totalWithoutTax ?? '',
    totalTax: snapshot.totalTax ?? request.totalTax ?? '',
    totalAmount: snapshot.totalAmount ?? request.totalAmount ?? '',
    totalUppercase: snapshot.totalUppercase ?? request.totalUppercase ?? '',
    remark: snapshot.remark || request.remark || '',
    drawer: snapshot.seller?.drawer || request.drawer || '',
    special: { ...(snapshot.special || {}) },
    transport: { ...(snapshot.transport || {}) },
    invoiceDate: snapshot.invoiceDate || request.invoiceDate || '',
    createdAt: snapshot.updatedAt || request.createdAt || '',
    sellerVerification,
    watermarkText: snapshot.watermarkText || (sellerVerification.status === 'pending'
      ? '主体未核验 · 样票 · 非正式发票 · 不可查验'
      : '样票 · 非正式发票 · 不可查验'),
    isFormal: false
  };
  if (snapshot.templateContract) {
    if (!snapshot.templateVersion || stableHash(snapshot.templateContract) !== snapshot.templateVersion) {
      return stalePreview(preview, 'SAMPLE_TEMPLATE_CONTRACT_INVALID');
    }
    const currentImage = sampleAssetContract(snapshot.templateContract.imagePath);
    if (currentImage.imageSha256 !== String(snapshot.templateContract.imageSha256 || '')
      || currentImage.imageMissingKey !== String(snapshot.templateContract.imageMissingKey || '')) {
      return stalePreview(preview, 'SAMPLE_TEMPLATE_ASSET_CHANGED');
    }
    return {
      ...preview,
      sampleTemplate: buildFrozenTemplate(preview, snapshot.templateContract),
      sampleTemplateStatus: 'frozen',
      sampleTemplateStale: false
    };
  }
  const contractHash = snapshot.contractSha256
    || snapshot.sampleTemplateRef?.contractSha256
    || snapshot.template?.contractSha256
    || '';
  if (!contractHash) return stalePreview(preview, 'SAMPLE_TEMPLATE_CONTRACT_MISSING');
  const frozenEvidenceHash = evidenceHash(snapshot);
  if (frozenEvidenceHash === null) return stalePreview(preview, 'SAMPLE_EVIDENCE_REFERENCE_MISSING');
  const currentRef = resolveSampleTemplateRef(preview);
  const templateKey = snapshot.templateKey || snapshot.sampleTemplateRef?.templateKey || snapshot.template?.key || '';
  const variantKey = snapshot.variantKey || snapshot.sampleTemplateRef?.variantKey || snapshot.template?.variantKey || '';
  const regionKey = snapshot.regionKey || snapshot.sampleTemplateRef?.regionKey || '';
  if ((templateKey && templateKey !== currentRef.templateKey)
    || (variantKey && variantKey !== currentRef.variantKey)
    || (regionKey && regionKey !== currentRef.regionKey)) {
    return stalePreview(preview, 'SAMPLE_TEMPLATE_VARIANT_CHANGED');
  }
  if (contractHash !== currentRef.contractSha256) return stalePreview(preview, 'SAMPLE_TEMPLATE_CONTRACT_CHANGED');
  if (frozenEvidenceHash !== (currentRef.evidenceBundleSha256 || '')) {
    return stalePreview(preview, 'SAMPLE_EVIDENCE_CHANGED');
  }
  const sampleTemplate = getSampleTemplate(preview);
  return {
    ...preview,
    sampleTemplate: { ...sampleTemplate, imageUrl: resolveSampleTemplateImageUrl(sampleTemplate) },
    sampleTemplateStatus: 'legacy_verified',
    sampleTemplateStale: false
  };
}

function issuerSampleEditability(store, request = {}, documents = []) {
  if (!ISSUER_EDITABLE_STATUSES.has(request.status)) {
    return { canIssuerEditSample: false, editBlockReason: 'SAMPLE_STATUS_READ_ONLY' };
  }
  try {
    assertTenantSampleEditAccessInStore(store, request.tenantId, documents);
    return { canIssuerEditSample: true, editBlockReason: '' };
  } catch (error) {
    return {
      canIssuerEditSample: false,
      editBlockReason: error.code || 'ONBOARDING_ACTION_FORBIDDEN'
    };
  }
}

function clientSampleEditability(store, request = {}, documents = []) {
  const canEditByStatus = CLIENT_EDITABLE_STATUSES.has(request.status);
  const canWithdrawByStatus = request.status === 'pending';
  if (!canEditByStatus && !canWithdrawByStatus) {
    return {
      canClientEditSample: false,
      canClientWithdraw: false,
      editBlockReason: 'SAMPLE_STATUS_READ_ONLY'
    };
  }
  try {
    assertTenantSampleEditAccessInStore(store, request.tenantId, documents);
    return {
      canClientEditSample: canEditByStatus,
      canClientWithdraw: canWithdrawByStatus,
      editBlockReason: canEditByStatus ? '' : 'SAMPLE_STATUS_READ_ONLY'
    };
  } catch (error) {
    return {
      canClientEditSample: false,
      canClientWithdraw: false,
      editBlockReason: error.code || 'ONBOARDING_ACTION_FORBIDDEN'
    };
  }
}

function sampleActions(request = {}, options = {}) {
  const needsSupplement = ['rejected', 'needs_customer_info'].includes(request.status);
  const issuerEditability = options.issuer && options.store
    ? issuerSampleEditability(options.store, request, options.legalDocuments || [])
    : options.issuer
      ? { canIssuerEditSample: ISSUER_EDITABLE_STATUSES.has(request.status), editBlockReason: '' }
      : { canIssuerEditSample: ISSUER_EDITABLE_STATUSES.has(request.status) };
  const clientEditability = !options.issuer && options.store
    ? clientSampleEditability(options.store, request, options.legalDocuments || [])
    : !options.issuer ? {
        canClientEditSample: CLIENT_EDITABLE_STATUSES.has(request.status),
        canClientWithdraw: request.status === 'pending',
        editBlockReason: ''
      } : {
        canClientEditSample: CLIENT_EDITABLE_STATUSES.has(request.status),
        canClientWithdraw: request.status === 'pending'
      };
  return {
    canSupplement: needsSupplement,
    ...clientEditability,
    ...issuerEditability,
    nextAction: needsSupplement ? 'supplement' : 'view_sample',
    nextActionLabel: needsSupplement ? '补充样票资料' : '查看样票',
    nextActionDetail: needsSupplement
      ? '请按提示补充样票资料，保存后会生成新版本。'
      : '当前为样票版，可查看样票和修订记录，不会生成可查验票据。'
  };
}

function projectRequest(request = {}, options = {}) {
  return {
    id: request.id,
    tenantId: options.issuer ? request.tenantId : undefined,
    requestNo: request.requestNo || '',
    status: request.status || '',
    statusLabel: request.statusLabel || '',
    productMode: 'sample_only',
    entryMode: request.entryMode || '',
    sourceChannel: request.sourceChannel || '',
    sourceBatchId: request.sourceBatchId || '',
    sourceTaskId: request.sourceTaskId || '',
    invoiceType: request.invoiceType || '',
    invoiceMedium: request.invoiceMedium || '',
    invoiceKind: request.invoiceKind || '',
    businessScenario: request.businessScenario || 'normal',
    businessTag: request.businessTag || '',
    partyRoleMode: request.partyRoleMode || 'standard_sale',
    regionKey: request.regionKey || '',
    scenarioFields: { ...(request.scenarioFields || {}) },
    businessData: { ...(request.businessData || {}) },
    buyer: { ...(request.buyer || {}) },
    seller: { ...(request.seller || {}) },
    sellerVerification: { ...(request.sellerVerification || {}) },
    sellerSourceId: request.sellerSourceId || '',
    sellerSourceHash: request.sellerSourceHash || '',
    items: (request.items || []).map((item) => ({ ...item })),
    includeTax: request.includeTax !== false,
    priceMode: request.priceMode || '',
    totalWithoutTax: request.totalWithoutTax || '',
    totalTax: request.totalTax || '',
    totalAmount: request.totalAmount || '',
    totalUppercase: request.totalUppercase || '',
    remark: request.remark || '',
    special: { ...(request.special || {}) },
    transport: { ...(request.transport || {}) },
    recipientEmail: request.recipientEmail || '',
    recipientPhone: request.recipientPhone || '',
    drawer: request.drawer || '',
    reviewer: request.reviewer || '',
    payee: request.payee || '',
    attachmentIds: [...(request.attachmentIds || [])],
    sampleRevision: Number(request.sampleRevision || request.sampleSnapshot?.revision || 0),
    sampleSnapshot: request.sampleSnapshot ? { ...request.sampleSnapshot } : null,
    sampleContractState: request.sampleContractState ? { ...request.sampleContractState } : null,
    executionDecision: request.executionDecision ? { ...request.executionDecision } : null,
    complianceSnapshot: request.complianceSnapshot ? { ...request.complianceSnapshot } : null,
    policyChecks: [...(request.policyChecks || [])],
    submissionChecks: [...(request.submissionChecks || [])],
    warnings: [...(request.warnings || [])],
    auditTrail: (request.auditTrail || [])
      .filter((entry) => SAMPLE_AUDIT_ACTIONS.has(entry.action))
      .map((entry) => ({
        id: entry.id || '',
        action: entry.action,
        operator: entry.operator || '',
        detail: entry.detail || '',
        createdAt: entry.createdAt || ''
      })),
    rejectionReason: request.rejectionReason || '',
    createdAt: request.createdAt || '',
    updatedAt: request.updatedAt || '',
    samplePreview: buildSamplePreview(request),
    ...sampleActions(request, options)
  };
}

function customerSnapshot(store, request) {
  const entryCode = String(request.entryCode || '').toUpperCase();
  const customer = (store.tenantCustomers || []).find((item) => item.tenantId === request.tenantId
    && ((request.customerId && item.id === request.customerId)
      || (entryCode && String(item.entryCode || '').toUpperCase() === entryCode)));
  if (!customer) return { id: request.customerId || '', entryCode: request.entryCode || '' };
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
    tags: [...(customer.tags || [])],
    note: customer.note || ''
  };
}

function reviewContext(request) {
  const scenarioFields = request.scenarioFields || {};
  const scenarioFieldDetails = getScenarioFieldDefinitions(request.businessScenario).map((field) => ({
    key: field.key,
    label: field.label,
    required: Boolean(field.required),
    value: String(scenarioFields[field.key] || '').trim(),
    missing: Boolean(field.required && !String(scenarioFields[field.key] || '').trim())
  }));
  const missingFields = [
    ...missingScenarioFields(request.businessScenario, scenarioFields)
      .map((field) => ({ key: field.key, label: field.label, source: 'businessScenario' })),
    ...(request.submissionChecks || [])
      .filter((check) => check.status === 'blocked')
      .map((check) => ({ key: check.key, label: check.title, detail: check.detail, source: 'submissionCheck' }))
  ];
  const item = (request.items || [])[0] || {};
  return {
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
      '核对税收分类编码和可选会计科目',
      '核对已扫描附件并保存样票'
    ]
  };
}

async function listClientRequests(identity, filters = {}) {
  const [store, legalManifest] = await Promise.all([readBusinessState(), loadLegalDocuments()]);
  return (store.invoiceRequests || [])
    .filter((item) => item.tenantId === identity.tenantId && item.accountId === identity.accountId)
    .filter((item) => !filters.status || item.status === filters.status)
    .filter((item) => !filters.sourceChannel || item.sourceChannel === filters.sourceChannel)
    .filter((item) => !filters.sourceBatchId || item.sourceBatchId === filters.sourceBatchId)
    .map((request) => projectRequest(request, {
      store,
      legalDocuments: legalManifest.documents
    }));
}

async function listIssuerRequests(filters = {}) {
  const [store, legalManifest] = await Promise.all([readBusinessState(), loadLegalDocuments()]);
  const identity = filters.identity || {};
  const keyword = String(filters.keyword || '').trim().toLowerCase();
  return (store.invoiceRequests || [])
    .filter((item) => identity.allTenants || !identity.tenantId || item.tenantId === identity.tenantId)
    .filter((item) => !filters.status || item.status === filters.status)
    .filter((item) => !keyword || [
      item.requestNo,
      item.buyer?.companyName,
      item.buyer?.taxNumber,
      item.seller?.companyName
    ].join(' ').toLowerCase().includes(keyword))
    .map((request) => projectRequest(request, {
      issuer: true,
      store,
      legalDocuments: legalManifest.documents
    }));
}

async function getIssuerRequest(requestId, identity = {}) {
  const [store, legalManifest] = await Promise.all([readBusinessState(), loadLegalDocuments()]);
  const request = (store.invoiceRequests || []).find((item) => item.id === requestId);
  if (!request || (!identity.allTenants && identity.tenantId && request.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('样票申请不存在'), { statusCode: 404, code: 'SAMPLE_REQUEST_NOT_FOUND' });
  }
  return {
    ...projectRequest(request, {
      issuer: true,
      store,
      legalDocuments: legalManifest.documents
    }),
    customerProfile: customerSnapshot(store, request),
    ...reviewContext(request),
    clientMessages: (await listRequestMessages(requestId)).filter((message) => message.type !== 'issued'),
    attachments: await listRequestAttachments(requestId)
  };
}

module.exports = {
  buildSamplePreview,
  clientSampleEditability,
  getIssuerRequest,
  issuerSampleEditability,
  listClientRequests,
  listIssuerRequests,
  projectRequest
};
