const apiConfig = require('../config/api');
const request = require('./request');
const { formatErrorMessage } = require('../utils/error-message');

function normalizeCompany(item) {
  return {
    id: item.id || item.creditCode || item.taxNumber,
    name: item.name || item.companyName || '',
    taxNumber: item.taxNumber || item.creditCode || '',
    address: item.address || item.registeredAddress || '',
    phone: item.phone || item.registeredPhone || '',
    bankName: item.bankName || '',
    bankAccount: item.bankAccount || '',
    source: item.source || ''
  };
}

function searchRemoteCompanies(keyword) {
  return request({
    path: apiConfig.companySearchPath,
    method: 'GET',
    data: { keyword }
  }).then((responseData) => ({
    results: (responseData.results || []).map(normalizeCompany),
    source: responseData.source || 'remote',
    quota: responseData.quota || null,
    fallbackReason: responseData.fallbackReason || '',
    fallbackReasonMessage: responseData.fallbackReasonMessage
      || (responseData.fallbackReason ? formatErrorMessage(responseData.fallbackReason) : '')
  }));
}

function searchCompanies(keyword) {
  const value = String(keyword || '').trim();
  if (value.length < 2) {
    return Promise.resolve([]);
  }

  return searchRemoteCompanies(value);
}

module.exports = {
  searchCompanies
};
