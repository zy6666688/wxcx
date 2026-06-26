const { readStore, updateStore } = require('./store');
const {
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium
} = require('../../utils/business-scenario-config');
const { normalizeTaxMethod, normalizeTaxpayerType } = require('../../utils/tax-policy');

function normalizeProfile(profile = {}) {
  const taxpayerType = normalizeTaxpayerType(profile.taxpayerType);
  return {
    companyName: String(profile.companyName || '').trim(),
    taxNumber: String(profile.taxNumber || '').trim().toUpperCase(),
    address: String(profile.address || '').trim(),
    phone: String(profile.phone || '').trim(),
    bankName: String(profile.bankName || '').trim(),
    bankAccount: String(profile.bankAccount || '').trim(),
    payee: String(profile.payee || '').trim(),
    reviewer: String(profile.reviewer || '').trim(),
    drawer: String(profile.drawer || '').trim(),
    taxpayerType,
    industry: String(profile.industry || '').trim(),
    taxRegion: String(profile.taxRegion || '').trim(),
    taxMethod: normalizeTaxMethod(profile.taxMethod, taxpayerType),
    defaultInvoiceMedium: normalizeInvoiceMedium(profile.defaultInvoiceMedium || 'digital'),
    defaultInvoiceKind: normalizeInvoiceKind(profile.defaultInvoiceKind || 'normal'),
    defaultBusinessScenario: normalizeBusinessScenario(profile.defaultBusinessScenario || 'normal')
  };
}

async function getSellerProfile(tenantId) {
  const store = await readStore();
  return store.sellerProfiles[tenantId] || null;
}

async function saveSellerProfile(tenantId, input) {
  const profile = normalizeProfile(input);
  if (!profile.companyName || !profile.taxNumber) {
    const error = new Error('销售方企业全称和统一社会信用代码不能为空');
    error.statusCode = 400;
    throw error;
  }
  return updateStore((store) => {
    const saved = {
      ...profile,
      tenantId,
      updatedAt: new Date().toISOString()
    };
    store.sellerProfiles[tenantId] = saved;
    return saved;
  });
}

module.exports = { getSellerProfile, saveSellerProfile };
