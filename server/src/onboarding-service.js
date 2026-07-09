const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const config = require('./config');
const { appendAuditEventInStore } = require('./audit-event-service');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');

const ONBOARDING_STATUSES = new Set([
  'agreements_required',
  'profile_required',
  'subject_pending',
  'subject_rejected',
  'sample_enabled',
  'suspended'
]);
const REQUIRED_DOCUMENT_TYPES = ['service_agreement', 'privacy_policy'];
const WRITE_CAPABILITY_STATUSES = Object.freeze({
  account_metadata: new Set(['profile_required', 'subject_pending', 'subject_rejected', 'sample_enabled']),
  subject_material: new Set(['profile_required', 'subject_pending', 'subject_rejected', 'sample_enabled']),
  seller_application: new Set(['profile_required', 'subject_pending', 'subject_rejected', 'sample_enabled']),
  manual_sample: new Set(['subject_pending', 'sample_enabled']),
  approved_sample: new Set(['sample_enabled'])
});

function clean(value, maxLength = 500) {
  return String(value || '').trim().slice(0, maxLength);
}

function legalError(message, code = 'LEGAL_DOCUMENTS_NOT_CONFIGURED') {
  return Object.assign(new Error(message), { statusCode: 503, code });
}

async function loadLegalDocuments() {
  const file = clean(process.env.LEGAL_DOCUMENTS_FILE, 1000);
  if (!file) throw legalError('服务协议和隐私政策尚未配置');
  let parsed;
  try {
    parsed = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) throw legalError('法律文件清单格式不正确', 'LEGAL_DOCUMENTS_INVALID');
    throw legalError('法律文件清单不可读取');
  }
  const documents = Array.isArray(parsed.documents) ? parsed.documents.map((item) => ({
    documentType: clean(item.documentType || item.type, 80),
    version: clean(item.version, 120),
    url: clean(item.url, 1000),
    sha256: clean(item.sha256, 64).toLowerCase()
  })) : [];
  const byType = new Map(documents.map((item) => [item.documentType, item]));
  if (!clean(parsed.manifestVersion || parsed.version, 120)) {
    throw legalError('法律文件清单缺少版本', 'LEGAL_DOCUMENTS_INVALID');
  }
  for (const type of REQUIRED_DOCUMENT_TYPES) {
    const item = byType.get(type);
    let url;
    try {
      url = item && new URL(item.url);
    } catch (_) {
      url = null;
    }
    if (documents.filter((entry) => entry.documentType === type).length !== 1
      || !item || !item.version || !/^[a-f0-9]{64}$/.test(item.sha256) || !url || url.protocol !== 'https:') {
      throw legalError(`法律文件清单缺少有效的 ${type}`, 'LEGAL_DOCUMENTS_INVALID');
    }
  }
  return {
    manifestVersion: clean(parsed.manifestVersion || parsed.version, 120),
    documents: REQUIRED_DOCUMENT_TYPES.map((type) => byType.get(type))
  };
}

function setTenantOnboardingStatusInStore(store, tenantId, status) {
  if (!ONBOARDING_STATUSES.has(status)) {
    throw Object.assign(new Error('开户状态不支持'), { statusCode: 500, code: 'ONBOARDING_STATUS_INVALID' });
  }
  const tenant = (store.tenants || {})[tenantId];
  if (!tenant) throw Object.assign(new Error('租户不存在'), { statusCode: 404, code: 'TENANT_NOT_FOUND' });
  tenant.onboardingStatus = status;
  tenant.updatedAt = new Date().toISOString();
  return tenant;
}

function currentConsentEvidence(store, identity, documents) {
  const consents = Array.isArray(store.userConsents) ? store.userConsents : [];
  return documents.map((document) => {
    const consent = consents.find((item) => (
      item.tenantId === identity.tenantId
      && item.accountId === identity.accountId
      && item.documentType === document.documentType
      && item.version === document.version
      && item.sha256 === document.sha256
    ));
    return { ...document, accepted: Boolean(consent), acceptedAt: consent ? consent.acceptedAt : '' };
  });
}

function tenantHasCurrentAgreementEvidence(store, tenantId, documents) {
  const ownerRoleId = `${tenantId}:tenant_owner`;
  const ownerMemberIds = new Set((store.memberRoles || [])
    .filter((item) => item.tenantId === tenantId && item.roleId === ownerRoleId)
    .map((item) => item.memberId));
  const ownerAccounts = new Set((store.tenantMembers || [])
    .filter((item) => item.tenantId === tenantId && item.status === 'active' && ownerMemberIds.has(item.id))
    .map((item) => item.accountId));
  const consents = Array.isArray(store.userConsents) ? store.userConsents : [];
  return [...ownerAccounts].some((accountId) => documents.every((document) => consents.some((item) => (
    item.tenantId === tenantId
    && item.accountId === accountId
    && item.documentType === document.documentType
    && item.version === document.version
    && item.sha256 === document.sha256
  ))));
}

function allowedActions(status, agreementsCurrent) {
  const actions = {
    viewAgreements: true,
    acceptAgreements: !agreementsCurrent,
    viewSamples: ['subject_pending', 'subject_rejected', 'sample_enabled', 'suspended'].includes(status),
    submitSellerApplication: false,
    createManualSample: false,
    createScanSample: false,
    createBatchSample: false,
    editSample: false
  };
  if (!agreementsCurrent) return actions;
  if (status === 'profile_required' || status === 'subject_rejected') actions.submitSellerApplication = true;
  if (status === 'subject_pending') {
    actions.createManualSample = true;
    actions.editSample = true;
  }
  if (status === 'sample_enabled') {
    actions.createManualSample = true;
    actions.createScanSample = true;
    actions.createBatchSample = true;
    actions.editSample = true;
  }
  return actions;
}

function assertTenantSampleEditAccessInStore(store, tenantId, documents) {
  const id = clean(tenantId, 120);
  const tenant = (store.tenants || {})[id];
  const storedStatus = tenant && ONBOARDING_STATUSES.has(tenant.onboardingStatus)
    ? tenant.onboardingStatus
    : 'agreements_required';
  const agreementsCurrent = Boolean(tenant && tenantHasCurrentAgreementEvidence(store, id, documents));
  const tenantSuspended = tenant?.status === 'suspended' || storedStatus === 'suspended';
  const effectiveStatus = tenantSuspended
    ? 'suspended'
    : agreementsCurrent ? storedStatus : 'agreements_required';
  if (!tenant || tenantSuspended || !allowedActions(storedStatus, agreementsCurrent).editSample) {
    throw Object.assign(new Error('当前开户状态不允许编辑样票'), {
      statusCode: 403,
      code: 'ONBOARDING_ACTION_FORBIDDEN',
      onboardingStatus: effectiveStatus
    });
  }
  return { tenantId: id, onboardingStatus: effectiveStatus, agreementsCurrent };
}

function latestInitialApplication(store, tenantId) {
  return (store.sellerProfileChangeRequests || [])
    .filter((item) => item.tenantId === tenantId && item.kind === 'initial')
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0] || null;
}

async function getOnboarding(identity) {
  const [manifest, store] = await Promise.all([loadLegalDocuments(), readBusinessState()]);
  const tenant = (store.tenants || {})[identity.tenantId];
  if (!tenant) throw Object.assign(new Error('租户不存在'), { statusCode: 404, code: 'TENANT_NOT_FOUND' });
  const storedStatus = ONBOARDING_STATUSES.has(tenant.onboardingStatus)
    ? tenant.onboardingStatus
    : 'agreements_required';
  const documents = currentConsentEvidence(store, identity, manifest.documents);
  const agreementsCurrent = documents.every((item) => item.accepted);
  const status = agreementsCurrent ? storedStatus : 'agreements_required';
  const application = latestInitialApplication(store, identity.tenantId);
  return {
    status,
    resumeStatus: status === storedStatus ? '' : storedStatus,
    agreementsCurrent,
    manifestVersion: manifest.manifestVersion,
    documents,
    application: application ? {
      id: application.id,
      kind: application.kind,
      status: application.status,
      rejectReason: application.rejectReason || '',
      createdAt: application.createdAt,
      updatedAt: application.updatedAt
    } : null,
    providerCapabilities: {
      companyLookup: {
        enabled: config.companyProvider !== 'disabled',
        mode: config.companyProvider,
        reasonCode: config.companyProvider === 'disabled' ? 'PROVIDER_DISABLED' : ''
      },
      licenseOcr: {
        enabled: config.ocrProvider !== 'disabled',
        mode: config.ocrProvider,
        reasonCode: config.ocrProvider === 'disabled' ? 'PROVIDER_DISABLED' : ''
      },
      invoiceOcr: {
        enabled: config.ocrProvider !== 'disabled',
        mode: config.ocrProvider,
        reasonCode: config.ocrProvider === 'disabled' ? 'PROVIDER_DISABLED' : ''
      }
    },
    allowedActions: allowedActions(storedStatus, agreementsCurrent)
  };
}

function assertAgreementSubmission(input, documents) {
  const submitted = Array.isArray(input.documents) ? input.documents : [];
  const exact = documents.every((current) => submitted.some((item) => (
    clean(item.documentType || item.type, 80) === current.documentType
    && clean(item.version, 120) === current.version
    && clean(item.sha256, 64).toLowerCase() === current.sha256
  )));
  if (!exact || submitted.length !== documents.length) {
    throw Object.assign(new Error('协议版本已更新，请重新查看并同意'), {
      statusCode: 409,
      code: 'AGREEMENT_VERSION_STALE'
    });
  }
}

async function acceptAgreements(identity, input = {}) {
  const manifest = await loadLegalDocuments();
  assertAgreementSubmission(input, manifest.documents);
  return updateBusinessState((store) => {
    const tenant = (store.tenants || {})[identity.tenantId];
    if (!tenant) throw Object.assign(new Error('租户不存在'), { statusCode: 404, code: 'TENANT_NOT_FOUND' });
    store.userConsents = Array.isArray(store.userConsents) ? store.userConsents : [];
    const acceptedAt = new Date().toISOString();
    const accepted = [];
    let createdCount = 0;
    manifest.documents.forEach((document) => {
      let consent = store.userConsents.find((item) => (
        item.tenantId === identity.tenantId
        && item.accountId === identity.accountId
        && item.documentType === document.documentType
        && item.version === document.version
        && item.sha256 === document.sha256
      ));
      if (!consent) {
        consent = {
          id: `consent_${crypto.randomUUID()}`,
          tenantId: identity.tenantId,
          accountId: identity.accountId,
          documentType: document.documentType,
          version: document.version,
          sha256: document.sha256,
          url: document.url,
          acceptedAt,
          requestId: clean(input.requestId, 160),
          source: 'miniprogram'
        };
        store.userConsents.push(consent);
        createdCount += 1;
      }
      accepted.push(consent);
    });
    if (tenant.onboardingStatus === 'agreements_required' || !tenant.onboardingStatus) {
      setTenantOnboardingStatusInStore(store, identity.tenantId, 'profile_required');
    }
    if (createdCount) {
      appendAuditEventInStore(store, {
        tenantId: identity.tenantId,
        accountId: identity.accountId,
        actorRole: 'tenant_owner',
        action: 'agreements_accepted',
        targetType: 'tenant',
        targetId: identity.tenantId,
        requestId: input.requestId,
        metadata: { documents: accepted.map((item) => ({ type: item.documentType, version: item.version, sha256: item.sha256 })) }
      });
    }
    return { accepted, status: tenant.onboardingStatus };
  });
}

async function assertOnboardingSampleAccess(identity, options = {}) {
  const onboarding = await getOnboarding(identity);
  const entryMode = clean(options.entryMode || 'manual', 40);
  const allowed = options.operation === 'edit'
    ? onboarding.allowedActions.editSample
    : entryMode === 'manual'
      ? onboarding.allowedActions.createManualSample
      : entryMode === 'batch'
        ? onboarding.allowedActions.createBatchSample
        : onboarding.allowedActions.createScanSample;
  if (!allowed) {
    throw Object.assign(new Error('当前开户状态不允许此样票操作'), {
      statusCode: 403,
      code: 'ONBOARDING_ACTION_FORBIDDEN',
      onboardingStatus: onboarding.status
    });
  }
  return onboarding;
}

async function assertOnboardingWriteAccess(identity, capability) {
  const onboarding = await getOnboarding(identity);
  const allowedStatuses = WRITE_CAPABILITY_STATUSES[clean(capability, 80)];
  if (!onboarding.agreementsCurrent || !allowedStatuses || !allowedStatuses.has(onboarding.status)) {
    throw Object.assign(new Error('当前开户状态不允许此写入操作'), {
      statusCode: 403,
      code: 'ONBOARDING_ACTION_FORBIDDEN',
      onboardingStatus: onboarding.status
    });
  }
  return onboarding;
}

async function assertSellerTenantScanAccess(tenantId) {
  const id = clean(tenantId, 120);
  const [manifest, store] = await Promise.all([loadLegalDocuments(), readBusinessState()]);
  const tenant = (store.tenants || {})[id];
  const seller = (store.sellerProfiles || {})[id];
  const agreementsCurrent = tenantHasCurrentAgreementEvidence(store, id, manifest.documents);
  if (!tenant
    || tenant.status === 'suspended'
    || tenant.onboardingStatus !== 'sample_enabled'
    || !agreementsCurrent
    || !seller
    || seller.verificationStatus !== 'approved') {
    throw Object.assign(new Error('销售方当前未开放扫码样票'), {
      statusCode: 403,
      code: 'ONBOARDING_ACTION_FORBIDDEN',
      onboardingStatus: tenant?.onboardingStatus || 'agreements_required',
      reasonCode: !agreementsCurrent
        ? 'SELLER_AGREEMENTS_REQUIRED'
        : seller?.verificationStatus !== 'approved'
          ? 'SELLER_PROFILE_UNVERIFIED'
          : 'SELLER_SAMPLE_NOT_ENABLED'
    });
  }
  return {
    tenantId: id,
    onboardingStatus: tenant.onboardingStatus,
    agreementsCurrent,
    sellerVerification: { status: 'approved', source: 'approved_profile', sourceId: seller.approvalRequestId || '' }
  };
}

module.exports = {
  ONBOARDING_STATUSES,
  acceptAgreements,
  assertOnboardingSampleAccess,
  assertTenantSampleEditAccessInStore,
  assertOnboardingWriteAccess,
  assertSellerTenantScanAccess,
  getOnboarding,
  loadLegalDocuments,
  setTenantOnboardingStatusInStore
};
