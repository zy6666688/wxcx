const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-auth-tenant-boundary-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.STORAGE_BACKEND = 'json';
process.env.AUTH_MODE = 'wechat';
process.env.WECHAT_APP_ID = 'test-wechat-app-id';
process.env.WECHAT_APP_SECRET = 'test-wechat-app-secret';

async function verifyMiniprogramSessionBoundary() {
  const session = {
    token: 'formal-wechat-session-token',
    expiresAt: Date.now() + 60 * 60 * 1000,
    account: {
      accountId: 'acct_formal_wechat_user',
      tenantId: 'tenant_formal_wechat_user'
    }
  };
  let loginCalled = false;
  global.wx = {
    getStorageSync(key) {
      if (key === 'invoice_session_v1') return session;
      if (key === 'invoice_api_offline_mode') return false;
      return '';
    },
    setStorageSync() {},
    removeStorageSync() {},
    login() {
      loginCalled = true;
      throw new Error('valid stored session must not trigger wx.login');
    }
  };

  const accountService = require('../../services/account-service');
  const authService = require('../../services/auth-service');
  assert.equal(accountService.getLegacyAccountId(), '');
  assert.equal(await authService.ensureSession(), session);
  assert.equal(loginCalled, false);
  delete global.wx;
}

async function request(baseUrl, pathname, input) {
  const response = await nativeFetch(`${baseUrl}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input)
  });
  return { response, data: await response.json() };
}

const nativeFetch = global.fetch;

async function run() {
  await verifyMiniprogramSessionBoundary();

  global.fetch = async (resource, options) => {
    const target = new URL(String(resource));
    if (target.hostname === 'api.weixin.qq.com') {
      const code = target.searchParams.get('js_code');
      return new Response(JSON.stringify({
        openid: `openid_${code}`,
        unionid: `unionid_${code}`,
        session_key: `session_${code}`
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return nativeFetch(resource, options);
  };

  const { createServer } = require('../src/server');
  const { readStore } = require('../src/store');
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const oldClientPayload = {
      deviceId: 'same_legacy_device_12345678',
      legacyAccountId: 'demo_shared_pilot'
    };
    const first = await request(baseUrl, '/v1/auth/login', { code: 'first-code', ...oldClientPayload });
    const second = await request(baseUrl, '/v1/auth/login', { code: 'second-code', ...oldClientPayload });
    const firstAgain = await request(baseUrl, '/v1/auth/login', { code: 'first-code', ...oldClientPayload });
    const [parallelFirst, parallelSecond] = await Promise.all([
      request(baseUrl, '/v1/auth/login', { code: 'parallel-code', ...oldClientPayload }),
      request(baseUrl, '/v1/auth/login', { code: 'parallel-code', ...oldClientPayload })
    ]);

    assert.equal(first.response.status, 200, JSON.stringify(first.data));
    assert.equal(second.response.status, 200, JSON.stringify(second.data));
    assert.equal(firstAgain.response.status, 200, JSON.stringify(firstAgain.data));
    assert.notEqual(first.data.account.accountId, second.data.account.accountId);
    assert.notEqual(first.data.account.tenantId, second.data.account.tenantId);
    assert.notEqual(first.data.account.tenantId, 'default');
    assert.notEqual(second.data.account.tenantId, 'default');
    assert.equal(firstAgain.data.account.accountId, first.data.account.accountId);
    assert.equal(firstAgain.data.account.tenantId, first.data.account.tenantId);
    assert.equal(parallelFirst.response.status, 200, JSON.stringify(parallelFirst.data));
    assert.equal(parallelSecond.response.status, 200, JSON.stringify(parallelSecond.data));
    assert.equal(parallelFirst.data.account.accountId, parallelSecond.data.account.accountId);
    assert.equal(parallelFirst.data.account.tenantId, parallelSecond.data.account.tenantId);

    const store = await readStore();
    assert.equal(Object.keys(store.users).length, 3);
    for (const loginResult of [first, second, parallelFirst]) {
      const member = store.tenantMembers.find((item) => (
        item.tenantId === loginResult.data.account.tenantId
        && item.accountId === loginResult.data.account.accountId
      ));
      assert.ok(member);
      assert.ok(store.memberRoles.some((item) => (
        item.memberId === member.id
        && item.roleId === `${loginResult.data.account.tenantId}:tenant_owner`
      )));
    }
    assert.equal(store.tenantMembers.filter((item) => (
      item.tenantId === parallelFirst.data.account.tenantId
      && item.accountId === parallelFirst.data.account.accountId
    )).length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    global.fetch = nativeFetch;
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }

  console.log('auth tenant boundary test passed');
}

run().catch((error) => {
  global.fetch = nativeFetch;
  console.error(error);
  process.exitCode = 1;
});
