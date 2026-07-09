'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const {
  auditPackage,
  buildPackage,
  loadContract,
  validatePublicHttpsBaseUrl
} = require('../scripts/miniprogram-sample-only-package');
const apiConfig = require('../../config/api');

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

for (const value of [
  'http://invoice.example.cn',
  'https://localhost',
  'https://localhost.',
  'https://127.0.0.1',
  'https://[::1]',
  'https://[::ffff:192.168.1.8]',
  'https://10.0.0.8',
  'https://172.16.0.8',
  'https://192.168.1.8',
  'https://100.64.0.1',
  'https://invoice.local',
  'https://invoice.invalid',
  'https://invoice.example.com',
  'https://invoice.example.cn:8443',
  'https://invoice.example.cn/v1'
]) {
  assert.throws(
    () => validatePublicHttpsBaseUrl(value),
    (error) => error && error.code === 'MINIPROGRAM_API_URL_NOT_PUBLIC_HTTPS',
    value
  );
}
assert.equal(validatePublicHttpsBaseUrl('https://invoice.example.cn'), 'https://invoice.example.cn');
for (const value of [
  'http://localhost:8787',
  'https://127.0.0.1',
  'https://100.64.0.8',
  'https://172.31.0.8',
  'https://192.168.1.8',
  'https://[::1]',
  'https://api.example.com'
]) {
  assert.equal(apiConfig.isLocalBaseUrl(value), true, value);
  assert.equal(apiConfig.isProductionHttpsOrigin(value), false, value);
}
assert.equal(apiConfig.isProductionHttpsOrigin('https://invoice.example.cn'), true);
assert.equal(apiConfig.isProductionHttpsOrigin('https://invoice.example.cn/v1'), false);

function loadLockedApi(baseUrl) {
  const moduleRecord = { exports: {} };
  const source = fs.readFileSync(path.resolve(__dirname, '../../config/api.js'), 'utf8');
  vm.runInNewContext(source, {
    URL,
    module: moduleRecord,
    exports: moduleRecord.exports,
    require(requestPath) {
      if (requestPath === './api.production') {
        return {
          baseUrl,
          offline: false,
          productionLocked: true,
          buildChannel: 'production_sample_only',
          productMode: 'sample_only'
        };
      }
      throw new Error(`missing ${requestPath}`);
    },
    wx: {
      getStorageSync() { return 'http://127.0.0.1:8787'; }
    }
  }, { filename: 'config/api.js' });
  return moduleRecord.exports;
}

const lockedApi = loadLockedApi('https://invoice.example.cn');
assert.equal(lockedApi.getBaseUrl(), 'https://invoice.example.cn');
assert.equal(lockedApi.productionLocked, true);
assert.equal(lockedApi.isOfflineMode(), false);
assert.throws(
  () => loadLockedApi('http://127.0.0.1:8787'),
  /唯一、公开可访问的 HTTPS API origin/
);

const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'quchuang-sample-only-package-'));
const outputRoot = path.join(temporaryRoot, 'staging');

try {
  const unrelatedDirectory = path.join(temporaryRoot, 'do-not-delete');
  fs.mkdirSync(unrelatedDirectory);
  fs.writeFileSync(path.join(unrelatedDirectory, 'owner.txt'), 'unrelated\n', 'utf8');
  assert.throws(
    () => buildPackage({
      outputRoot: unrelatedDirectory,
      apiBaseUrl: 'https://invoice.example.cn',
      wechatAppId: 'wx1234567890abcdef',
      generatedAt: '2026-07-20T00:00:00.000Z'
    }),
    (error) => error && error.code === 'MINIPROGRAM_OUTPUT_UNSAFE'
  );
  assert.equal(fs.readFileSync(path.join(unrelatedDirectory, 'owner.txt'), 'utf8'), 'unrelated\n');

  assert.throws(
    () => buildPackage({
      outputRoot: path.join(temporaryRoot, 'missing-app-id'),
      apiBaseUrl: 'https://invoice.example.cn',
      generatedAt: '2026-07-20T00:00:00.000Z'
    }),
    (error) => error && error.code === 'MINIPROGRAM_WECHAT_APP_ID_REQUIRED'
  );
  assert.throws(
    () => buildPackage({
      outputRoot: path.join(temporaryRoot, 'missing-generated-at'),
      apiBaseUrl: 'https://invoice.example.cn',
      wechatAppId: 'wx1234567890abcdef'
    }),
    (error) => error && error.code === 'MINIPROGRAM_GENERATED_AT_REQUIRED'
  );

  const report = buildPackage({
    outputRoot,
    apiBaseUrl: 'https://invoice.example.cn',
    wechatAppId: 'wx1234567890abcdef',
    generatedAt: '2026-07-20T00:00:00.000Z'
  });
  const contract = loadContract().value;
  const app = JSON.parse(fs.readFileSync(path.join(outputRoot, 'app.json'), 'utf8'));
  const manifestPath = path.join(outputRoot, 'artifact-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const manifestDigest = fs.readFileSync(path.join(outputRoot, 'artifact-manifest.sha256'), 'utf8').trim().split(/\s+/)[0];

  assert.equal(report.ok, true);
  assert.deepEqual(app.pages, contract.miniProgramPages);
  assert.equal(report.fileCount, manifest.fileCount + 2);
  assert.equal(manifest.files.length, manifest.fileCount);
  assert.equal(manifestDigest, sha256(manifestPath));
  assert.equal(manifest.wechatAppId, 'wx1234567890abcdef');
  assert.equal(JSON.parse(fs.readFileSync(path.join(outputRoot, 'project.config.json'), 'utf8')).appid, manifest.wechatAppId);
  assert.deepEqual(
    manifest.files.map((item) => item.path),
    [...manifest.files.map((item) => item.path)].sort()
  );
  for (const entry of manifest.files) {
    const filePath = path.join(outputRoot, ...entry.path.split('/'));
    assert.equal(fs.statSync(filePath).size, entry.size, entry.path);
    assert.equal(sha256(filePath), entry.sha256, entry.path);
    if (entry.path.endsWith('.js')) {
      assert.doesNotThrow(() => new Function(fs.readFileSync(filePath, 'utf8')), entry.path);
    }
  }

  for (const forbidden of contract.forbiddenArtifactPaths) {
    const relative = forbidden.replace(/\/\*\*$/, '');
    assert.equal(fs.existsSync(path.join(outputRoot, ...relative.split('/'))), false, relative);
  }
  assert.equal(fs.existsSync(path.join(outputRoot, 'utils', 'invoice-menu-config.js')), false);
  const stagedSource = manifest.files
    .filter((item) => /\.(?:js|json|wxml|wxss)$/.test(item.path))
    .map((item) => fs.readFileSync(path.join(outputRoot, ...item.path.split('/')), 'utf8'))
    .join('\n');
  const stagedTemplateSource = fs.readFileSync(
    path.join(outputRoot, 'utils', 'invoice-sample-template-config.js'),
    'utf8'
  );
  const stagedCoordinateContractSource = fs.readFileSync(
    path.join(outputRoot, 'utils', 'generated-sample-coordinate-contract.js'),
    'utf8'
  );
  assert.doesNotMatch(stagedCoordinateContractSource, /require\([^)]*\.json/);
  assert.equal(fs.existsSync(path.join(outputRoot, 'utils', 'generated-sample-coordinate-overrides.js')), true);
  const remoteSampleAssets = [...stagedTemplateSource.matchAll(
    /https:\/\/invoice\.example\.cn\/assets\/invoice-samples\/generated\/[a-z0-9][a-z0-9._-]*\.png/g
  )].map((match) => match[0]);
  assert.equal(new Set(remoteSampleAssets).size, 33);
  assert.doesNotMatch(stagedTemplateSource, /(['"])\/assets\/invoice-samples\/generated\//);
  assert.equal(manifest.files.some((item) => /invoice-samples\/.*\.png$/i.test(item.path)), false);
  assert.equal(manifest.files.some((item) => /(?:^|\/)research(?:\/|$)/i.test(item.path)), false);
  assert.doesNotMatch(stagedSource, /LOCAL_DEMO_|\/v1\/batches\/demo|\/v1\/invoice-files|red-letter-request/);
  assert.doesNotMatch(stagedSource, /api\.local\.generated|api\.env\.generated|invoice_api_base_url|invoice_api_offline_mode/i);
  assert.doesNotMatch(stagedSource, /legacyAccountId|deviceId/);
  assert.doesNotMatch(stagedSource, /\bOCR\b|VisionKit|createVKSession|runOCRAction|invoice-ocr|license-ocr|ocr-controller/i);
  assert.doesNotMatch(stagedSource, /fallbackReason|shouldFallbackToVisionKit/);
  assert.doesNotMatch(stagedSource, /agent_candidate|agent_reviewed_candidate|legacy_percent/);
  assert.doesNotMatch(stagedSource, /正式票号|正式发票文件|正式文件|送达中控台|进入中控台|formalInvoice/);
  assert.doesNotMatch(stagedSource, /支付功能|完成支付|微信支付|套餐购买|退款|PAYMENT_REQUIRED/);
  assert.doesNotMatch(stagedSource, /红冲|red_letter|red-letter/);
  assert.doesNotMatch(stagedSource, /发票库存|税务申报|invoice-inventory|tax-reporting/);
  assert.doesNotMatch(stagedSource, /ready_to_issue|issue_failed|status\s*===\s*['"]issued['"]/);
  assert.doesNotMatch(stagedSource, /\{\{sampleOnly \?/);
  for (const forbiddenRuntimeModule of [
    'services/payment-service.js',
    'services/invoice-inventory-service.js',
    'services/tax-reporting-service.js',
    'services/notification-service.js',
    'services/invoice-ocr-service.js',
    'services/invoice-ocr-parser.js',
    'services/license-ocr-service.js',
    'pages/invoice/ocr-controller.js'
  ]) {
    assert.equal(fs.existsSync(path.join(outputRoot, ...forbiddenRuntimeModule.split('/'))), false, forbiddenRuntimeModule);
  }

  const forbiddenConfig = path.join(outputRoot, 'config', 'api.local.generated.js');
  fs.writeFileSync(forbiddenConfig, 'module.exports = {};\n', 'utf8');
  assert.throws(
    () => auditPackage({ inputRoot: outputRoot }),
    (error) => error && error.code === 'MINIPROGRAM_FORBIDDEN_ARTIFACT'
  );
  fs.rmSync(forbiddenConfig);

  const forbiddenRouteFile = path.join(outputRoot, 'services', 'forbidden-route.js');
  fs.writeFileSync(forbiddenRouteFile, "const path = `/v1/payments/orders/${orderId}`;\n", 'utf8');
  assert.throws(
    () => auditPackage({ inputRoot: outputRoot }),
    (error) => error && error.code === 'MINIPROGRAM_ROUTE_NOT_ALLOWED'
  );
  fs.rmSync(forbiddenRouteFile);

  const forbiddenSemanticFile = path.join(outputRoot, 'services', 'forbidden-semantic.js');
  fs.writeFileSync(forbiddenSemanticFile, "const runtime = 'VisionKit';\n", 'utf8');
  assert.throws(
    () => auditPackage({ inputRoot: outputRoot }),
    (error) => error && error.code === 'MINIPROGRAM_FORBIDDEN_CONTENT'
  );
  fs.rmSync(forbiddenSemanticFile);

  const apiFile = path.join(outputRoot, 'config', 'api.js');
  const originalApiSource = fs.readFileSync(apiFile, 'utf8');
  fs.appendFileSync(apiFile, '\n// runtime override\n', 'utf8');
  assert.throws(
    () => auditPackage({ inputRoot: outputRoot }),
    (error) => error && error.code === 'MINIPROGRAM_API_NOT_PRODUCTION_LOCKED'
  );
  fs.writeFileSync(apiFile, originalApiSource, 'utf8');

  const projectFile = path.join(outputRoot, 'project.config.json');
  const originalProjectSource = fs.readFileSync(projectFile, 'utf8');
  const unsafeProject = JSON.parse(originalProjectSource);
  unsafeProject.setting.urlCheck = false;
  fs.writeFileSync(projectFile, `${JSON.stringify(unsafeProject, null, 2)}\n`, 'utf8');
  assert.throws(
    () => auditPackage({ inputRoot: outputRoot }),
    (error) => error && error.code === 'MINIPROGRAM_PROJECT_CONFIG_NOT_PRODUCTION_SAFE'
  );
  fs.writeFileSync(projectFile, originalProjectSource, 'utf8');

  fs.appendFileSync(path.join(outputRoot, 'app.wxss'), '\n/* tampered */\n', 'utf8');
  assert.throws(
    () => auditPackage({ inputRoot: outputRoot }),
    (error) => error && error.code === 'MINIPROGRAM_MANIFEST_FILE_HASH_MISMATCH'
  );
} finally {
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}

console.log('miniprogram sample-only package test passed');
