const request = require('./request');

function listTaxReporting() {
  return request({
    path: '/v1/tax-reporting',
    method: 'GET'
  });
}

function createTaxReportingRecord(input) {
  return request({
    path: '/v1/tax-reporting/records',
    method: 'POST',
    data: input || {}
  });
}

function runAutoReport(input) {
  return request({
    path: '/v1/tax-reporting/auto-report',
    method: 'POST',
    data: input || {}
  });
}

module.exports = {
  createTaxReportingRecord,
  listTaxReporting,
  runAutoReport
};
