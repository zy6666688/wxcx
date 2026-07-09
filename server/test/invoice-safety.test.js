const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-safety-test-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.STORAGE_BACKEND = 'json';
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';
process.env.ISSUER_MODE = 'manual';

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
      deviceId: 'invoice_safety_device_12345678',
      legacyAccountId: 'invoice_safety_account'
    })
  });
  assert.equal(result.response.status, 200);
  return {
    Authorization: `Bearer ${result.data.token}`,
    'Content-Type': 'application/json'
  };
}

const uniqueSuffix = String(Date.now()).slice(-6);

function sellerProfile() {
  return {
    companyName: '测试销售方有限公司',
    taxNumber: '91320594MA21EFGH01',
    address: '江苏省苏州市工业园区测试路 1 号',
    phone: '0512-88886666',
    bankName: '招商银行苏州分行',
    bankAccount: '6214830210000000000',
    payee: '测试收款人',
    reviewer: '测试复核人',
    drawer: '测试开票人',
    taxpayerType: 'general',
    industry: '现代服务',
    taxRegion: '江苏苏州',
    taxMethod: 'general',
    defaultInvoiceMedium: 'digital',
    defaultInvoiceKind: 'normal',
    defaultBusinessScenario: 'normal'
  };
}

function buildInvoiceInput(buyerName = '准生产安全测试客户有限公司', buyerTaxNumber = `91320594MA21${uniqueSuffix}`) {
  return {
    invoiceType: '增值税电子普通发票',
    includeTax: true,
    buyer: {
      companyName: buyerName,
      taxNumber: buyerTaxNumber
    },
    items: [{
      name: '*现代服务*准生产测试服务费',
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
      selectedCompanyId: buyerTaxNumber,
      sourceLabel: '测试企业查询',
      matchStatus: '已选择：准生产安全测试客户有限公司',
      verifiedAt: '2026-06-17T00:00:00.000Z'
    },
    submissionChecks: [{
      key: 'buyer_identity',
      title: '购买方企业核验',
      status: 'passed',
      detail: '已通过测试企业查询确认企业全称和税号。'
    }],
    submissionSummary: {
      blockingCount: 0,
      warningCount: 0,
      passedCount: 1,
      allPassed: true
    }
  };
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const headers = await login(baseUrl);
    const preferences = await request(baseUrl, '/v1/tenant/preferences', { headers });
    const savedSeller = await request(baseUrl, '/admin/api/tenant/seller-profile', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId: preferences.data.account.tenantId, ...sellerProfile() })
    });
    assert.equal(savedSeller.response.status, 200, JSON.stringify(savedSeller.data));

    const clientSchema = await request(baseUrl, '/v1/invoice-schema?invoiceType=%E6%95%B0%E7%94%B5%E7%A5%A8%EF%BC%88%E4%B8%93%E7%94%A8%EF%BC%89&businessScenario=normal', {
      headers
    });
    assert.equal(clientSchema.response.status, 200);
    assert.equal(clientSchema.data.schema.invoiceType, '数电票（专用）');
    assert.ok(clientSchema.data.schema.fields.some((field) => field.fieldPath === 'form.bankAccount'));
    assert.equal(clientSchema.data.sampleTemplateRef.templateKey, 'digital');
    assert.equal(clientSchema.data.sampleTemplateRef.variantKey, '数电票（专用）::normal');
    assert.equal(clientSchema.data.sampleTemplateRef.contractSha256.length, 64);
    assert.deepEqual(clientSchema.data.schema.sampleTemplateRef, clientSchema.data.sampleTemplateRef);

    const issuerSchema = await request(baseUrl, '/issuer/api/invoice-schema?invoiceType=%E5%A2%9E%E5%80%BC%E7%A8%8E%E4%B8%93%E7%94%A8%E5%8F%91%E7%A5%A8&businessScenario=normal', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(issuerSchema.response.status, 200);
    assert.equal(
      issuerSchema.data.schema.fields.find((field) => field.fieldPath === 'form.bankAccount').requiredLevel,
      'blocking'
    );

    const blocked = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...buildInvoiceInput('阻断项客户有限公司'),
        submissionChecks: [{
          key: 'buyer_identity',
          title: '购买方企业核验',
          status: 'blocked',
          blocking: true,
          detail: '请先查询企业。'
        }],
        submissionSummary: {
          blockingCount: 1,
          warningCount: 0,
          passedCount: 0,
          allPassed: false
        }
      })
    });
    assert.equal(blocked.response.status, 400);
    assert.equal(blocked.data.code, 'SUBMISSION_BLOCKED');
    assert.match(blocked.data.displayMessage, /提交前检查/);

    const created = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers,
      body: JSON.stringify(buildInvoiceInput())
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.request.buyerMeta.verified, true);
    assert.equal(created.data.request.submissionChecks[0].status, 'passed');
    assert.ok(created.data.request.riskControl.duplicateKey);

    const unverified = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...buildInvoiceInput('未核验客户有限公司'),
        buyer: {
          companyName: '未核验客户有限公司',
          taxNumber: '91320594MA21ABCD03'
        },
        totalAmount: '108.00',
        items: [{
          name: '*现代服务*准生产测试服务费',
          unit: '项',
          quantity: 1,
          unitPrice: 108,
          taxRate: '6%',
          amountWithoutTax: '101.89',
          taxAmount: '6.11',
          amount: '108.00'
        }],
        buyerMeta: {
          headerType: 'company',
          verified: false
        },
        submissionChecks: [],
        submissionSummary: {}
      })
    });
    assert.equal(unverified.response.status, 400);
    assert.equal(unverified.data.code, 'BUYER_NOT_VERIFIED');
    assert.match(unverified.data.displayMessage, /购买方企业信息/);

    const duplicate = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers,
      body: JSON.stringify(buildInvoiceInput())
    });
    assert.equal(duplicate.response.status, 409);
    assert.equal(duplicate.data.code, 'INVOICE_DUPLICATE_RISK');
    assert.match(duplicate.data.displayMessage, /重复开票申请/);

    const detail = await request(
      baseUrl,
      `/issuer/api/requests/${created.data.request.id}`,
      { headers: { 'X-Admin-Key': 'test-admin-key' } }
    );
    assert.equal(detail.response.status, 200);
    assert.equal(detail.data.request.buyerMeta.sourceLabel, '测试企业查询');
    assert.equal(detail.data.request.submissionSummary.allPassed, true);

    console.log('准生产安全测试通过：提交阻断、重复拦截、核验留痕均正常。');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
