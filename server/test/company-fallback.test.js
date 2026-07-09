const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-demo-fallback-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'qcc';
process.env.QCC_APP_KEY = '';
process.env.QCC_SECRET_KEY = '';
process.env.DAILY_LIMIT = '2';

const { createServer } = require('../src/server');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await request(baseUrl, '/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'fallback_device_12345678',
        legacyAccountId: 'fallback_account'
      })
    });
    assert.equal(login.response.status, 200);
    const headers = {
      Authorization: `Bearer ${login.data.token}`,
      'Content-Type': 'application/json'
    };

    const result = await request(
      baseUrl,
      '/v1/companies/search?keyword=%E8%93%9D%E9%B2%B8%E8%B4%A2%E7%A8%8E',
      { headers }
    );
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.source, 'fallback');
    assert.equal(result.data.fallbackReason, 'QCC_ERROR');
    assert.doesNotMatch(result.data.fallbackReasonMessage, /QCC_ERROR/);
    assert.match(result.data.fallbackReasonMessage, /企业查询服务暂时不可用/);
    assert.match(result.data.fallbackReasonMessage, /本次不扣企查查额度/);
    assert.equal(result.data.quota.qccCalls, 0);
    assert.ok(result.data.results.some((company) => company.name.includes('蓝鲸财税')));

    const second = await request(
      baseUrl,
      '/v1/companies/search?keyword=%E8%93%9D%E9%B2%B8%E8%B4%A2%E7%A8%8E',
      { headers }
    );
    assert.equal(second.response.status, 200);
    assert.equal(second.data.source, 'history');
    assert.equal(second.data.quota.qccCalls, 0);

    console.log('企业查询兜底测试通过：企查查不可用时返回本地候选且不扣额度。');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
