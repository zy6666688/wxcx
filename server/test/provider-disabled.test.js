const assert = require('node:assert/strict');

process.env.COMPANY_PROVIDER = 'disabled';
process.env.OCR_PROVIDER = 'disabled';

const { searchCompanies } = require('../src/qcc-provider');
const { recognizeInvoice, recognizeLicense } = require('../src/ocr-provider');
const { validateRuntimeConfig } = require('../src/runtime-config');

async function main() {
  assert.throws(() => searchCompanies('苏州'), (error) => error.code === 'PROVIDER_DISABLED');
  assert.throws(() => recognizeLicense('image', 'image/jpeg'), (error) => error.code === 'PROVIDER_DISABLED');
  assert.throws(() => recognizeInvoice('image', 'image/jpeg'), (error) => error.code === 'PROVIDER_DISABLED');

  const runtime = validateRuntimeConfig();
  assert.equal(runtime.modes.company, 'disabled');
  assert.equal(runtime.modes.ocr, 'disabled');
  assert.equal(runtime.errors.some((message) => message.includes('companyProvider 仅支持')), false);
  assert.equal(runtime.errors.some((message) => message.includes('ocrProvider 仅支持')), false);
}

main()
  .then(() => console.log('provider disabled test passed'))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
