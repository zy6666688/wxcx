const assert = require('node:assert/strict');

process.env.PRODUCT_MODE = 'full';

const {
  classifyAgentResultArrival
} = require('../src/automation-state-service');

const currentJob = {
  status: 'submitting',
  attemptCount: 2,
  retryCount: 1
};
const pendingRequest = {
  status: 'issuing',
  formalInvoiceNumber: ''
};

assert.deepEqual(
  classifyAgentResultArrival(currentJob, pendingRequest, {
    success: true,
    attempt: 2,
    formalInvoiceNumber: 'BLUE-002'
  }),
  { disposition: 'current', currentAttempt: 2, callbackAttempt: 2 }
);

assert.equal(
  classifyAgentResultArrival(currentJob, pendingRequest, {
    success: true,
    attempt: 1,
    formalInvoiceNumber: 'BLUE-001'
  }).disposition,
  'conflict'
);

assert.equal(
  classifyAgentResultArrival(currentJob, {
    status: 'issued',
    formalInvoiceNumber: 'BLUE-002'
  }, {
    success: true,
    attempt: 1,
    formalInvoiceNumber: 'BLUE-002'
  }).disposition,
  'duplicate_success'
);

assert.equal(
  classifyAgentResultArrival(currentJob, {
    status: 'issued',
    formalInvoiceNumber: 'BLUE-002'
  }, {
    success: true,
    attempt: 2,
    formalInvoiceNumber: 'BLUE-CONFLICT'
  }).disposition,
  'conflict'
);

assert.equal(
  classifyAgentResultArrival(currentJob, pendingRequest, {
    success: false,
    attempt: 1
  }).disposition,
  'late_failure'
);

assert.equal(
  classifyAgentResultArrival({
    ...currentJob,
    status: 'result_unknown'
  }, pendingRequest, {
    success: false,
    attempt: 2
  }).disposition,
  'late_failure'
);

assert.equal(
  classifyAgentResultArrival(currentJob, pendingRequest, {
    success: false,
    attempt: 2
  }).disposition,
  'current'
);

console.log('automation late result classification tests passed');
