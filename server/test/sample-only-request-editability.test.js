'use strict';

const assert = require('node:assert/strict');
const {
  clientSampleEditability,
  issuerSampleEditability
} = require('../src/sample-only-request-query');

const documents = [
  { documentType: 'service_terms', version: 'v1', sha256: 'a'.repeat(64) },
  { documentType: 'privacy_policy', version: 'v1', sha256: 'b'.repeat(64) }
];
const request = { tenantId: 'tenant-a', status: 'submitted' };
const store = {
  tenants: { 'tenant-a': { id: 'tenant-a', status: 'active', onboardingStatus: 'sample_enabled' } },
  tenantMembers: [{ id: 'owner-a', tenantId: 'tenant-a', accountId: 'account-a', status: 'active' }],
  memberRoles: [{ tenantId: 'tenant-a', memberId: 'owner-a', roleId: 'tenant-a:tenant_owner' }],
  userConsents: documents.map((document) => ({
    tenantId: 'tenant-a',
    accountId: 'account-a',
    documentType: document.documentType,
    version: document.version,
    sha256: document.sha256
  }))
};

assert.deepEqual(issuerSampleEditability(store, request, documents), {
  canIssuerEditSample: true,
  editBlockReason: ''
});
assert.deepEqual(issuerSampleEditability({ ...store, userConsents: [] }, request, documents), {
  canIssuerEditSample: false,
  editBlockReason: 'ONBOARDING_ACTION_FORBIDDEN'
});
assert.deepEqual(issuerSampleEditability(store, { ...request, status: 'cancelled' }, documents), {
  canIssuerEditSample: false,
  editBlockReason: 'SAMPLE_STATUS_READ_ONLY'
});

assert.deepEqual(clientSampleEditability(store, { ...request, status: 'draft' }, documents), {
  canClientEditSample: true,
  canClientWithdraw: false,
  editBlockReason: ''
});
assert.deepEqual(clientSampleEditability({ ...store, userConsents: [] }, { ...request, status: 'draft' }, documents), {
  canClientEditSample: false,
  canClientWithdraw: false,
  editBlockReason: 'ONBOARDING_ACTION_FORBIDDEN'
});
assert.deepEqual(clientSampleEditability(store, { ...request, status: 'pending' }, documents), {
  canClientEditSample: false,
  canClientWithdraw: true,
  editBlockReason: 'SAMPLE_STATUS_READ_ONLY'
});
assert.deepEqual(clientSampleEditability({ ...store, userConsents: [] }, { ...request, status: 'pending' }, documents), {
  canClientEditSample: false,
  canClientWithdraw: false,
  editBlockReason: 'ONBOARDING_ACTION_FORBIDDEN'
});

console.log('sample-only request editability tests passed');
