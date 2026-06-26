const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-quota-test-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.DAILY_LIMIT = '2';

const {
  consumeQccQuota,
  getQuota,
  releaseQccQuota
} = require('../src/account-service');

async function run() {
  const accountId = 'quota_rollback_test';
  try {
    const reserved = await consumeQccQuota(accountId);
    assert.equal(reserved.qccCalls, 1);
    assert.equal(reserved.remaining, 1);

    const released = await releaseQccQuota(accountId);
    assert.equal(released.qccCalls, 0);
    assert.equal(released.remaining, 2);

    await releaseQccQuota(accountId);
    const quota = await getQuota(accountId);
    assert.equal(quota.qccCalls, 0);
    assert.equal(quota.remaining, 2);

    console.log('企查查额度回滚测试通过：失败请求不扣额度，重复回滚不会产生负数。');
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
