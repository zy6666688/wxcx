const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-issuer-test-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';
process.env.ISSUER_MODE = 'mock';

const { createServer } = require('../src/server');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function login(baseUrl) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId: 'issuer_mock_device_12345678',
      legacyAccountId: 'issuer_mock_account'
    })
  });
  assert.equal(result.response.status, 200);
  return {
    Authorization: `Bearer ${result.data.token}`,
    'Content-Type': 'application/json'
  };
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const headers = await login(baseUrl);
    const created = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        invoiceType: '增值税电子普通发票',
        includeTax: true,
        buyer: {
          companyName: '自动开票测试客户有限公司',
          taxNumber: '91320594MA21ABCD04'
        },
        seller: {
          companyName: '测试销售方有限公司',
          taxNumber: '91320594MA21EFGH03'
        },
        items: [{
          name: '*现代服务*接口测试服务费',
          unit: '项',
          quantity: 1,
          unitPrice: 106,
          taxRate: '6%',
          amountWithoutTax: '100.00',
          taxAmount: '6.00',
          amount: '106.00'
        }],
        totalWithoutTax: '100.00',
        totalTax: '6.00',
        totalAmount: '106.00',
        buyerMeta: {
          headerType: 'company',
          verified: true,
          selectedCompanyId: '91320594MA21ABCD04',
          sourceLabel: '测试企业查询',
          matchStatus: '已选择：自动开票测试客户有限公司',
          verifiedAt: '2026-06-17T00:00:00.000Z'
        }
      })
    });
    assert.equal(created.response.status, 201);
    const requestId = created.data.request.id;

    const notReady = await request(
      baseUrl,
      `/issuer/api/requests/${requestId}/provider-submit`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: '接口测试员' })
      }
    );
    assert.equal(notReady.response.status, 409);
    assert.equal(notReady.data.code, 'ISSUER_STATUS_NOT_READY');
    assert.match(notReady.data.displayMessage, /^ISSUER_STATUS_NOT_READY：/);

    const reviewBlocked = await request(baseUrl, `/issuer/api/requests/${requestId}`, {
      method: 'PATCH',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operator: '接口测试员',
        action: 'status_changed',
        status: 'ready_to_issue'
      })
    });
    assert.equal(reviewBlocked.response.status, 409);
    assert.equal(reviewBlocked.data.code, 'COMPLIANCE_REVIEW_REQUIRED');

    const approved = await request(baseUrl, `/issuer/api/compliance/reviews/${requestId}/approve`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '会计复核员' })
    });
    assert.equal(approved.response.status, 200);

    const ready = await request(baseUrl, `/issuer/api/requests/${requestId}`, {
      method: 'PATCH',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operator: '接口测试员',
        action: 'status_changed',
        status: 'ready_to_issue'
      })
    });
    assert.equal(ready.response.status, 200);
    assert.equal(ready.data.request.status, 'ready_to_issue');

    const submitted = await request(
      baseUrl,
      `/issuer/api/requests/${requestId}/provider-submit`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: '接口测试员' })
      }
    );
    assert.equal(submitted.response.status, 200, JSON.stringify(submitted.data));
    assert.equal(submitted.data.request.status, 'issued');
    assert.equal(submitted.data.request.issuerProvider.status, 'issued');
    assert.match(submitted.data.request.formalInvoiceNumber, /^MOCK/);
    assert.ok(submitted.data.request.formalInvoiceUrl);

    const messages = await request(baseUrl, '/v1/messages', { headers });
    assert.equal(messages.response.status, 200);
    assert.equal(messages.data.messages[0].title, '发票已开具');

    const duplicate = await request(
      baseUrl,
      `/issuer/api/requests/${requestId}/provider-submit`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: '接口测试员' })
      }
    );
    assert.equal(duplicate.response.status, 409);
    assert.equal(duplicate.data.code, 'ISSUER_ALREADY_ISSUED');

    console.log('开票服务商适配层测试通过：未审核拦截、Mock 开票、重复提交拦截均正常。');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
