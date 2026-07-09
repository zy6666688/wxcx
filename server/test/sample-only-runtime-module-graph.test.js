'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.BUILD_CHANNEL = 'production_sample_only';
process.env.PRODUCT_MODE = 'sample_only';

require('../src/server');

const loaded = Object.keys(require.cache).map((file) => file.replace(/\\/g, '/').toLowerCase());
const forbiddenBasenames = new Set([
  'attachment-service.js',
  'invoice-request-query.js',
  'file-response.js',
  'payment-service.js',
  'invoice-inventory-service.js',
  'tax-reporting-service.js',
  'tax-control-device-service.js',
  'invoice-job-service.js',
  'vm-orchestrator.js',
  'tax-terminal-service.js',
  'subscription-billing-service.js',
  'seller-profile-service.js',
  'client-message-service.js',
  'knowledge-routes.js',
  'invoice-request-builder.js',
  'tenant-ops-service.js',
  'batch-service.js',
  'invoice-request-decorator.js',
  'invoice-request-factory.js',
  'invoice-memory-service.js'
]);
const forbiddenLoaded = loaded.filter((file) => forbiddenBasenames.has(path.posix.basename(file)));
assert.deepEqual(forbiddenLoaded, []);
assert.equal(loaded.some((file) => file.includes('/src/full/')), false);

const expectedSampleModules = [
  '/sample-only-attachment-service.js',
  '/sample-only-request-query.js',
  '/sample-only-file-response.js',
  '/routes/sample-only-client-routes.js',
  '/routes/sample-only-issuer-routes.js',
  '/routes/sample-only-knowledge-routes.js',
  '/sample-only-client-message-service.js',
  '/sample-only-seller-profile-service.js',
  '/sample-only-invoice-request-builder.js',
  '/sample-only-invoice-request-factory.js',
  '/sample-only-tenant-preferences-service.js',
  '/sample-only-batch-service.js',
  '/sample-only-invoice-request-decorator.js',
  '/sample-only-invoice-memory-service.js'
];
expectedSampleModules.forEach((suffix) => {
  assert.ok(loaded.some((file) => file.endsWith(suffix)), `${suffix} must be loaded`);
});

const sampleRuntimeFiles = expectedSampleModules.map((suffix) => (
  loaded.find((file) => file.endsWith(suffix))
));
for (const normalized of sampleRuntimeFiles) {
  const actualPath = Object.keys(require.cache).find((file) => file.replace(/\\/g, '/').toLowerCase() === normalized);
  const source = fs.readFileSync(actualPath, 'utf8');
  assert.doesNotMatch(source, /formalInvoice(?:Number|Url|FileId|FileIds)/);
  if (normalized.endsWith('/sample-only-invoice-request-factory.js')) {
    assert.doesNotMatch(source, /taxPortalLogin|issuerProvider/);
  }
  assert.doesNotMatch(source, /uploadInvoiceFile|sendInvoiceFilePreview|listClientInvoiceFiles/);
}

const rbacPath = Object.keys(require.cache).find((file) => file.replace(/\\/g, '/').endsWith('/src/rbac-service.js'));
const rbacSource = fs.readFileSync(rbacPath, 'utf8');
assert.doesNotMatch(rbacSource, /x-admin-key|searchParams\.get\(['"]adminKey['"]\)|input\.adminKey/);

console.log('sample-only runtime module graph tests passed');
