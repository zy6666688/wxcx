'use strict';

const assert = require('node:assert/strict');
const config = require('../src/config');
const { probeObjectStorageAccess } = require('../src/file-storage-service');
const { probeClamAvAccess } = require('../src/file-scan-service');
const { cachedRuntimeDependencyProbe } = require('../src/production-readiness-service');

async function main() {
  const original = {
    fileStorageProvider: config.fileStorageProvider,
    s3Endpoint: config.s3Endpoint,
    s3Bucket: config.s3Bucket,
    s3AccessKeyId: config.s3AccessKeyId,
    s3SecretAccessKey: config.s3SecretAccessKey,
    s3Region: config.s3Region,
    s3ForcePathStyle: config.s3ForcePathStyle,
    clamAvUrl: config.clamAvUrl,
    clamAvTimeoutMs: config.clamAvTimeoutMs,
    fetch: global.fetch
  };

  try {
    Object.assign(config, {
      fileStorageProvider: 's3',
      s3Endpoint: 'https://cos.ap-shanghai.myqcloud.com',
      s3Bucket: 'sample-only-runtime-probe',
      s3AccessKeyId: 'probe-access-key',
      s3SecretAccessKey: 'probe-secret-key',
      s3Region: 'ap-shanghai',
      s3ForcePathStyle: false
    });
    const cos = await probeObjectStorageAccess({
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'
      })
    });
    assert.equal(cos.ok, true);
    const fakeCos = await probeObjectStorageAccess({
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<html>not cos</html>' })
    });
    assert.equal(fakeCos.ok, false);

    config.clamAvUrl = 'https://clamav.internal.example/scan';
    config.clamAvTimeoutMs = 2500;
    global.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ clean: true })
    });
    assert.equal((await probeClamAvAccess()).ok, true);
    global.fetch = async () => ({
      ok: false,
      status: 422,
      text: async () => JSON.stringify({ clean: false, status: 'infected' })
    });
    const rejected = await probeClamAvAccess();
    assert.equal(rejected.ok, false);
    assert.equal(rejected.code, 'FILE_SCAN_REJECTED');

    let calls = 0;
    const cacheKey = `runtime-probe-test-${Date.now()}`;
    const first = await cachedRuntimeDependencyProbe(cacheKey, async () => ({ ok: true, calls: ++calls }));
    const second = await cachedRuntimeDependencyProbe(cacheKey, async () => ({ ok: false, calls: ++calls }));
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(calls, 1);
  } finally {
    global.fetch = original.fetch;
    Object.assign(config, original);
    delete config.fetch;
  }

  console.log('runtime COS and ClamAV readiness probes passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
