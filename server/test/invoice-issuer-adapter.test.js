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
process.env.VM_PROVIDER = 'mock';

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

function issuerHeaders() {
  return { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' };
}

async function saveSellerProfile(baseUrl, headers) {
  const preferences = await request(baseUrl, '/v1/tenant/preferences', { headers });
  assert.equal(preferences.response.status, 200, JSON.stringify(preferences.data));
  const saved = await request(baseUrl, '/admin/api/tenant/seller-profile', {
    method: 'PUT',
    headers: issuerHeaders(),
    body: JSON.stringify({
      tenantId: preferences.data.account.tenantId,
      companyName: 'Issuer Adapter Seller Co Ltd',
      taxNumber: '91320594MA21EFGH03',
      address: '苏州市接口测试路1号',
      phone: '0512-88889999',
      bankName: '招商银行苏州分行',
      bankAccount: '6214830210000000000',
      payee: '接口测试收款人',
      reviewer: '接口测试复核人',
      drawer: '接口测试开票人',
      taxpayerType: 'general',
      industry: '现代服务',
      taxRegion: '江苏苏州',
      taxMethod: 'general',
      defaultInvoiceMedium: 'digital',
      defaultInvoiceKind: 'normal',
      defaultBusinessScenario: 'normal'
    })
  });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
}

async function approveCompliance(baseUrl, requestId) {
  const approved = await request(baseUrl, `/issuer/api/compliance/reviews/${requestId}/approve`, {
    method: 'POST',
    headers: issuerHeaders(),
    body: JSON.stringify({ operator: 'accountant-test' })
  });
  assert.equal(approved.response.status, 200, JSON.stringify(approved.data));
  return approved;
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const headers = await login(baseUrl);
    await saveSellerProfile(baseUrl, headers);
    const created = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        invoiceType: '数电票（普通）',
        includeTax: true,
        buyer: {
          companyName: '开票适配器测试客户有限公司',
          taxNumber: '91320594MA21ABCD04'
        },
        items: [{
          name: '*现代服务*接口测试服务费',
          unit: '项',
          quantity: 1,
          unitPrice: 106,
          taxRate: '6%',
          taxClassificationCode: '3040603990000000000',
          taxClassificationName: '生产生活服务',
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
          sourceLabel: 'test-company-search',
          matchStatus: 'selected',
          verifiedAt: '2026-06-17T00:00:00.000Z'
        }
      })
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    const requestId = created.data.request.id;

    const notReady = await request(baseUrl, `/issuer/api/requests/${requestId}/provider-submit`, {
      method: 'POST',
      headers: issuerHeaders(),
      body: JSON.stringify({ operator: 'issuer-test' })
    });
    assert.equal(notReady.response.status, 409);
    assert.equal(notReady.data.code, 'ISSUER_STATUS_NOT_READY');
    assert.ok(Array.isArray(notReady.data.blockingReasons));

    const reviewBlocked = await request(baseUrl, `/issuer/api/requests/${requestId}`, {
      method: 'PATCH',
      headers: issuerHeaders(),
      body: JSON.stringify({
        operator: 'issuer-test',
        action: 'status_changed',
        status: 'ready_to_issue'
      })
    });
    assert.equal(reviewBlocked.response.status, 409);
    assert.equal(reviewBlocked.data.code, 'COMPLIANCE_REVIEW_REQUIRED');
    assert.equal(reviewBlocked.data.blockingReasons[0].owner, 'accountant');

    const pendingReviews = await request(baseUrl, '/issuer/api/compliance/reviews', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(pendingReviews.response.status, 200);
    assert.ok(pendingReviews.data.reviews.some((item) => item.requestId === requestId));
    assert.ok(pendingReviews.data.summary.pendingCount >= 1);

    const subjectReviews = await request(baseUrl, '/issuer/api/compliance/reviews?category=tax_classification', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(subjectReviews.response.status, 200);
    assert.ok(subjectReviews.data.reviews.some((item) => item.requestId === requestId));

    await approveCompliance(baseUrl, requestId);

    const approvedReviews = await request(baseUrl, '/issuer/api/compliance/reviews?status=approved', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(approvedReviews.response.status, 200);
    assert.ok(approvedReviews.data.reviews.some((item) => item.requestId === requestId));

    const sampleEdited = await request(baseUrl, `/issuer/api/requests/${requestId}/sample`, {
      method: 'PATCH',
      headers: issuerHeaders(),
      body: JSON.stringify({
        operator: 'issuer-test',
        reason: 'snapshot invalidation test',
        remark: 'sample edited after approval'
      })
    });
    assert.equal(sampleEdited.response.status, 200, JSON.stringify(sampleEdited.data));

    const invalidatedReviews = await request(baseUrl, '/issuer/api/compliance/reviews?status=invalidated', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(invalidatedReviews.response.status, 200);
    assert.ok(invalidatedReviews.data.reviews.some((item) => item.requestId === requestId));

    await approveCompliance(baseUrl, requestId);

    const ready = await request(baseUrl, `/issuer/api/requests/${requestId}`, {
      method: 'PATCH',
      headers: issuerHeaders(),
      body: JSON.stringify({
        operator: 'issuer-test',
        action: 'status_changed',
        status: 'ready_to_issue'
      })
    });
    assert.equal(ready.response.status, 200, JSON.stringify(ready.data));
    assert.equal(ready.data.request.status, 'ready_to_issue');

    const readySampleEdited = await request(baseUrl, `/issuer/api/requests/${requestId}/sample`, {
      method: 'PATCH',
      headers: issuerHeaders(),
      body: JSON.stringify({
        operator: 'issuer-test',
        reason: 'ready snapshot invalidation test',
        remark: 'sample edited after ready'
      })
    });
    assert.equal(readySampleEdited.response.status, 200, JSON.stringify(readySampleEdited.data));

    const automationBlocked = await request(baseUrl, `/issuer/api/requests/${requestId}/automation-jobs`, {
      method: 'POST',
      headers: issuerHeaders(),
      body: JSON.stringify({ operator: 'issuer-test' })
    });
    assert.equal(automationBlocked.response.status, 409);
    assert.equal(automationBlocked.data.code, 'COMPLIANCE_REVIEW_REQUIRED');
    assert.equal(automationBlocked.data.blockingReasons[0].owner, 'accountant');

    await approveCompliance(baseUrl, requestId);

    const submitted = await request(baseUrl, `/issuer/api/requests/${requestId}/provider-submit`, {
      method: 'POST',
      headers: issuerHeaders(),
      body: JSON.stringify({ operator: 'issuer-test' })
    });
    assert.equal(submitted.response.status, 200, JSON.stringify(submitted.data));
    assert.equal(submitted.data.request.status, 'issued');
    assert.equal(submitted.data.request.issuerProvider.status, 'issued');
    assert.match(submitted.data.request.formalInvoiceNumber, /^MOCK/);
    assert.ok(submitted.data.request.formalInvoiceUrl);

    const duplicate = await request(baseUrl, `/issuer/api/requests/${requestId}/provider-submit`, {
      method: 'POST',
      headers: issuerHeaders(),
      body: JSON.stringify({ operator: 'issuer-test' })
    });
    assert.equal(duplicate.response.status, 409);
    assert.equal(duplicate.data.code, 'ISSUER_ALREADY_ISSUED');

    console.log('invoice issuer adapter test passed');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
