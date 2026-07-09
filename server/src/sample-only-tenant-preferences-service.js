'use strict';

const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { profileReadiness } = require('./seller-profile-runtime');
const {
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium
} = require('../../utils/business-scenario-config');
const { resolveTaxPolicy } = require('../../utils/tax-policy');

function clean(value, max = 120) {
  return String(value || '').trim().slice(0, max);
}

function tenantIdFor(identity, input = '') {
  return identity.allTenants ? clean(input || identity.tenantId, 80) : identity.tenantId;
}

function preferences(input = {}, current = {}, tenantId = '') {
  return {
    tenantId,
    avatarAttachmentId: clean(input.avatarAttachmentId ?? current.avatarAttachmentId, 120),
    avatarUrl: clean(input.avatarUrl ?? current.avatarUrl, 300),
    autoAuditEnabled: false,
    sendQuotaEnabled: false,
    wechatGroupName: clean(input.wechatGroupName ?? current.wechatGroupName, 120),
    defaultInvoiceMedium: normalizeInvoiceMedium(input.defaultInvoiceMedium ?? current.defaultInvoiceMedium ?? 'digital'),
    defaultInvoiceKind: normalizeInvoiceKind(input.defaultInvoiceKind ?? current.defaultInvoiceKind ?? 'normal'),
    defaultBusinessScenario: normalizeBusinessScenario(input.defaultBusinessScenario ?? current.defaultBusinessScenario ?? 'normal'),
    preferenceFileAttachmentId: clean(input.preferenceFileAttachmentId ?? current.preferenceFileAttachmentId, 120),
    updatedAt: current.updatedAt || ''
  };
}

async function getTenantPreferences(identity) {
  const tenantId = tenantIdFor(identity);
  const store = await readBusinessState();
  return {
    preferences: preferences({}, store.tenantSettings?.[tenantId]?.preferences || {}, tenantId),
    account: { tenantId, accountId: identity.accountId || '' }
  };
}

async function updateTenantPreferences(identity, input = {}) {
  const tenantId = tenantIdFor(identity);
  const updated = await updateBusinessState((store) => {
    store.tenantSettings = store.tenantSettings || {};
    const current = store.tenantSettings[tenantId] || {};
    const next = {
      ...preferences(input, current.preferences || {}, tenantId),
      updatedBy: identity.accountId,
      updatedAt: new Date().toISOString()
    };
    store.tenantSettings[tenantId] = { ...current, preferences: next, updatedAt: next.updatedAt };
    return next;
  });
  return { preferences: updated, account: { tenantId, accountId: identity.accountId || '' } };
}

function publicCustomer(customer) {
  return {
    id: customer.id,
    tenantId: customer.tenantId,
    companyName: customer.companyName,
    shortName: customer.shortName || '',
    taxNumber: customer.taxNumber,
    address: customer.address || '',
    phone: customer.phone || '',
    bankName: customer.bankName || '',
    bankAccount: customer.bankAccount || '',
    recipientEmail: customer.recipientEmail || '',
    recipientPhone: customer.recipientPhone || '',
    entryCode: customer.entryCode || '',
    defaultBusinessScenario: customer.defaultBusinessScenario || 'normal',
    defaultInvoiceMedium: customer.defaultInvoiceMedium || 'digital',
    defaultInvoiceKind: customer.defaultInvoiceKind || 'normal',
    taxMethod: customer.taxMethod || '',
    scenarioDefaults: customer.scenarioDefaults || {},
    status: customer.status || 'active'
  };
}

async function getCustomerEntryByCode(identity, inputCode = '', options = {}) {
  const code = clean(inputCode, 80).toUpperCase();
  if (!code) throw Object.assign(new Error('请输入客户入口码'), { statusCode: 400 });
  const tenantId = clean(options.tenantId, 80) || tenantIdFor(identity);
  const store = await readBusinessState();
  const customer = (store.tenantCustomers || []).find((item) => (
    item.tenantId === tenantId && String(item.entryCode || '').toUpperCase() === code
  ));
  if (!customer || (customer.status || 'active') !== 'active') {
    throw Object.assign(new Error('客户入口码不存在或已停用'), { statusCode: 404 });
  }
  const seller = (store.sellerProfiles || {})[tenantId] || {};
  const readiness = profileReadiness(seller);
  const scenario = customer.defaultBusinessScenario || seller.defaultBusinessScenario || 'normal';
  const taxPolicy = resolveTaxPolicy({
    sellerTaxpayerType: seller.taxpayerType,
    businessScenario: scenario,
    taxMethod: customer.taxMethod || seller.taxMethod,
    sellerIndustry: seller.industry,
    taxRegion: seller.taxRegion || seller.address
  });
  return {
    ...readiness,
    taxDecisionBasis: {
      defaultTaxRate: taxPolicy.defaultTaxRate || '',
      version: taxPolicy.version || '',
      source: taxPolicy.source || '',
      reason: taxPolicy.reason || '',
      reviewRequired: Boolean(taxPolicy.requiresIssuerConfirmation)
    },
    entry: { code: customer.entryCode || '', status: customer.status || 'active', active: true },
    customer: publicCustomer(customer),
    buyer: {
      companyName: customer.companyName,
      taxNumber: customer.taxNumber,
      address: customer.address || '',
      phone: customer.phone || '',
      bankName: customer.bankName || '',
      bankAccount: customer.bankAccount || '',
      headerType: 'company'
    },
    seller: {
      companyName: seller.companyName || '',
      taxNumber: seller.taxNumber || '',
      taxpayerType: seller.taxpayerType || 'general',
      industry: seller.industry || '',
      taxRegion: seller.taxRegion || '',
      taxMethod: seller.taxMethod || 'general'
    },
    defaults: {
      businessScenario: scenario,
      invoiceMedium: customer.defaultInvoiceMedium || seller.defaultInvoiceMedium || 'digital',
      invoiceKind: customer.defaultInvoiceKind || seller.defaultInvoiceKind || 'normal',
      taxMethod: customer.taxMethod || seller.taxMethod || '',
      scenarioFields: customer.scenarioDefaults || {},
      recipientEmail: customer.recipientEmail || '',
      recipientPhone: customer.recipientPhone || ''
    },
    scannedTenantDiffers: Boolean(identity.tenantId && tenantId !== identity.tenantId)
  };
}

module.exports = { getCustomerEntryByCode, getTenantPreferences, updateTenantPreferences };
