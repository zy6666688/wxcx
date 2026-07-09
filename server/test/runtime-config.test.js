'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { normalizeImageDigest, runtimeImageDigest, validateRuntimeConfig } = require('../src/runtime-config');
const { schemaStartupMode } = require('../src/db/postgres-store');

assert.equal(schemaStartupMode('development'), 'migrate');
assert.equal(schemaStartupMode('test'), 'migrate');
assert.equal(schemaStartupMode('production'), 'verify');

assert.equal(normalizeImageDigest('a'.repeat(64)), `sha256:${'a'.repeat(64)}`);
assert.equal(normalizeImageDigest(`sha256:${'B'.repeat(64)}`), `sha256:${'b'.repeat(64)}`);
assert.equal(normalizeImageDigest('latest'), '');
assert.equal(runtimeImageDigest({ APP_IMAGE_DIGEST: `sha256:${'c'.repeat(64)}` }), `sha256:${'c'.repeat(64)}`);
assert.equal(runtimeImageDigest({ RELEASE_IMAGE_DIGEST: `sha256:${'d'.repeat(64)}` }), `sha256:${'d'.repeat(64)}`);
assert.equal(
  runtimeImageDigest({
    RELEASE_IMAGE_DIGEST: `sha256:${'e'.repeat(64)}`,
    APP_IMAGE_DIGEST: `sha256:${'f'.repeat(64)}`
  }),
  `sha256:${'e'.repeat(64)}`
);

const immutableSampleBuild = spawnSync(
  process.execPath,
  ['-e', `const r=require(${JSON.stringify(path.join(__dirname, '..', 'src', 'runtime-config.js'))}).validateRuntimeConfig();console.log(JSON.stringify(r))`],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'development',
      BUILD_CHANNEL: 'production_sample_only',
      PRODUCT_MODE: 'sample_only'
    }
  }
);
assert.equal(immutableSampleBuild.status, 0);
assert.ok(JSON.parse(immutableSampleBuild.stdout).errors.some((error) => error.includes('NODE_ENV=production')));

const demo = validateRuntimeConfig();
assert.equal(demo.ok, true);
assert.equal(demo.modes.product, 'full');
assert.equal(demo.modes.auth, 'demo');
assert.equal(demo.demoAdminKeyAllowed, true);
assert.ok(demo.warnings.some((message) => message.includes('Demo 管理员密钥')));

const configPath = path.join(__dirname, '..', 'src', 'runtime-config.js');
const child = spawnSync(
  process.execPath,
  ['-e', `const r=require(${JSON.stringify(configPath)}).validateRuntimeConfig();console.log(JSON.stringify(r))`],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      AUTH_MODE: 'wechat',
      PAYMENT_MODE: 'wechat',
      COMPANY_PROVIDER: 'qcc',
      OCR_PROVIDER: 'remote',
      ADMIN_KEY: 'demo-admin-key',
      WECHAT_APP_ID: '',
      WECHAT_APP_SECRET: '',
      QCC_APP_KEY: '',
      QCC_SECRET_KEY: '',
      OCR_ENDPOINT: 'http://example.com/ocr',
      OCR_API_KEY: '',
      WECHAT_PAY_NOTIFY_URL: 'http://example.com/notify'
    }
  }
);

assert.equal(child.status, 0);
const production = JSON.parse(child.stdout.trim());
assert.equal(production.ok, false);
assert.equal(production.demoAdminKeyAllowed, true);
assert.ok(production.errors.some((message) => message.includes('微信登录配置缺失')));
assert.ok(production.errors.some((message) => message.includes('企查查配置缺失')));
assert.ok(production.errors.some((message) => message.includes('OCR_ENDPOINT 必须使用 HTTPS')));
assert.ok(production.errors.some((message) => message.includes('正式模式不能继续使用默认 ADMIN_KEY')));

const localOcr = spawnSync(
  process.execPath,
  ['-e', `const r=require(${JSON.stringify(configPath)}).validateRuntimeConfig();console.log(JSON.stringify(r))`],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      ADMIN_KEY: 'local-ocr-test-admin-key',
      OCR_PROVIDER: 'remote',
      OCR_ENDPOINT: 'http://127.0.0.1:8791/ocr',
      OCR_API_KEY: 'local-paddleocr-dev-key'
    }
  }
);
assert.equal(localOcr.status, 0);
const localOcrResult = JSON.parse(localOcr.stdout.trim());
assert.equal(localOcrResult.ok, true);
assert.ok(!localOcrResult.errors.some((message) => message.includes('OCR_ENDPOINT 必须使用 HTTPS')));

const appConfigPath = path.join(__dirname, '..', 'src', 'config.js');
const productionConfig = spawnSync(
  process.execPath,
  ['-e', `const c=require(${JSON.stringify(appConfigPath)});const r=require(${JSON.stringify(configPath)}).validateRuntimeConfig();console.log(JSON.stringify({adminKey:c.adminKey,nodeEnv:c.nodeEnv,demoAdminKeyAllowed:r.demoAdminKeyAllowed}))`],
  {
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production', ADMIN_KEY: '' }
  }
);
assert.equal(productionConfig.status, 0);
assert.deepEqual(JSON.parse(productionConfig.stdout.trim()), { adminKey: '', nodeEnv: 'production', demoAdminKeyAllowed: false });

const invalidCloudRun = spawnSync(
  process.execPath,
  ['-e', `const r=require(${JSON.stringify(configPath)}).validateRuntimeConfig();console.log(JSON.stringify(r))`],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      BUILD_CHANNEL: 'full',
      DEPLOYMENT_TARGET: 'wechat_cloudrun',
      PRODUCT_MODE: 'sample_only',
      PAYMENT_MODE: 'disabled',
      COMPANY_PROVIDER: 'disabled',
      OCR_PROVIDER: 'disabled',
      HOST: '127.0.0.1',
      PORT: '3000',
      S3_ENDPOINT: 'http://cos.example.test',
      CLAMAV_URL: 'http://clamav:3310',
      LOG_TO_FILE: '1'
    }
  }
);
assert.equal(invalidCloudRun.status, 0);
const invalidCloudRunResult = JSON.parse(invalidCloudRun.stdout.trim());
assert.equal(invalidCloudRunResult.modes.deployment, 'wechat_cloudrun');
[
  'OFFICIAL_SAMPLE_MANIFEST_FILE',
  '正式微信生产配置证据未通过',
  'HOST=0.0.0.0 且 PORT=8787',
  'ap-shanghai',
  'CLAMAV_URL 使用外部 HTTPS',
  'LOG_TO_FILE=0'
].forEach((message) => {
  assert.ok(invalidCloudRunResult.errors.some((error) => error.includes(message)), message);
});

const forbiddenSampleSelfHosted = spawnSync(
  process.execPath,
  ['-e', `const r=require(${JSON.stringify(configPath)}).validateRuntimeConfig();console.log(JSON.stringify(r))`],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DEPLOYMENT_TARGET: 'self_hosted',
      PRODUCT_MODE: 'sample_only',
      PAYMENT_MODE: 'disabled',
      COMPANY_PROVIDER: 'disabled',
      OCR_PROVIDER: 'disabled'
    }
  }
);
assert.equal(forbiddenSampleSelfHosted.status, 0);
assert.ok(JSON.parse(forbiddenSampleSelfHosted.stdout.trim()).errors.some((error) => (
  error.includes('DEPLOYMENT_TARGET=wechat_cloudrun')
)));

const missingSampleBundleAnchor = spawnSync(
  process.execPath,
  ['-e', `const r=require(${JSON.stringify(configPath)}).validateRuntimeConfig();console.log(JSON.stringify(r))`],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PRODUCT_MODE: 'sample_only',
      PAYMENT_MODE: 'disabled',
      RPA_MODE: 'precheck_only',
      REAL_TAX_SUBMIT_ENABLED: '0',
      VM_PROVISION_ENABLED: '0',
      TAX_CONTROL_REPORT_ENABLED: '0',
      COMPANY_PROVIDER: 'disabled',
      OCR_PROVIDER: 'disabled',
      OFFICIAL_SAMPLE_MANIFEST_FILE: path.join(__dirname, 'fixtures', 'official-templates', 'manifest.json'),
      OFFICIAL_SAMPLE_BUNDLE_SHA256: ''
    }
  }
);
assert.equal(missingSampleBundleAnchor.status, 0);
const missingSampleBundleAnchorResult = JSON.parse(missingSampleBundleAnchor.stdout.trim());
assert.ok(missingSampleBundleAnchorResult.errors.some((error) => (
  error.includes('OFFICIAL_SAMPLE_BUNDLE_SHA256')
)));

const forbiddenProductionDataFile = spawnSync(
  process.execPath,
  ['-e', `const r=require(${JSON.stringify(configPath)}).validateRuntimeConfig();console.log(JSON.stringify(r))`],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PRODUCT_MODE: 'sample_only',
      PAYMENT_MODE: 'disabled',
      COMPANY_PROVIDER: 'disabled',
      OCR_PROVIDER: 'disabled',
      STORAGE_BACKEND: 'postgres',
      DATA_FILE: '/legacy/store.json',
      APP_IMAGE_DIGEST: 'latest'
    }
  }
);
assert.equal(forbiddenProductionDataFile.status, 0);
const forbiddenProductionDataFileResult = JSON.parse(forbiddenProductionDataFile.stdout.trim());
assert.ok(forbiddenProductionDataFileResult.errors.some((error) => error.includes('DATA_FILE')));
assert.ok(forbiddenProductionDataFileResult.errors.some((error) => error.includes('digest')));
assert.equal(forbiddenProductionDataFileResult.storage.legacyDataFileConfigured, true);

const invalidSampleProductionSurface = spawnSync(
  process.execPath,
  ['-e', `const r=require(${JSON.stringify(configPath)}).validateRuntimeConfig();console.log(JSON.stringify(r))`],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PRODUCT_MODE: 'sample_only',
      BUILD_CHANNEL: 'full',
      PAYMENT_MODE: 'disabled',
      COMPANY_PROVIDER: 'disabled',
      OCR_PROVIDER: 'disabled',
      PUBLIC_API_HOST: 'same.example.cn',
      ADMIN_HOST: 'same.example.cn'
    }
  }
);
assert.equal(invalidSampleProductionSurface.status, 0);
const invalidSampleProductionSurfaceResult = JSON.parse(invalidSampleProductionSurface.stdout.trim());
assert.ok(invalidSampleProductionSurfaceResult.errors.some((error) => error.includes('BUILD_CHANNEL=production_sample_only')));
assert.ok(invalidSampleProductionSurfaceResult.errors.some((error) => error.includes('独立域名')));

const serverPath = path.join(__dirname, '..', 'src', 'server.js');
const blockedProductionServer = spawnSync(
  process.execPath,
  ['-e', `try{require(${JSON.stringify(serverPath)}).createServer();console.log(JSON.stringify({ok:true}))}catch(error){console.log(JSON.stringify({ok:false,message:error.message}))}`],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      BUILD_CHANNEL: 'full',
      PRODUCT_MODE: 'sample_only',
      PAYMENT_MODE: 'disabled',
      COMPANY_PROVIDER: 'disabled',
      OCR_PROVIDER: 'disabled',
      STORAGE_BACKEND: 'postgres',
      DATA_FILE: '/legacy/store.json',
      ADMIN_KEY: ''
    }
  }
);
assert.equal(blockedProductionServer.status, 0, blockedProductionServer.stderr);
const blockedProductionServerResult = JSON.parse(blockedProductionServer.stdout.trim());
assert.equal(blockedProductionServerResult.ok, false);
assert.ok(blockedProductionServerResult.message.includes('DATA_FILE'));

const failedHealth = spawnSync(
  process.execPath,
  ['-e', `(async()=>{const s=require(${JSON.stringify(serverPath)}).createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+s.address().port;const out={};for(const p of ['/healthz','/readyz','/health']){const r=await fetch(base+p);out[p]={status:r.status,body:await r.json()}}await new Promise(r=>s.close(r));console.log('HEALTH_RESULT='+JSON.stringify(out))})().catch(e=>{console.error(e);process.exit(1)})`],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'development',
      BUILD_CHANNEL: 'full',
      PRODUCT_MODE: 'invalid',
      STORAGE_BACKEND: 'postgres',
      DATABASE_URL: '',
      REDIS_URL: ''
    }
  }
);
assert.equal(failedHealth.status, 0, failedHealth.stderr);
const healthLine = failedHealth.stdout.split(/\r?\n/).find((line) => line.startsWith('HEALTH_RESULT='));
const failedHealthResult = JSON.parse(healthLine.slice('HEALTH_RESULT='.length));
assert.equal(failedHealthResult['/healthz'].status, 200);
assert.deepEqual(failedHealthResult['/healthz'].body, { ok: true, probe: 'liveness' });
for (const endpoint of ['/readyz', '/health']) {
  assert.equal(failedHealthResult[endpoint].status, 503, endpoint);
  assert.equal(failedHealthResult[endpoint].body.ok, false, endpoint);
}
assert.deepEqual(failedHealthResult['/readyz'].body, { ok: false, probe: 'readiness' });
assert.deepEqual(failedHealthResult['/health'].body, {
  ok: false,
  probe: 'readiness',
  modes: { product: 'unknown' }
});

console.log('运行配置测试通过：Demo 可启动，正式模式缺失配置会被阻断。');
