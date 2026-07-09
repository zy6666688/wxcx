const crypto = require('node:crypto');
const { isSampleOnlyBuild } = require('./runtime-artifact-contract');
const sampleOnlyBuild = isSampleOnlyBuild();
const { readStore, updateStore } = require('./store');
const config = require('./config');
const {
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium
} = require('../../utils/business-scenario-config');
const { normalizeTaxMethod, normalizeTaxpayerType } = require('../../utils/tax-policy');
const { normalizeTaxPortalLogin } = require('./invoice-request-normalizer');
const taxPortalSecrets = sampleOnlyBuild
  ? {
      encryptPassword() {
        throw Object.assign(new Error('样票版不接收税局凭证'), {
          statusCode: 403,
          code: 'PRODUCT_SAMPLE_ONLY'
        });
      },
      publicTaxPortalLogin: () => ({})
    }
  : require('./tax-portal-secret-service');
const { encryptPassword, publicTaxPortalLogin } = taxPortalSecrets;
const credentialVersionOf = sampleOnlyBuild
  ? () => ''
  : require('./automation-policy-service').credentialVersionOf;
const { assertRealIssuanceAllowed, isSampleOnly } = require('./product-mode');

function invalidateAutomationPolicyForCredentialChange(store, tenantId, before, after, operator) {
  if (sampleOnlyBuild) return;
  if (credentialVersionOf(before || {}) === credentialVersionOf(after || {})) return;
  const settings = (store.tenantSettings || {})[tenantId];
  const policy = settings && settings.automationPolicy;
  if (!policy || !policy.enabled) return;
  const at = new Date().toISOString();
  settings.automationPolicy = {
    ...policy,
    enabled: false,
    status: 'credential_changed',
    revokedAt: at,
    revokedBy: operator || 'seller-profile-change',
    updatedAt: at,
    updatedBy: operator || 'seller-profile-change'
  };
  store.automationPolicyEvents = Array.isArray(store.automationPolicyEvents) ? store.automationPolicyEvents : [];
  store.automationPolicyEvents.unshift({
    id: `automation_policy_event_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`,
    tenantId,
    authorizationId: policy.authorizationId || '',
    action: 'credential_change_invalidated',
    actor: operator || 'seller-profile-change',
    detail: '销售方主体或税局凭证版本变化，长期自动授权已失效',
    createdAt: at
  });
  store.automationPolicyEvents = store.automationPolicyEvents.slice(0, 10000);
}

const REQUIRED_FIELDS = [
  ['companyName', '销售方企业全称'],
  ['taxNumber', '统一社会信用代码'],
  ['taxpayerType', '纳税人类型'],
  ['taxMethod', '计税方式'],
  ['industry', '行业'],
  ['taxRegion', '税区'],
  ['defaultInvoiceMedium', '默认发票介质'],
  ['defaultInvoiceKind', '默认发票种类'],
  ['defaultBusinessScenario', '默认业务场景'],
  ['address', '注册地址'],
  ['phone', '注册电话'],
  ['bankName', '开户行'],
  ['bankAccount', '银行账号'],
  ['drawer', '开票人'],
  ['reviewer', '复核人'],
  ['payee', '收款人']
];

const DRAFT_REQUIRED_FIELDS = REQUIRED_FIELDS;

function stableProfileHash(profile = {}) {
  const value = Object.keys(profile)
    .filter((key) => key !== 'taxPortalLogin' && profile[key] !== undefined)
    .sort()
    .reduce((result, key) => {
      result[key] = profile[key];
      return result;
    }, {});
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function draftProfileReadiness(profile = {}) {
  const blockingFields = DRAFT_REQUIRED_FIELDS
    .filter(([key]) => !String(profile[key] || '').trim())
    .map(([key, label]) => ({ key, label }));
  return { ready: blockingFields.length === 0, blockingFields };
}

function profileForProductMode(profile) {
  if (!profile || !isSampleOnly()) return profile;
  const { taxPortalLogin, ...sampleProfile } = profile;
  return sampleProfile;
}

function resolveSellerContextInStore(store, tenantId) {
  const stored = (store.sellerProfiles || {})[tenantId];
  const approved = stored && (!isSampleOnly() || stored.verificationStatus === 'approved')
    ? stored
    : null;
  if (approved) {
    const seller = profileForProductMode(approved);
    return {
      seller,
      verification: {
        status: 'approved',
        source: 'approved_profile',
        sourceId: `seller_profile:${tenantId}`,
        sourceHash: stableProfileHash(seller)
      }
    };
  }
  const pending = (store.sellerProfileChangeRequests || []).filter((item) => (
    item.tenantId === tenantId
    && item.status === 'pending'
    && item.kind === 'initial'
  ));
  if (pending.length !== 1) {
    return {
      seller: null,
      prefillProfile: stored && stored.verificationStatus !== 'approved'
        ? profileForProductMode(stored)
        : null,
      verification: {
        status: 'missing',
        source: 'none',
        sourceId: '',
        sourceHash: '',
        reason: pending.length > 1
          ? 'multiple_initial_applications'
          : (stored ? 'approved_evidence_missing' : 'initial_application_missing')
      }
    };
  }
  const application = pending[0];
  const seller = profileForProductMode(application.requestedProfile || {});
  const readiness = draftProfileReadiness(seller);
  return {
    seller: readiness.ready ? seller : null,
    application,
    blockingFields: readiness.blockingFields,
    verification: {
      status: readiness.ready ? 'pending' : 'missing',
      source: readiness.ready ? 'initial_application' : 'none',
      sourceId: readiness.ready ? application.id : '',
      sourceHash: readiness.ready ? stableProfileHash(seller) : '',
      reason: readiness.ready ? '' : 'initial_application_incomplete'
    }
  };
}

function profileValue(profile, existing, key, fallback = '') {
  return profile[key] !== undefined ? profile[key] : (existing[key] !== undefined ? existing[key] : fallback);
}

function normalizeProfile(profile = {}, existing = {}) {
  const taxpayerType = normalizeTaxpayerType(profileValue(profile, existing, 'taxpayerType', 'general'));
  let taxPortalLogin = {};
  if (!isSampleOnly()) {
    taxPortalLogin = normalizeTaxPortalLogin(profile.taxPortalLogin || existing.taxPortalLogin || {});
    const existingLogin = existing.taxPortalLogin || {};
    const password = profile.taxPortalLogin && profile.taxPortalLogin.password;
    taxPortalLogin.passwordCipher = String(password || '').trim()
      ? encryptPassword(password)
      : String(existingLogin.passwordCipher || '').trim();
  }
  return {
    companyName: String(profileValue(profile, existing, 'companyName')).trim(),
    taxNumber: String(profileValue(profile, existing, 'taxNumber')).trim().toUpperCase(),
    address: String(profileValue(profile, existing, 'address')).trim(),
    phone: String(profileValue(profile, existing, 'phone')).trim(),
    bankName: String(profileValue(profile, existing, 'bankName')).trim(),
    bankAccount: String(profileValue(profile, existing, 'bankAccount')).trim(),
    payee: String(profileValue(profile, existing, 'payee')).trim(),
    reviewer: String(profileValue(profile, existing, 'reviewer')).trim(),
    drawer: String(profileValue(profile, existing, 'drawer')).trim(),
    taxResponsibleName: String(profileValue(profile, existing, 'taxResponsibleName')).trim(),
    taxResponsiblePhone: String(profileValue(profile, existing, 'taxResponsiblePhone')).trim(),
    taxpayerType,
    industry: String(profileValue(profile, existing, 'industry')).trim(),
    taxRegion: String(profileValue(profile, existing, 'taxRegion')).trim(),
    taxMethod: normalizeTaxMethod(profileValue(profile, existing, 'taxMethod'), taxpayerType),
    defaultInvoiceMedium: normalizeInvoiceMedium(profileValue(profile, existing, 'defaultInvoiceMedium', 'digital')),
    defaultInvoiceKind: normalizeInvoiceKind(profileValue(profile, existing, 'defaultInvoiceKind', 'normal')),
    defaultBusinessScenario: normalizeBusinessScenario(profileValue(profile, existing, 'defaultBusinessScenario', 'normal')),
    qualifiedInvoiceTypes: normalizeStringList(profileValue(profile, existing, 'qualifiedInvoiceTypes', [])),
    invoiceQualifications: normalizeStringList(profileValue(profile, existing, 'invoiceQualifications', [])),
    taxPortalLogin
  };
}

function normalizeStringList(value) {
  return Array.isArray(value)
    ? Array.from(new Set(value.map((item) => String(item || '').trim()).filter(Boolean))).slice(0, 100)
    : [];
}

function profileReadiness(profile = {}) {
  const blockingFields = REQUIRED_FIELDS
    .filter(([key]) => !String(profile[key] || '').trim())
    .map(([key, label]) => ({ key, label }));
  return {
    sellerProfileReady: blockingFields.length === 0,
    sellerProfileUpdatedAt: profile.updatedAt || '',
    blockingFields
  };
}

function publicProfile(profile) {
  if (!profile) return null;
  const visible = profileForProductMode(profile);
  return isSampleOnly()
    ? { ...visible, ...profileReadiness(visible) }
    : {
      ...visible,
      ...profileReadiness(visible),
      taxPortalLogin: publicTaxPortalLogin(visible.taxPortalLogin || {})
    };
}

async function getSellerProfile(tenantId) {
  const store = await readStore();
  return publicProfile((store.sellerProfiles || {})[tenantId]);
}

async function getSellerProfileContext(tenantId) {
  const store = await readStore();
  const context = resolveSellerContextInStore(store, tenantId);
  const approved = context.verification.status === 'approved' ? publicProfile(context.seller) : null;
  const draftProfile = context.verification.status === 'pending'
    ? {
      ...publicProfile(context.seller),
      sellerProfileReady: false,
      sellerProfileUpdatedAt: context.application.updatedAt || '',
      blockingFields: [],
      isPendingSellerProfile: true
    }
    : null;
  const prefillProfile = context.prefillProfile
    ? {
      ...publicProfile(context.prefillProfile),
      sellerProfileReady: false,
      blockingFields: [],
      isHistoricalUnverified: true
    }
    : null;
  return {
    profile: approved,
    draftProfile,
    prefillProfile,
    sellerVerification: context.verification,
    blockingFields: context.blockingFields || []
  };
}

function saveSellerProfileInStore(store, tenantId, input = {}) {
  if (isSampleOnly() && input.taxPortalLogin && Object.values(input.taxPortalLogin).some((value) => String(value || '').trim())) {
    assertRealIssuanceAllowed();
  }
  store.sellerProfiles = store.sellerProfiles || {};
  const existing = store.sellerProfiles[tenantId] || {};
  const profile = normalizeProfile(input, existing);
  const readiness = profileReadiness(profile);
  if (!readiness.sellerProfileReady) {
    const error = new Error(`销售方企业身份证未完整：${readiness.blockingFields.map((item) => item.label).join('、')}`);
    error.statusCode = 400;
    error.code = 'SELLER_PROFILE_INCOMPLETE';
    error.blockingFields = readiness.blockingFields;
    throw error;
  }
  const now = new Date().toISOString();
  const saved = {
    ...profile,
    tenantId,
    verificationStatus: input.verificationStatus || 'approved',
    approvedAt: input.approvedAt || existing.approvedAt || now,
    approvedBy: input.approvedBy || existing.approvedBy || input.operator || 'seller-profile-admin',
    approvalRequestId: input.approvalRequestId || existing.approvalRequestId || '',
    updatedAt: now
  };
  store.sellerProfiles[tenantId] = saved;
  invalidateAutomationPolicyForCredentialChange(store, tenantId, existing, saved, input.operator || 'seller-profile-admin');
  return publicProfile(saved);
}

async function saveSellerProfile(tenantId, input) {
  return updateStore((store) => saveSellerProfileInStore(store, tenantId, input));
}

async function getTaxPortalBinding(tenantId) {
  return updateStore((store) => ({
    tenantId,
    taxPortalLogin: publicTaxPortalLogin((store.sellerProfiles[tenantId] || {}).taxPortalLogin || {})
  }));
}

async function saveTaxPortalBinding(tenantId, input = {}, operator = '') {
  assertRealIssuanceAllowed();
  return updateStore((store) => {
    const profile = store.sellerProfiles[tenantId];
    if (!profile) throw Object.assign(new Error('请先维护销售方企业资料'), { statusCode: 409, code: 'SELLER_PROFILE_REQUIRED' });
    const current = profile.taxPortalLogin || {};
    const normalized = normalizeTaxPortalLogin(input);
    if (!normalized.account || !normalized.portalUrl) {
      throw Object.assign(new Error('税局账号和入口 URL 必填'), { statusCode: 400, code: 'TAX_PORTAL_BINDING_INCOMPLETE' });
    }
    if (!/^https:\/\//i.test(normalized.portalUrl) && config.nodeEnv === 'production') {
      throw Object.assign(new Error('生产税局入口必须使用 HTTPS'), { statusCode: 400, code: 'TAX_PORTAL_URL_INSECURE' });
    }
    normalized.passwordCipher = String(input.password || '').trim()
      ? encryptPassword(input.password)
      : String(current.passwordCipher || '').trim();
    profile.taxPortalLogin = normalized;
    profile.updatedAt = new Date().toISOString();
    invalidateAutomationPolicyForCredentialChange(
      store,
      tenantId,
      { ...profile, taxPortalLogin: current, updatedAt: profile.updatedAt },
      profile,
      operator
    );
    store.systemLogs = store.systemLogs || [];
    store.systemLogs.unshift({
      id: `tax_binding_${Date.now().toString(36)}`,
      tenantId,
      type: 'tax_portal_binding_updated',
      operator,
      detail: { account: normalized.account, portalUrl: normalized.portalUrl, loginMode: normalized.loginMode, hasPassword: Boolean(normalized.passwordCipher) },
      createdAt: profile.updatedAt
    });
    return { tenantId, taxPortalLogin: publicTaxPortalLogin(normalized) };
  });
}

module.exports = {
  draftProfileReadiness,
  getSellerProfile,
  getSellerProfileContext,
  getTaxPortalBinding,
  profileReadiness,
  publicProfile,
  resolveSellerContextInStore,
  saveSellerProfile,
  saveSellerProfileInStore,
  saveTaxPortalBinding,
  stableProfileHash
};
