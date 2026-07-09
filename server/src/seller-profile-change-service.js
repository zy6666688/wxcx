'use strict';

const config = require('./config');
const { appendAuditEventInStore } = require('./audit-event-service');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const {
  profileReadiness,
  saveSellerProfileInStore,
  stableProfileHash
} = require('./seller-profile-runtime');
const { getOnboarding, setTenantOnboardingStatusInStore } = require('./onboarding-service');
const { isSampleOnly } = require('./product-mode');

const FIELD_LABELS = {
  companyName: '企业全称',
  taxNumber: '统一社会信用代码',
  address: '注册地址',
  phone: '注册电话',
  bankName: '开户银行',
  bankAccount: '银行账号',
  payee: '收款人',
  reviewer: '复核人',
  drawer: '开票人',
  taxResponsibleName: '税务负责人',
  taxResponsiblePhone: '税务负责人电话',
  taxpayerType: '纳税人类型',
  industry: '行业',
  taxRegion: '税区',
  taxMethod: '计税方式',
  defaultInvoiceMedium: '默认发票介质',
  defaultInvoiceKind: '默认发票种类',
  defaultBusinessScenario: '默认业务场景'
};
const EVIDENCE_TYPES = new Set(['business_license', 'taxpayer_status', 'applicant_authorization']);

function cleanText(value, maxLength = 500) {
  return String(value || '').trim().slice(0, maxLength);
}

function createId() {
  return `seller_change_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function normalizePatch(input = {}) {
  const source = input.profile || input.requestedProfile || input.fields || {};
  const patch = Object.keys(FIELD_LABELS).reduce((result, key) => {
    if (source[key] !== undefined) result[key] = cleanText(source[key], 1000);
    return result;
  }, {});
  if (patch.taxNumber) patch.taxNumber = patch.taxNumber.toUpperCase();
  ['qualifiedInvoiceTypes', 'invoiceQualifications'].forEach((key) => {
    if (Array.isArray(source[key])) {
      patch[key] = Array.from(new Set(source[key].map((item) => cleanText(item, 120)).filter(Boolean))).slice(0, 100);
    }
  });
  return patch;
}

function buildDiff(current = {}, patch = {}) {
  return Object.keys(patch)
    .filter((key) => JSON.stringify(current[key] || '') !== JSON.stringify(patch[key] || ''))
    .map((key) => ({
      key,
      label: FIELD_LABELS[key] || key,
      before: Array.isArray(current[key]) ? current[key] : cleanText(current[key], 1000),
      after: Array.isArray(patch[key]) ? patch[key] : cleanText(patch[key], 1000)
    }));
}

function canReview(identity) {
  return (identity.permissions || []).includes('*') || (
    identity.onboardingAllTenants === true
    && (identity.permissions || []).includes('seller_profile.review')
  );
}

function ensureTenantAccess(identity, item, review = false) {
  const allowed = review
    ? canReview(identity)
    : item && item.tenantId === identity.tenantId;
  if (!item || !allowed) {
    throw Object.assign(new Error('身份变更申请不存在'), { statusCode: 404, code: 'SELLER_PROFILE_CHANGE_NOT_FOUND' });
  }
}

function normalizeContact(input = {}) {
  const source = input.contact || {};
  return {
    name: cleanText(source.name || input.contactName, 120),
    phone: cleanText(source.phone || input.contactPhone, 40)
  };
}

function normalizeEvidence(input = {}) {
  const source = Array.isArray(input.evidence) ? input.evidence : input.evidenceAttachments;
  const evidence = (Array.isArray(source) ? source : []).map((item) => ({
    type: cleanText(item.type || item.evidenceType, 80),
    attachmentId: cleanText(item.attachmentId || item.id, 160)
  }));
  if (evidence.some((item) => !EVIDENCE_TYPES.has(item.type) || !item.attachmentId)) {
    throw Object.assign(new Error('主体证据类型或附件无效'), { statusCode: 400, code: 'SELLER_PROFILE_EVIDENCE_INVALID' });
  }
  if (new Set(evidence.map((item) => item.type)).size !== evidence.length) {
    throw Object.assign(new Error('同类主体证据只能提交一份'), { statusCode: 400, code: 'SELLER_PROFILE_EVIDENCE_DUPLICATE' });
  }
  return evidence;
}

function validateInitialApplication(input, requestedProfile, contact, evidence) {
  const readiness = profileReadiness(requestedProfile);
  if (!readiness.sellerProfileReady) {
    throw Object.assign(new Error(`首次主体申请资料不完整：${readiness.blockingFields.map((item) => item.label).join('、')}`), {
      statusCode: 400,
      code: 'SELLER_PROFILE_INITIAL_INCOMPLETE',
      blockingFields: readiness.blockingFields
    });
  }
  if (!/^[0-9A-HJ-NPQRTUWXY]{15,20}$/i.test(requestedProfile.taxNumber)) {
    throw Object.assign(new Error('统一社会信用代码格式不正确'), { statusCode: 400, code: 'SELLER_PROFILE_TAX_NUMBER_INVALID' });
  }
  if (!/^[0-9]{8,40}$/.test(requestedProfile.bankAccount)) {
    throw Object.assign(new Error('银行账号格式不正确'), { statusCode: 400, code: 'SELLER_PROFILE_BANK_ACCOUNT_INVALID' });
  }
  if (!contact.name || !/^[0-9+() -]{6,40}$/.test(contact.phone)) {
    throw Object.assign(new Error('请填写联系人姓名和有效联系电话'), { statusCode: 400, code: 'SELLER_PROFILE_CONTACT_REQUIRED' });
  }
  if ((requestedProfile.taxResponsibleName || requestedProfile.taxResponsiblePhone)
    && (!requestedProfile.taxResponsibleName || !/^[0-9+() -]{6,40}$/.test(requestedProfile.taxResponsiblePhone))) {
    throw Object.assign(new Error('税务负责人姓名和联系电话必须同时填写'), { statusCode: 400, code: 'SELLER_PROFILE_TAX_RESPONSIBLE_INVALID' });
  }
  const requiredEvidence = ['business_license', 'taxpayer_status'];
  if (input.applicantIsLegalRepresentative === false) requiredEvidence.push('applicant_authorization');
  const missing = requiredEvidence.filter((type) => !evidence.some((item) => item.type === type));
  if (missing.length) {
    throw Object.assign(new Error('首次主体申请缺少必要证明材料'), {
      statusCode: 400,
      code: 'SELLER_PROFILE_EVIDENCE_REQUIRED',
      details: { missingEvidenceTypes: missing }
    });
  }
}

function assertEvidenceOwnership(store, identity, evidence) {
  evidence.forEach((item) => {
    const attachment = (store.attachments || []).find((entry) => entry.id === item.attachmentId);
    if (!attachment || attachment.tenantId !== identity.tenantId || attachment.accountId !== identity.accountId) {
      throw Object.assign(new Error('主体证明附件不存在'), { statusCode: 404, code: 'SELLER_PROFILE_EVIDENCE_NOT_FOUND' });
    }
    if (config.fileScanMode === 'required' && attachment.scanStatus !== 'clean') {
      throw Object.assign(new Error('主体证明附件尚未通过安全扫描'), { statusCode: 409, code: 'SELLER_PROFILE_EVIDENCE_NOT_CLEAN' });
    }
  });
}

function publicRequest(item = {}) {
  return {
    id: item.id,
    kind: item.kind || 'change',
    tenantId: item.tenantId,
    accountId: item.accountId,
    status: item.status,
    reason: item.reason,
    rejectReason: item.rejectReason || '',
    contact: item.contact || {},
    applicantIsLegalRepresentative: item.applicantIsLegalRepresentative !== false,
    evidence: item.evidence || [],
    requestedProfile: item.requestedProfile || {},
    requestedProfileHash: item.requestedProfileHash || '',
    requestedInvoiceTypes: item.requestedInvoiceTypes || [],
    diff: item.diff || [],
    auditTrail: item.auditTrail || [],
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    reviewedAt: item.reviewedAt || '',
    reviewedBy: item.reviewedBy || ''
  };
}

async function createSellerProfileChangeRequest(identity, input = {}) {
  const onboarding = await getOnboarding(identity);
  if (!onboarding.agreementsCurrent) {
    throw Object.assign(new Error('请先同意当前服务协议和隐私政策'), {
      statusCode: 403,
      code: 'AGREEMENTS_REQUIRED'
    });
  }
  const requestedProfile = normalizePatch(input);
  const contact = normalizeContact(input);
  const evidence = normalizeEvidence(input);
  const reason = cleanText(input.reason, 1000);
  if (!reason) {
    throw Object.assign(new Error('请填写变更原因'), { statusCode: 400, code: 'SELLER_PROFILE_CHANGE_REASON_REQUIRED' });
  }
  return updateBusinessState((store) => {
    store.sellerProfileChangeRequests = Array.isArray(store.sellerProfileChangeRequests)
      ? store.sellerProfileChangeRequests
      : [];
    const storedProfile = (store.sellerProfiles || {})[identity.tenantId] || null;
    const current = storedProfile && (!isSampleOnly() || storedProfile.verificationStatus === 'approved')
      ? storedProfile
      : null;
    const kind = current ? 'change' : 'initial';
    if (input.kind && cleanText(input.kind, 20) !== kind) {
      throw Object.assign(new Error('主体申请类型与当前档案状态不一致'), {
        statusCode: 409,
        code: 'SELLER_PROFILE_CHANGE_KIND_INVALID'
      });
    }
    const diff = buildDiff(current || {}, requestedProfile);
    if (!diff.length) {
      throw Object.assign(new Error('没有可提交的资料变更'), { statusCode: 400, code: 'SELLER_PROFILE_CHANGE_EMPTY' });
    }
    if (kind === 'initial' && store.sellerProfileChangeRequests.some((item) => (
      item.tenantId === identity.tenantId && item.kind === 'initial' && item.status === 'pending'
    ))) {
      throw Object.assign(new Error('首次主体申请正在审核，请勿重复提交'), {
        statusCode: 409,
        code: 'SELLER_PROFILE_INITIAL_PENDING'
      });
    }
    if (kind === 'initial') validateInitialApplication(input, requestedProfile, contact, evidence);
    assertEvidenceOwnership(store, identity, evidence);
    const requestedInvoiceTypes = Array.isArray(input.requestedInvoiceTypes)
      ? Array.from(new Set(input.requestedInvoiceTypes.map((value) => cleanText(value, 120)).filter(Boolean))).slice(0, 100)
      : (requestedProfile.qualifiedInvoiceTypes || (kind === 'initial' ? ['数电票（普通）'] : []));
    if (kind === 'initial' && !requestedInvoiceTypes.length) requestedInvoiceTypes.push('数电票（普通）');
    const createdAt = nowIso();
    const item = {
      id: createId(),
      kind,
      tenantId: identity.tenantId,
      accountId: identity.accountId,
      status: 'pending',
      reason,
      contact,
      applicantIsLegalRepresentative: input.applicantIsLegalRepresentative !== false,
      evidence,
      requestedProfile,
      requestedProfileHash: stableProfileHash(requestedProfile),
      requestedInvoiceTypes,
      diff,
      auditTrail: [{
        action: 'created',
        operator: identity.accountId,
        reason,
        createdAt
      }],
      createdAt,
      updatedAt: createdAt
    };
    evidence.forEach(({ attachmentId }) => {
      const attachment = store.attachments.find((entry) => entry.id === attachmentId);
      attachment.sellerProfileChangeRequestId = item.id;
    });
    store.sellerProfileChangeRequests.unshift(item);
    if (kind === 'initial') setTenantOnboardingStatusInStore(store, identity.tenantId, 'subject_pending');
    appendAuditEventInStore(store, {
      tenantId: identity.tenantId,
      accountId: identity.accountId,
      actorRole: (identity.roles || [])[0] || 'tenant_owner',
      action: kind === 'initial' ? 'seller_subject_submitted' : 'seller_profile_change_submitted',
      targetType: 'seller_profile_change_request',
      targetId: item.id,
      requestId: identity.requestId,
      metadata: { kind, requestedProfileHash: item.requestedProfileHash, evidenceTypes: evidence.map((entry) => entry.type) }
    });
    return { request: publicRequest(item) };
  });
}

async function listClientSellerProfileChangeRequests(identity) {
  const store = await readBusinessState();
  return {
    requests: (store.sellerProfileChangeRequests || [])
      .filter((item) => item.tenantId === identity.tenantId && item.accountId === identity.accountId)
      .map(publicRequest)
  };
}

async function listIssuerSellerProfileChangeRequests(identity, filter = {}) {
  if (!canReview(identity)) {
    throw Object.assign(new Error('当前账号不能审核企业身份'), { statusCode: 403, code: 'RBAC_FORBIDDEN' });
  }
  const status = cleanText(filter.status, 40);
  const store = await readBusinessState();
  return {
    requests: (store.sellerProfileChangeRequests || [])
      .filter((item) => !status || item.status === status)
      .map(publicRequest)
  };
}

async function approveSellerProfileChangeRequest(identity, id, options = {}) {
  return updateBusinessState((draft) => {
    const currentItem = (draft.sellerProfileChangeRequests || []).find((entry) => entry.id === id);
    ensureTenantAccess(identity, currentItem, true);
    if (identity.accountId === currentItem.accountId) {
      throw Object.assign(new Error('申请人不能审核自己的主体申请'), { statusCode: 403, code: 'SELLER_PROFILE_SELF_REVIEW_FORBIDDEN' });
    }
    if (currentItem.status !== 'pending') {
      throw Object.assign(new Error('该变更申请已处理'), { statusCode: 409, code: 'SELLER_PROFILE_CHANGE_CLOSED' });
    }
    assertEvidenceOwnership(draft, {
      tenantId: currentItem.tenantId,
      accountId: currentItem.accountId
    }, currentItem.evidence || []);
    if (currentItem.kind === 'initial') {
      validateInitialApplication(
        { applicantIsLegalRepresentative: currentItem.applicantIsLegalRepresentative },
        currentItem.requestedProfile || {},
        currentItem.contact || {},
        currentItem.evidence || []
      );
    }
    const existing = (draft.sellerProfiles || {})[currentItem.tenantId] || {};
    const requestedTypes = currentItem.requestedInvoiceTypes || [];
    const approvedInvoiceTypes = Array.isArray(options.qualifiedInvoiceTypes)
      ? Array.from(new Set(options.qualifiedInvoiceTypes.map((value) => cleanText(value, 120)).filter(Boolean)))
      : (requestedTypes.length ? requestedTypes : (existing.qualifiedInvoiceTypes || []));
    const unrequested = requestedTypes.length
      ? approvedInvoiceTypes.filter((value) => !requestedTypes.includes(value))
      : (Array.isArray(options.qualifiedInvoiceTypes) ? approvedInvoiceTypes : []);
    if (unrequested.length) {
      throw Object.assign(new Error('审核通过的票种不能超出申请范围'), {
        statusCode: 400,
        code: 'SELLER_PROFILE_QUALIFICATION_INVALID'
      });
    }
    const approvedAt = nowIso();
    const profile = saveSellerProfileInStore(draft, currentItem.tenantId, {
      ...existing,
      ...(currentItem.requestedProfile || {}),
      qualifiedInvoiceTypes: approvedInvoiceTypes,
      invoiceQualifications: Array.isArray(options.invoiceQualifications)
        ? options.invoiceQualifications
        : (existing.invoiceQualifications || []),
      verificationStatus: 'approved',
      approvedAt,
      approvedBy: identity.accountId,
      approvalRequestId: currentItem.id,
      operator: identity.accountId
    });
    currentItem.status = 'approved';
    currentItem.reviewedAt = approvedAt;
    currentItem.reviewedBy = identity.accountId;
    currentItem.updatedAt = currentItem.reviewedAt;
    currentItem.auditTrail = [
      ...(currentItem.auditTrail || []),
      {
        action: 'approved',
        operator: options.operator || identity.displayName || identity.accountId,
        reason: options.reason || '',
        createdAt: currentItem.reviewedAt
      }
    ];
    if (currentItem.kind === 'initial') {
      setTenantOnboardingStatusInStore(draft, currentItem.tenantId, 'sample_enabled');
    }
    appendAuditEventInStore(draft, {
      tenantId: currentItem.tenantId,
      accountId: identity.accountId,
      actorRole: (identity.roles || [])[0] || 'platform_onboarding_reviewer',
      action: currentItem.kind === 'initial' ? 'seller_subject_approved' : 'seller_profile_change_approved',
      targetType: 'seller_profile_change_request',
      targetId: currentItem.id,
      reason: options.reason,
      requestId: options.requestId,
      metadata: { applicantAccountId: currentItem.accountId, requestedProfileHash: currentItem.requestedProfileHash }
    });
    return { request: publicRequest(currentItem), profile };
  });
}

async function rejectSellerProfileChangeRequest(identity, id, options = {}) {
  const reason = cleanText(options.reason, 1000);
  if (!reason) throw Object.assign(new Error('请填写驳回原因'), { statusCode: 400, code: 'SELLER_PROFILE_CHANGE_REJECT_REASON_REQUIRED' });
  return updateBusinessState((store) => {
    const item = (store.sellerProfileChangeRequests || []).find((entry) => entry.id === id);
    ensureTenantAccess(identity, item, true);
    if (identity.accountId === item.accountId) {
      throw Object.assign(new Error('申请人不能审核自己的主体申请'), { statusCode: 403, code: 'SELLER_PROFILE_SELF_REVIEW_FORBIDDEN' });
    }
    if (item.status !== 'pending') {
      throw Object.assign(new Error('该变更申请已处理'), { statusCode: 409, code: 'SELLER_PROFILE_CHANGE_CLOSED' });
    }
    item.status = 'rejected';
    item.rejectReason = reason;
    item.reviewedAt = nowIso();
    item.reviewedBy = identity.accountId;
    item.updatedAt = item.reviewedAt;
    item.auditTrail = [
      ...(item.auditTrail || []),
      {
        action: 'rejected',
        operator: options.operator || identity.displayName || identity.accountId,
        reason,
        createdAt: item.reviewedAt
      }
    ];
    if (item.kind === 'initial') setTenantOnboardingStatusInStore(store, item.tenantId, 'subject_rejected');
    appendAuditEventInStore(store, {
      tenantId: item.tenantId,
      accountId: identity.accountId,
      actorRole: (identity.roles || [])[0] || 'platform_onboarding_reviewer',
      action: item.kind === 'initial' ? 'seller_subject_rejected' : 'seller_profile_change_rejected',
      targetType: 'seller_profile_change_request',
      targetId: item.id,
      reason,
      requestId: options.requestId,
      metadata: { applicantAccountId: item.accountId, requestedProfileHash: item.requestedProfileHash }
    });
    return { request: publicRequest(item) };
  });
}

async function getSellerProfileEvidenceAttachment(identity, requestId, attachmentId) {
  if (!canReview(identity)) {
    throw Object.assign(new Error('当前账号不能查看主体证明'), { statusCode: 403, code: 'RBAC_FORBIDDEN' });
  }
  return updateBusinessState((store) => {
    const item = (store.sellerProfileChangeRequests || []).find((entry) => entry.id === requestId);
    ensureTenantAccess(identity, item, true);
    if (!(item.evidence || []).some((entry) => entry.attachmentId === attachmentId)) {
      throw Object.assign(new Error('主体证明附件不存在'), { statusCode: 404, code: 'SELLER_PROFILE_EVIDENCE_NOT_FOUND' });
    }
    const attachment = (store.attachments || []).find((entry) => (
      entry.id === attachmentId
      && entry.tenantId === item.tenantId
      && entry.accountId === item.accountId
    ));
    if (!attachment) {
      throw Object.assign(new Error('主体证明附件不存在'), { statusCode: 404, code: 'SELLER_PROFILE_EVIDENCE_NOT_FOUND' });
    }
    appendAuditEventInStore(store, {
      tenantId: item.tenantId,
      accountId: identity.accountId,
      actorRole: (identity.roles || [])[0] || 'platform_onboarding_reviewer',
      action: 'seller_subject_evidence_downloaded',
      targetType: 'attachment',
      targetId: attachment.id,
      requestId: identity.requestId,
      metadata: { sellerProfileChangeRequestId: item.id }
    });
    return { ...attachment };
  });
}

module.exports = {
  approveSellerProfileChangeRequest,
  createSellerProfileChangeRequest,
  getSellerProfileEvidenceAttachment,
  listClientSellerProfileChangeRequests,
  listIssuerSellerProfileChangeRequests,
  rejectSellerProfileChangeRequest
};
