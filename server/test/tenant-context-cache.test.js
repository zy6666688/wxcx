const assert = require('node:assert/strict');
const cache = require('../../services/tenant-context-cache');

(async () => {
  cache.invalidate();
  let calls = 0;
  const loader = async () => {
    calls += 1;
    return { calls };
  };
  const [first, second] = await Promise.all([
    cache.load('onboarding', loader),
    cache.load('onboarding', loader)
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(first, second);
  assert.equal((await cache.load('onboarding', loader)).calls, 1);
  assert.equal((await cache.load('onboarding', loader, { forceRefresh: true })).calls, 2);
  cache.markHidden(1000);
  cache.resume(22000);
  assert.equal((await cache.load('onboarding', loader)).calls, 3);
  console.log('tenant context cache tests passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
