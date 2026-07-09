'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const serverRoot = path.resolve(__dirname, '..');
const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'quchuang-runtime-contract-'));
const superseded = JSON.parse(fs.readFileSync(path.join(serverRoot, 'research', 'SUPERSEDED.json'), 'utf8'));

function runNode(args, options = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: options.cwd || serverRoot,
    env: options.env || process.env,
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

try {
  assert.equal(superseded.successor, 'v4-generated-coordinate-review');
  assert.equal(superseded.entries.length, 6);
  superseded.entries.forEach((entry) => assert.match(entry.path, /^server\/research\//));
  runNode([path.join(serverRoot, 'scripts', 'assemble-sample-only-runtime.js'), outputRoot]);
  const runtimeRoot = path.join(outputRoot, 'server');
  const generatedAssetsRoot = path.join(runtimeRoot, 'public', 'assets', 'invoice-samples', 'generated');
  const generatedAssets = fs.readdirSync(generatedAssetsRoot).filter((name) => name.endsWith('.png'));
  assert.equal(generatedAssets.length, 33);
  assert.equal(fs.existsSync(path.join(generatedAssetsRoot, 'runtime-assets-manifest.json')), true);
  assert.equal(fs.existsSync(path.join(runtimeRoot, 'public', 'assets', 'invoice-samples', 'official')), false);
  assert.equal(fs.existsSync(path.join(runtimeRoot, 'research')), false);
  assert.equal(fs.existsSync(path.join(runtimeRoot, 'scripts', 'manual-sample-coordinate-editor.js')), false);
  assert.equal(fs.existsSync(path.join(runtimeRoot, 'src', 'sample-coordinate-draft-service.js')), true);
  assert.equal(fs.existsSync(path.join(outputRoot, 'utils', 'generated-sample-coordinate-contract.js')), true);
  assert.equal(fs.existsSync(path.join(outputRoot, 'utils', 'generated-sample-coordinate-overrides.js')), true);
  const runtimeManifest = JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'runtime-file-manifest.json'), 'utf8'));
  const utilityManifestPaths = runtimeManifest.externalFiles.utils.map((entry) => entry.path);
  assert.ok(utilityManifestPaths.includes('generated-sample-coordinate-contract.js'));
  assert.ok(utilityManifestPaths.includes('generated-sample-coordinate-overrides.js'));
  superseded.entries.forEach((entry) => {
    assert.equal(fs.existsSync(path.join(outputRoot, ...entry.path.split('/'))), false, entry.path);
  });
  const probeSource = String.raw`
const artifact = require('./src/runtime-artifact-contract');
const product = require('./src/product-mode');
const report = require('./src/runtime-config').validateRuntimeConfig();
require('./src/server');
const loaded = Object.keys(require.cache).map((file) => file.replace(/\\/g, '/'));
console.log(JSON.stringify({
  immutable: artifact.isImmutableSampleOnlyArtifact(),
  sampleBuild: artifact.isSampleOnlyBuild(),
  sampleProduct: product.isSampleOnly(),
  reportedProduct: report.modes.product,
  immutableErrors: report.errors.filter((item) => item.startsWith('IMMUTABLE_')),
  loadedFullModule: loaded.some((file) => /\/src\/(?:full\/|automation-|execution-permit|invoice-job|payment-service|vm-)/.test(file))
}));
`;
  const probe = (overrides) => JSON.parse(runNode(['-e', probeSource], {
    cwd: runtimeRoot,
    env: {
      ...process.env,
      NODE_PATH: path.join(serverRoot, 'node_modules'),
      NODE_ENV: 'production',
      PAYMENT_MODE: 'disabled',
      RPA_MODE: 'precheck_only',
      REAL_TAX_SUBMIT_ENABLED: '0',
      VM_PROVISION_ENABLED: '0',
      TAX_CONTROL_REPORT_ENABLED: '0',
      ...overrides
    }
  }).split(/\r?\n/).at(-1));

  const productOverride = probe({
    BUILD_CHANNEL: 'production_sample_only',
    PRODUCT_MODE: 'full'
  });
  assert.equal(productOverride.immutable, true);
  assert.equal(productOverride.sampleBuild, true);
  assert.equal(productOverride.sampleProduct, true);
  assert.equal(productOverride.reportedProduct, 'sample_only');
  assert.equal(productOverride.loadedFullModule, false);
  assert.ok(productOverride.immutableErrors.includes('IMMUTABLE_SAMPLE_ONLY_PRODUCT_MODE_MISMATCH'));

  const channelOverride = probe({
    BUILD_CHANNEL: 'full',
    PRODUCT_MODE: 'sample_only'
  });
  assert.equal(channelOverride.immutable, true);
  assert.equal(channelOverride.sampleBuild, true);
  assert.equal(channelOverride.sampleProduct, true);
  assert.equal(channelOverride.reportedProduct, 'sample_only');
  assert.equal(channelOverride.loadedFullModule, false);
  assert.ok(channelOverride.immutableErrors.includes('IMMUTABLE_SAMPLE_ONLY_BUILD_CHANNEL_MISMATCH'));

  console.log('sample-only runtime immutable artifact contract tests passed');
} finally {
  fs.rmSync(outputRoot, { recursive: true, force: true });
}
