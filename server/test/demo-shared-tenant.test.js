const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-demo-shared-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'test-admin-key';
process.env.AUTH_MODE = 'demo';
process.env.DEMO_SHARED_ACCOUNT_ID = 'demo_shared_pilot';
process.env.DEMO_SHARED_TENANT_ID = 'default';

const { createServer } = require('../src/server');

async function request(baseUrl, pathname, body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  return { response, data };
}

async function saveSellerProfile(baseUrl) {
  const response = await fetch(`${baseUrl}/admin/api/tenant/seller-profile`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Admin-Key': 'test-admin-key' },
    body: JSON.stringify({
      tenantId: 'default',
      companyName: '共享演示销售方',
      taxNumber: '91310000MA1K00000X',
      address: '上海市演示路1号',
      phone: '021-88886666',
      bankName: '招商银行上海分行',
      bankAccount: '6214830210000000000',
      payee: '演示收款人',
      reviewer: '演示复核人',
      drawer: '演示开票人',
      taxpayerType: 'general',
      industry: '现代服务',
      taxRegion: '上海',
      taxMethod: 'general',
      defaultInvoiceMedium: 'digital',
      defaultInvoiceKind: 'normal',
      defaultBusinessScenario: 'normal'
    })
  });
  assert.equal(response.status, 200, await response.text());
}

async function createRequestWithoutSeller(baseUrl, token) {
  const response = await fetch(`${baseUrl}/v1/invoice-requests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      invoiceType: '增值税电子普通发票',
      includeTax: true,
      recipientEmail: 'demo@example.com',
      buyer: { companyName: '共享演示购买方', taxNumber: '91320594MA21E2E001' },
      buyerMeta: {
        verified: true,
        selectedCompanyId: '91320594MA21E2E001',
        sourceLabel: '连调测试'
      },
      items: [{
        name: '*现代服务*共享演示服务费',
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
      totalAmount: '106.00'
    })
  });
  const data = await response.json();
  assert.equal(response.status, 201, JSON.stringify(data));
  assert.equal(data.request.seller.companyName, '共享演示销售方');
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const shared = await request(baseUrl, '/v1/auth/login', {
      deviceId: 'device_shared_12345678',
      legacyAccountId: 'demo_shared_pilot'
    });
    assert.equal(shared.response.status, 200);
    assert.equal(shared.data.account.tenantId, 'default');
    await saveSellerProfile(baseUrl);
    await createRequestWithoutSeller(baseUrl, shared.data.token);

    const isolated = await request(baseUrl, '/v1/auth/login', {
      deviceId: 'device_other_12345678',
      legacyAccountId: 'other_demo_account'
    });
    assert.equal(isolated.response.status, 200);
    assert.notEqual(isolated.data.account.tenantId, 'default');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run()
  .then(() => console.log('demo shared tenant test passed'))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
