'use strict';

const crypto = require('node:crypto');
const { readStore, updateStore } = require('./store');
const {
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium
} = require('../../utils/business-scenario-config');
const { normalizeTaxMethod, normalizeTaxpayerType } = require('../../utils/tax-policy');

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

function stableProfileHash(profile = {}) {
  const value = Object.keys(profile)
    .filter((key) => key !== 'taxPortalLogin' && profile[key] !== undefined)
    .sort()
    .reduce((result, key) => ({ ...result, [key]: profile[key] }), {});
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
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

function draftProfileReadiness(profile = {}) {
  const readiness = profileReadiness(profile);
  return { ready: readiness.sellerProfileReady, blockingFields: readiness.blockingFields };
}

function publicProfile(profile) {
  if (!profile) return null;
  const { taxPortalLogin, ...visible } = profile;
  return { ...visible, ...profileReadiness(visible) };
}

function resolveSellerContextInStore(store, tenantId) {
  const stored = (store.sellerProfiles || {})[tenantId];
  if (stored?.verificationStatus === 'approved') {
    const seller = publicProfile(stored);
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
    item.tenantId === tenantId && item.status === 'pending' && item.kind === 'initial'
  ));
  if (pending.length !== 1) {
    return {
      seller: null,
      prefillProfile: stored ? publicProfile(stored) : null,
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
  const seller = publicProfile(application.requestedProfile || {});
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

function value(input, current, key, fallback = '') {
  return input[key] !== undefined ? input[key] : (current[key] !== undefined ? current[key] : fallback);
}

function stringList(input) {
  return Array.isArray(input)
    ? Array.from(new Set(input.map((item) => String(item || '').trim()).filter(Boolean))).slice(0, 100)
    : [];
}

function normalizeProfile(input = {}, current = {}) {
  const taxpayerType = normalizeTaxpayerType(value(input, current, 'taxpayerType', 'general'));
  return {
    companyName: String(value(input, current, 'companyName')).trim(),
    taxNumber: String(value(input, current, 'taxNumber')).trim().toUpperCase(),
    address: String(value(input, current, 'address')).trim(),
    phone: String(value(input, current, 'phone')).trim(),
    bankName: String(value(input, current, 'bankName')).trim(),
    bankAccount: String(value(input, current, 'bankAccount')).trim(),
    payee: String(value(input, current, 'payee')).trim(),
    reviewer: String(value(input, current, 'reviewer')).trim(),
    drawer: String(value(input, current, 'drawer')).trim(),
    taxResponsibleName: String(value(input, current, 'taxResponsibleName')).trim(),
    taxResponsiblePhone: String(value(input, current, 'taxResponsiblePhone')).trim(),
    taxpayerType,
    industry: String(value(input, current, 'industry')).trim(),
    taxRegion: String(value(input, current, 'taxRegion')).trim(),
    taxMethod: normalizeTaxMethod(value(input, current, 'taxMethod'), taxpayerType),
    defaultInvoiceMedium: normalizeInvoiceMedium(value(input, current, 'defaultInvoiceMedium', 'digital')),
    defaultInvoiceKind: normalizeInvoiceKind(value(input, current, 'defaultInvoiceKind', 'normal')),
    defaultBusinessScenario: normalizeBusinessScenario(value(input, current, 'defaultBusinessScenario', 'normal')),
    qualifiedInvoiceTypes: stringList(value(input, current, 'qualifiedInvoiceTypes', [])),
    invoiceQualifications: stringList(value(input, current, 'invoiceQualifications', []))
  };
}

async function getSellerProfile(tenantId) {
  const store = await readStore();
  return publicProfile((store.sellerProfiles || {})[tenantId]);
}

async function getSellerProfileContext(tenantId) {
  const store = await readStore();
  const context = resolveSellerContextInStore(store, tenantId);
  return {
    profile: context.verification.status === 'approved' ? publicProfile(context.seller) : null,
    draftProfile: context.verification.status === 'pending' ? {
      ...publicProfile(context.seller),
      sellerProfileReady: false,
      sellerProfileUpdatedAt: context.application.updatedAt || '',
      blockingFields: [],
      isPendingSellerProfile: true
    } : null,
    prefillProfile: context.prefillProfile ? {
      ...publicProfile(context.prefillProfile),
      sellerProfileReady: false,
      blockingFields: [],
      isHistoricalUnverified: true
    } : null,
    sellerVerification: context.verification,
    blockingFields: context.blockingFields || []
  };
}

function saveSellerProfileInStore(store, tenantId, input = {}) {
  if (input.taxPortalLogin && Object.values(input.taxPortalLogin).some((entry) => String(entry || '').trim())) {
    throw Object.assign(new Error('样票版不接收税局凭证'), { statusCode: 403, code: 'PRODUCT_SAMPLE_ONLY' });
  }
  store.sellerProfiles = store.sellerProfiles || {};
  const existing = store.sellerProfiles[tenantId] || {};
  const profile = normalizeProfile(input, existing);
  const readiness = profileReadiness(profile);
  if (!readiness.sellerProfileReady) {
    throw Object.assign(new Error(`销售方企业身份未完整：${readiness.blockingFields.map((item) => item.label).join('、')}`), {
      statusCode: 400,
      code: 'SELLER_PROFILE_INCOMPLETE',
      blockingFields: readiness.blockingFields
    });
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
  return publicProfile(saved);
}

async function saveSellerProfile(tenantId, input) {
  return updateStore((store) => saveSellerProfileInStore(store, tenantId, input));
}

module.exports = {
  draftProfileReadiness,
  getSellerProfile,
  getSellerProfileContext,
  profileReadiness,
  publicProfile,
  resolveSellerContextInStore,
  saveSellerProfile,
  saveSellerProfileInStore,
  stableProfileHash
};
