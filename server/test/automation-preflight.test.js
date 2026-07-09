const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `automation-preflight-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.STORAGE_BACKEND = 'json';
process.env.VM_PROVIDER = 'hyperv';
process.env.VM_BASE_VHD_PATH = '';
process.env.VM_PROVISION_ENABLED = '';
process.env.RPA_MODE = 'precheck_only';
process.env.REAL_TAX_SUBMIT_ENABLED = '';
process.env.OCR_PROVIDER = 'demo';

const { getAutomationPreflight } = require('../src/automation-preflight-service');

(async () => {
  const preflight = await getAutomationPreflight('jiangsu-suzhou');
  const vmEnvironment = preflight.checks.find((item) => item.name === 'vm_environment');
  assert.equal(vmEnvironment.required, false);
  assert.equal(vmEnvironment.severity, 'warning');
  assert.equal(vmEnvironment.ok, true);
  assert.equal(preflight.ok, true);
  console.log('automation-preflight.test.js passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
