'use strict';

const assert = require('node:assert/strict');

process.env.BUILD_CHANNEL = 'production_sample_only';
process.env.PRODUCT_MODE = 'sample_only';

const {
  buildInvoiceMemoryFromStore,
  isSampleMemoryRequest,
  searchHistoryItems
} = require('../src/invoice-memory-runtime');

const identity = { tenantId: 'tenant-a', accountId: 'account-a' };

function request(overrides = {}) {
  return {
    id: 'sample-pending',
    requestNo: 'SAMPLE-001',
    tenantId: identity.tenantId,
    accountId: identity.accountId,
    productMode: 'sample_only',
    status: 'pending',
    buyer: { companyName: '样票购方有限公司', taxNumber: '91320000SAMPLE001' },
    items: [{
      name: '*现代服务*咨询服务费',
      specification: '标准服务',
      unit: '项',
      quantity: '1',
      unitPrice: '106.00',
      taxRate: '6%'
    }],
    invoiceType: '数电票（普通发票）',
    invoiceMedium: 'digital',
    invoiceKind: 'normal',
    businessScenario: 'normal',
    scenarioFields: {},
    totalAmount: '106.00',
    createdAt: '2026-07-20T01:00:00.000Z',
    updatedAt: '2026-07-20T01:00:00.000Z',
    ...overrides
  };
}

const issued = request({
  id: 'legacy-issued',
  requestNo: 'FULL-ISSUED-001',
  status: 'issued',
  items: [{ name: '*现代服务*正式结果项目', unitPrice: '999.00', taxRate: '6%' }],
  formalInvoiceNumber: '253200000000001',
  formalInvoiceUrl: 'https://example.test/formal.pdf',
  updatedAt: '2026-07-20T02:00:00.000Z'
});
const readyToIssue = request({
  id: 'legacy-ready',
  requestNo: 'FULL-READY-001',
  status: 'ready_to_issue',
  items: [{ name: '*现代服务*待开具项目', unitPrice: '888.00', taxRate: '6%' }]
});
const fullPending = request({
  id: 'full-pending',
  requestNo: 'FULL-PENDING-001',
  productMode: 'full',
  items: [{ name: '*现代服务*完整模式项目', unitPrice: '777.00', taxRate: '6%' }]
});
const otherTenant = request({ tenantId: 'tenant-b', id: 'other-tenant' });
const store = {
  invoiceRequests: [issued, readyToIssue, fullPending, otherTenant, request()],
  customerInvoiceTemplates: [{
    id: 'formal-template',
    tenantId: identity.tenantId,
    accountId: identity.accountId,
    itemName: '*现代服务*正式结果项目',
    sourceStatus: 'issued'
  }],
  sellerProfiles: {
    [identity.tenantId]: {
      taxpayerType: 'general',
      taxMethod: 'general',
      industry: '现代服务',
      taxRegion: 'CN-32'
    }
  },
  taxMappings: {},
  taxPolicyRules: []
};

assert.equal(isSampleMemoryRequest(request(), identity), true);
assert.equal(isSampleMemoryRequest(issued, identity), false);
assert.equal(isSampleMemoryRequest(readyToIssue, identity), false);
assert.equal(isSampleMemoryRequest(fullPending, identity), false);

const memory = buildInvoiceMemoryFromStore(store, identity);
assert.equal(memory.requestCount, 1);
assert.equal(memory.templateCount, 0);
assert.equal(memory.lastRequest.id, 'sample-pending');
assert.equal(memory.lastRequest.status, 'pending');
assert.equal(memory.commonItems.length, 1);
assert.equal(memory.commonItems[0].itemName, '*现代服务*咨询服务费');
assert.equal(memory.commonItems[0].source, 'history');
assert.equal(memory.commonItems[0].historyScope, 'sample_only');
assert.equal(JSON.stringify(memory).includes('253200000000001'), false);
assert.equal(JSON.stringify(memory).includes('formal.pdf'), false);
assert.equal(JSON.stringify(memory).includes('正式结果项目'), false);

const results = searchHistoryItems(store, identity, { q: '咨询' });
assert.equal(results.length, 1);
assert.equal(results[0].source, 'history');
assert.equal(results[0].historyScope, 'sample_only');
assert.equal(results[0].itemName, '*现代服务*咨询服务费');
assert.equal(searchHistoryItems(store, identity, { q: '正式结果' }).length, 0);

const loaded = Object.keys(require.cache).map((file) => file.replace(/\\/g, '/'));
assert.equal(loaded.some((file) => file.endsWith('/src/invoice-memory-service.js')), false);
assert.equal(loaded.some((file) => file.endsWith('/src/sample-only-invoice-memory-service.js')), true);

console.log('sample-only invoice memory tests passed');
