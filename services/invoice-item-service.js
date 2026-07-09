const request = require('./request');

function queryString(params = {}) {
  return Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(value || '')}`)
    .join('&');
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

module.exports = {
  searchInvoiceItems
};
