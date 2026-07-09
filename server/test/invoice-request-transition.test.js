const assert = require('node:assert/strict');
const {
  transitionInvoiceRequestInStore
} = require('../src/invoice-request-transition-service');

function storeWith(status = 'pending', version = 2) {
  return {
    invoiceRequests: [{
      id: 'request-1',
      tenantId: 'tenant-1',
      accountId: 'account-1',
      requestNo: 'REQ-1',
      status,
      version
    }],
    invoiceRequestEvents: [],
    auditEvents: []
  };
}

{
  const store = storeWith();
  const result = transitionInvoiceRequestInStore(store, {
    tenantId: 'tenant-1',
    requestId: 'request-1',
    toStatus: 'reviewing',
    expectedVersion: 2,
    actor: { accountId: 'issuer-1', role: 'issuer' },
    reason: '资料已核对'
  });
  assert.equal(result.request.status, 'reviewing');
  assert.equal(result.request.version, 3);
  assert.equal(store.invoiceRequestEvents.length, 1);
  assert.equal(store.auditEvents.length, 1);
  assert.equal(store.invoiceRequestEvents[0].metadata.fromStatus, 'pending');
}

assert.throws(
  () => transitionInvoiceRequestInStore(storeWith('issued'), {
    requestId: 'request-1',
    toStatus: 'reviewing',
    expectedVersion: 2
  }),
  (error) => error.code === 'ISSUED_POST_ACTION_REQUIRED'
);

assert.throws(
  () => transitionInvoiceRequestInStore(storeWith(), {
    requestId: 'request-1',
    toStatus: 'reviewing',
    expectedVersion: 1
  }),
  (error) => error.code === 'INVOICE_REQUEST_VERSION_CONFLICT'
);

console.log('invoice request transition tests passed');
