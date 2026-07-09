'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { contract, contractSha256, matchingRoute } = require('../src/sample-only-surface');

assert.equal(contract.schemaVersion, 1);
assert.equal(contract.productMode, 'sample_only');
assert.match(contractSha256, /^[a-f0-9]{64}$/);
assert.equal(
  contractSha256,
  crypto.createHash('sha256')
    .update(fs.readFileSync(path.resolve(__dirname, '..', 'sample-only-surface-contract.json')))
    .digest('hex')
);
assert.equal(new Set(contract.miniProgramPages).size, contract.miniProgramPages.length);
assert.ok(matchingRoute('POST', '/v1/invoice-requests'));
assert.ok(matchingRoute('PATCH', '/v1/invoice-requests/r-1/sample') === undefined);
assert.ok(matchingRoute('PATCH', '/issuer/api/requests/r-1/sample'));
assert.ok(matchingRoute('GET', '/issuer/assets/index.js'));
assert.equal(matchingRoute('GET', '/assets/invoice-samples/generated/digital-normal.png')?.hostClass, 'shared');
assert.equal(matchingRoute('POST', '/v1/batches/demo'), undefined);
assert.equal(matchingRoute('POST', '/v1/invoice-requests/r-1/red-letter-request'), undefined);
assert.equal(matchingRoute('POST', '/agent/api/jobs/claim'), undefined);
assert.equal(matchingRoute('GET', '/issuer/events'), undefined);
assert.equal(matchingRoute('POST', '/issuer/api/issue-jobs/job-1/manual-complete'), undefined);

const enforcement = spawnSync(process.execPath, ['-e', `
  const assert = require('node:assert/strict');
  const { assertProductionSampleOnlySurface } = require('./src/sample-only-surface');
  const request = (method, host, headers = {}) => ({ method, headers: { host, ...headers } });
  const url = (pathname) => new URL(pathname, 'https://api.sample.example.cn');
  assert.doesNotThrow(() => assertProductionSampleOnlySurface(request('POST', 'api.sample.example.cn'), url('/v1/auth/login')));
  assert.doesNotThrow(() => assertProductionSampleOnlySurface(request('POST', 'admin.sample.example.cn', {
    origin: 'https://admin.sample.example.cn'
  }), url('/admin/auth/login')));
  assert.doesNotThrow(() => assertProductionSampleOnlySurface(request('GET', 'admin.sample.example.cn'), url('/readyz')));
  assert.doesNotThrow(() => assertProductionSampleOnlySurface(request('GET', 'api.sample.example.cn'), url('/assets/invoice-samples/generated/digital-normal.png')));
  assert.doesNotThrow(() => assertProductionSampleOnlySurface(request('GET', 'admin.sample.example.cn'), url('/assets/invoice-samples/generated/digital-normal.png')));
  assert.throws(
    () => assertProductionSampleOnlySurface(request('POST', 'api.sample.example.cn', {
      'x-forwarded-host': 'admin.sample.example.cn'
    }), url('/admin/auth/login')),
    (error) => error.code === 'HOST_SURFACE_FORBIDDEN'
  );
  assert.throws(
    () => assertProductionSampleOnlySurface(request('GET', 'api.sample.example.cn'), url('/issuer')),
    (error) => error.code === 'HOST_SURFACE_FORBIDDEN'
  );
  for (const origin of ['', 'null', 'https://evil.sample.example.cn', 'https://admin.sample.example.cn.evil.test']) {
    assert.throws(
      () => assertProductionSampleOnlySurface(request('POST', 'admin.sample.example.cn', { origin }), url('/admin/auth/login')),
      (error) => error.code === 'CSRF_ORIGIN_INVALID'
    );
  }
  assert.throws(
    () => assertProductionSampleOnlySurface(request('POST', 'api.sample.example.cn'), url('/v1/payments/orders')),
    (error) => error.code === 'PRODUCT_SAMPLE_ONLY'
  );
  assert.throws(
    () => assertProductionSampleOnlySurface(request('OPTIONS', 'api.sample.example.cn', {
      'access-control-request-method': 'POST'
    }), url('/v1/payments/orders')),
    (error) => error.code === 'PRODUCT_SAMPLE_ONLY'
  );
`], {
  cwd: path.resolve(__dirname, '..'),
  env: {
    ...process.env,
    NODE_ENV: 'production',
    PRODUCT_MODE: 'sample_only',
    PUBLIC_API_HOST: 'api.sample.example.cn',
    ADMIN_HOST: 'admin.sample.example.cn'
  },
  encoding: 'utf8'
});
assert.equal(enforcement.status, 0, enforcement.stderr || enforcement.stdout);

const legacyAssetEnforcement = spawnSync(process.execPath, ['-e', `
  (async () => {
    const { createServer } = require('./src/server');
    const server = createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const generated = await fetch(origin + '/assets/invoice-samples/generated/digital-normal.png');
    const official = await fetch(origin + '/assets/invoice-samples/official/digital-normal.png');
    const response = await fetch(origin + '/assets/invoice-samples/rail.png');
    await new Promise((resolve) => server.close(resolve));
    if (generated.status !== 200) throw new Error('generated sample asset was not reachable: ' + generated.status);
    if (official.status !== 404) throw new Error('official sample asset unexpectedly entered generated runtime: ' + official.status);
    if (response.status !== 404) throw new Error('legacy sample asset was reachable: ' + response.status);
  })().catch((error) => { console.error(error); process.exit(1); });
`], {
  cwd: path.resolve(__dirname, '..'),
  env: {
    ...process.env,
    NODE_ENV: 'development',
    BUILD_CHANNEL: 'production_sample_only',
    PRODUCT_MODE: 'sample_only',
    PUBLIC_API_HOST: '127.0.0.1',
    ADMIN_HOST: '127.0.0.1'
  },
  encoding: 'utf8'
});
assert.equal(legacyAssetEnforcement.status, 0, legacyAssetEnforcement.stderr || legacyAssetEnforcement.stdout);

console.log('sample-only 生产面合同测试通过');
