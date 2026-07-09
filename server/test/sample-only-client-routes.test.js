'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.BUILD_CHANNEL = 'production_sample_only';
process.env.PRODUCT_MODE = 'sample_only';

const routeFile = path.resolve(__dirname, '../src/routes/sample-only-client-routes.js');
const serverFile = path.resolve(__dirname, '../src/server.js');
const routeSource = fs.readFileSync(routeFile, 'utf8');
const serverSource = fs.readFileSync(serverFile, 'utf8');

const forbiddenDirectImports = [
  'payment-service',
  'invoice-inventory-service',
  'tax-reporting-service',
  'tax-control-device-service',
  'automation-routes',
  'issuer-request-routes',
  'invoice-job-service',
  'vm-orchestrator',
  'tax-terminal-service'
];
forbiddenDirectImports.forEach((moduleName) => {
  assert.equal(routeSource.includes(`require('../${moduleName}')`), false, `${moduleName} must not be imported`);
});
[
  'createRedLetterRequest',
  'createDemoTasks',
  'getInvoiceFileForDownload',
  'getInvoiceFileForPreview',
  'listClientInvoiceFiles',
  'createSubscriptionPaymentOrder',
  'simulatePayment'
].forEach((symbol) => {
  assert.equal(routeSource.includes(symbol), false, `${symbol} must not enter the sample-only route`);
});

assert.match(
  serverSource,
  /sampleOnlyBuild\s*\?\s*require\('\.\/routes\/sample-only-client-routes'\)\s*:\s*require\('\.\/routes\/client-routes'\)/s
);
assert.match(
  routeSource,
  /withdrawMatch[\s\S]*assertOnboardingSampleAccess\(auth, \{ operation: 'edit' \}\)[\s\S]*withdrawClientRequest/
);

const routes = require(routeFile);
const loadedModules = Object.keys(require.cache).map((file) => file.replace(/\\/g, '/').toLowerCase());
const forbiddenLoadedModules = [
  '/attachment-service.js',
  '/invoice-request-query.js',
  '/file-response.js',
  '/payment-service.js',
  '/invoice-inventory-service.js',
  '/tax-reporting-service.js',
  '/tax-control-device-service.js',
  '/routes/automation-routes.js',
  '/routes/issuer-request-routes.js',
  '/full/demo-batch-fixture.js',
  '/invoice-job-service.js',
  '/vm-orchestrator.js',
  '/tax-terminal-service.js'
];
forbiddenLoadedModules.forEach((suffix) => {
  assert.equal(loadedModules.some((file) => file.endsWith(suffix)), false, `${suffix} entered require.cache`);
});

const sampleQuery = require('../src/sample-only-request-query');
const projected = sampleQuery.projectRequest({
  id: 'sample-1',
  status: 'draft',
  productMode: 'sample_only',
  buyer: { companyName: '测试购方' },
  seller: { companyName: '测试销售方' },
  items: [],
  formalInvoiceNumber: 'must-not-leak',
  formalInvoiceUrl: 'must-not-leak',
  formalInvoiceFileIds: ['must-not-leak'],
  invoiceFiles: [{ id: 'must-not-leak' }]
});
assert.equal(Object.hasOwn(projected, 'formalInvoiceNumber'), false);
assert.equal(Object.hasOwn(projected, 'formalInvoiceUrl'), false);
assert.equal(Object.hasOwn(projected, 'formalInvoiceFileIds'), false);
assert.equal(Object.hasOwn(projected, 'invoiceFiles'), false);
assert.equal(projected.nextAction, 'view_sample');

const sampleAttachments = require('../src/sample-only-attachment-service');
assert.throws(
  () => sampleAttachments.assertUploadAllowed({
    role: 'formal_invoice_pdf',
    mimeType: 'application/pdf'
  }, Buffer.from('%PDF-1.4\n')),
  (error) => error.code === 'CLIENT_ATTACHMENT_ROLE_FORBIDDEN'
);
assert.throws(
  () => sampleAttachments.assertUploadAllowed({
    role: 'customer_attachment',
    mimeType: 'application/ofd'
  }, Buffer.from('OFD')),
  (error) => error.code === 'ATTACHMENT_TYPE_FORBIDDEN'
);

assert.throws(
  () => routes.assertNoClientSellerFields({ sellerTaxpayerType: 'general' }),
  (error) => error.code === 'CLIENT_SELLER_FIELDS_FORBIDDEN'
);
assert.equal(routes.normalizeSearchKeyword(' 苏州测试 '), '苏州测试');
assert.throws(
  () => routes.normalizeSearchKeyword('a'),
  (error) => error.code === 'COMPANY_SEARCH_KEYWORD_INVALID'
);

async function testDisabledProvider(pathname, provider) {
  let authenticated = 0;
  await assert.rejects(
    routes.handleSampleOnlyClientRoute(
      { method: 'POST', requestId: 'req-1' },
      {},
      new URL(`https://api.example.test${pathname}`),
      {
        authenticate: async () => {
          authenticated += 1;
          return { accountId: 'account-1', tenantId: 'tenant-1' };
        }
      }
    ),
    (error) => error.code === 'PROVIDER_DISABLED' && error.provider === provider && error.statusCode === 503
  );
  assert.equal(authenticated, 1);
}

async function run() {
  await testDisabledProvider('/v1/licenses/ocr', 'license_ocr');
  await testDisabledProvider('/v1/invoices/ocr', 'invoice_ocr');
  let authenticated = false;
  assert.equal(await routes.handleSampleOnlyClientRoute(
    { method: 'GET' },
    {},
    new URL('https://api.example.test/not-v1'),
    { authenticate: async () => { authenticated = true; } }
  ), false);
  assert.equal(authenticated, false);
  console.log('sample-only client route graph tests passed');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
