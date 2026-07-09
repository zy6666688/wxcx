const request = require('../../services/request');

const PREFILL_FIELDS = ['companyName', 'taxNumber', 'phone', 'address', 'bankName', 'bankAccount'];
const ENTRY_SCENE_PREFIX = { order: 'o', general: 'g' };

function buildInvoiceEntryScene(type, codeInput) {
  const prefix = ENTRY_SCENE_PREFIX[type];
  const code = String(codeInput || '').trim();
  if (!prefix || !/^[A-Za-z0-9_-]{6,28}$/.test(code)) {
    throw new Error('扫码入口编码不正确');
  }
  const scene = `${prefix}=${code}`;
  if (scene.length > 32) throw new Error('扫码入口超过微信场景值长度限制');
  return scene;
}

function queryString(params = {}) {
  return Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(value || '')}`)
    .join('&');
}

function getCustomerEntry(code, tenantId) {
  return request({
    path: `/v1/customer-entry?${queryString({ code, tenantId })}`,
    method: 'GET'
  });
}

function issueInvoiceEntryToken(input = {}) {
  return request({
    path: '/v1/invoice-entry-tokens',
    method: 'POST',
    data: input
  });
}

function resolveInvoiceEntry(input = {}) {
  return request({
    path: '/v1/invoice-entry-tokens/resolve',
    method: 'POST',
    data: input
  });
}

function searchInvoiceItems(options = {}) {
  return request({
    path: `/v1/invoice-items/search?${queryString({
      q: options.q,
      businessScenario: options.businessScenario,
      entryCode: options.entryCode,
      customerId: options.customerId,
      source: options.source,
      offset: options.offset,
      limit: options.limit
    })}`,
    method: 'GET'
  });
}

function searchAccountSubjects(options = {}) {
  return request({
    path: `/v1/account-subjects/search?${queryString({ q: options.q })}`,
    method: 'GET'
  });
}

function getInvoiceMemory(options = {}) {
  return request({
    path: `/v1/invoice-memory?${queryString({
      entryCode: options.entryCode,
      customerId: options.customerId
    })}`,
    method: 'GET'
  });
}

function getTenantPreferences() {
  return request({ path: '/v1/tenant/preferences', method: 'GET' });
}

function decodeSourceScene(options = {}) {
  const raw = options.scene || (options.entry ? `entry=${options.entry}` : '') || (options.code ? `code=${options.code}` : '');
  try {
    return decodeURIComponent(String(raw || '').trim()).slice(0, 80);
  } catch (_) {
    return '';
  }
}

function decodeQueryValue(value) {
  try {
    return decodeURIComponent(String(value || '').replace(/\+/g, ' ')).trim();
  } catch (_) {
    return String(value || '').trim();
  }
}

function buildPrefillPatch(options = {}) {
  const patch = {};
  PREFILL_FIELDS.forEach((field) => {
    const value = decodeQueryValue(options[field]);
    if (value) patch[`form.${field}`] = value;
  });
  if (patch['form.companyName'] || patch['form.taxNumber']) {
    patch['form.headerType'] = 'company';
    patch.selectedCompanyId = patch['form.taxNumber'] || patch['form.companyName'];
    patch.companyMatchStatus = '已从公司设置带入购买方资料';
    patch.searchSourceLabel = '公司设置';
  }
  return patch;
}

module.exports = {
  buildInvoiceEntryScene,
  buildPrefillPatch,
  decodeSourceScene,
  getCustomerEntry,
  getInvoiceMemory,
  getTenantPreferences,
  issueInvoiceEntryToken,
  resolveInvoiceEntry,
  searchAccountSubjects,
  searchInvoiceItems
};
