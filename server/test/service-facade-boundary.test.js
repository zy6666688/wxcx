const assert = require('node:assert/strict');

const invoiceRequestService = require('../src/invoice-request-service');
const automationJobService = require('../src/automation-job-service');
const invoiceRequestDecorator = require('../src/invoice-request-decorator');
const invoiceRequestFactory = require('../src/invoice-request-factory');
const invoiceRequestNormalizer = require('../src/invoice-request-normalizer');

[
  'STATUS_LABELS',
  'buildIssuerCsv',
  'createBatchRequestsInStore',
  'createInvoiceRequest',
  'applyIssuerAutomationResult',
  'getIssuerAutomationPayload',
  'getIssuerRequest',
  'listClientRequests',
  'listIssuerRequests',
  'resubmitClientRequest',
  'supplementClientRequest',
  'updateIssuerRequest'
].forEach((key) => assert.ok(invoiceRequestService[key], `missing invoice-request-service export: ${key}`));

[
  [invoiceRequestDecorator, 'decorateClientRequest'],
  [invoiceRequestFactory, 'buildRequest'],
  [invoiceRequestNormalizer, 'normalizeParty']
].forEach(([module, key]) => assert.equal(typeof module[key], 'function', `missing split invoice request module export: ${key}`));

[
  'approveAutomationByToken',
  'assignAutomationJobVm',
  'claimAgentJob',
  'completeAgentJob',
  'confirmAutomationSubmit',
  'createAutomationJob',
  'getAutomationJobEvidence',
  'getAgentJob',
  'listAutomationQueue',
  'listAutomationJobs',
  'markAutomationManualRequired',
  'moveAutomationQueueJob',
  'pauseAutomationJob',
  'recordAgentEvent',
  'recordAgentEvidence',
  'registerAgent',
  'resumeAutomationJob',
  'requireAgent'
].forEach((key) => assert.equal(typeof automationJobService[key], 'function', `missing automation-job-service export: ${key}`));

console.log('service facade boundary test passed');
