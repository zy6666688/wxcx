const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-provider-http-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.STORAGE_BACKEND = 'json';
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';
process.env.ISSUER_MODE = 'provider';
process.env.ISSUER_PROVIDER_NAME = '测试 HTTP 服务商';
process.env.ISSUER_PROVIDER_TOKEN = 'provider-test-token';
process.env.ISSUER_PROVIDER_TIMEOUT_MS = '3000';

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
  });
}

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

function createProviderServer(state) {
  return http.createServer(async (request, response) => {
    if (request.headers.authorization !== 'Bearer provider-test-token') {
      sendJson(response, 401, { message: 'unauthorized' });
      return;
    }
    if (request.method === 'POST' && request.url === '/api/invoices') {
      const body = await readJson(request);
      state.submitCount += 1;
      state.lastPayload = body;
      if (state.invalidNextSubmit) {
        state.invalidNextSubmit = false;
        sendJson(response, 200, {
          status: 'PROCESSING'
        });
        return;
      }
      const externalTaskId = `provider-task-${state.submitCount}`;
      state.tasks[externalTaskId] = {
        status: 'PROCESSING',
        invoiceNumber: '',
        fileUrl: ''
      };
      sendJson(response, 200, {
        status: 'PROCESSING',
        externalTaskId
      });
      return;
    }
    const match = request.url.match(/^\/api\/invoices\/([^/]+)$/);
    if (request.method === 'GET' && match) {
      const externalTaskId = decodeURIComponent(match[1]);
      const task = state.tasks[externalTaskId];
      if (!task) {
        sendJson(response, 404, { message: 'not found' });
        return;
      }
      sendJson(response, 200, {
        status: 'SUCCESS',
        externalTaskId,
        invoiceNumber: `PROV-${externalTaskId}`,
        fileUrl: `https://provider.test/${externalTaskId}.pdf`
      });
      return;
    }
    sendJson(response, 404, { message: 'not found' });
  });
}

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function login(baseUrl, accountId) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId: `${accountId}_device_12345678`,
      legacyAccountId: accountId
    })
  });
  assert.equal(result.response.status, 200);
  return {
    Authorization: `Bearer ${result.data.token}`,
    'Content-Type': 'application/json'
  };
}

async function saveSellerProfile(baseUrl, headers) {
  const preferences = await request(baseUrl, '/v1/tenant/preferences', { headers });
  assert.equal(preferences.response.status, 200);
  const saved = await request(baseUrl, '/admin/api/tenant/seller-profile', {
    method: 'PUT',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tenantId: preferences.data.account.tenantId,
      companyName: '测试销售方有限公司',
      taxNumber: '91320594MA21EFGH02',
      address: '苏州市服务商路 1 号',
      phone: '0512-88889999',
      bankName: '招商银行苏州分行',
      bankAccount: '6214830210000000000',
      payee: '服务商收款人',
      reviewer: '服务商复核人',
      drawer: '服务商开票人',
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

function taxNumberForBuyerName(buyerName) {
  const seed = Array.from(String(buyerName)).reduce(
    (sum, char) => sum + char.charCodeAt(0),
    0
  );
  return `91320594MA21${String(seed).slice(-6).padStart(6, '0')}`;
}

async function createReadyRequest(baseUrl, headers, buyerName) {
  const created = await request(baseUrl, '/v1/invoice-requests', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      invoiceType: '数电票（普通）',
      includeTax: true,
      priceMode: 'tax_included',
      businessTag: 'building_service',
      buyer: {
        companyName: buyerName,
        taxNumber: taxNumberForBuyerName(buyerName)
      },
      items: [{
        name: '*现代服务*服务商接口测试费',
        unit: '项',
        quantity: 1,
        unitPrice: 106,
        enteredUnitPrice: '106.00',
        enteredAmount: '106.00',
        standardUnitPrice: '100.00',
        taxRate: '6%',
        taxClassificationCode: '3040603990000000000',
        taxClassificationName: '生产生活服务',
        amountWithoutTax: '100.00',
        taxAmount: '6.00',
        amount: '106.00',
        amountWithTax: '106.00'
      }],
      totalWithoutTax: '100.00',
      totalTax: '6.00',
      totalAmount: '106.00',
      buyerMeta: {
        headerType: 'company',
        verified: true,
        selectedCompanyId: taxNumberForBuyerName(buyerName),
        sourceLabel: '测试企业查询',
        matchStatus: `已选择：${buyerName}`,
        verifiedAt: '2026-06-17T00:00:00.000Z'
      }
    })
  });
  assert.equal(created.response.status, 201);
  const approved = await request(baseUrl, `/issuer/api/compliance/reviews/${created.data.request.id}/approve`, {
    method: 'POST',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ operator: '服务商会计复核' })
  });
  assert.equal(approved.response.status, 200);
  const ready = await request(baseUrl, `/issuer/api/requests/${created.data.request.id}`, {
    method: 'PATCH',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operator: '服务商测试员',
      action: 'status_changed',
      status: 'ready_to_issue'
    })
  });
  assert.equal(ready.response.status, 200);
  return ready.data.request;
}

async function run() {
  const providerState = {
    submitCount: 0,
    tasks: {},
    lastPayload: null,
    invalidNextSubmit: false
  };
  const providerServer = createProviderServer(providerState);
  await new Promise((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  process.env.ISSUER_PROVIDER_ENDPOINT = `http://127.0.0.1:${providerServer.address().port}/api`;

  const { createServer } = require('../src/server');
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const headers = await login(baseUrl, 'provider_http_account');
    await saveSellerProfile(baseUrl, headers);
    const first = await createReadyRequest(baseUrl, headers, '服务商查询成功客户有限公司');

    const submitted = await request(
      baseUrl,
      `/issuer/api/requests/${first.id}/provider-submit`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: '服务商测试员' })
      }
    );
    assert.equal(submitted.response.status, 200, JSON.stringify(submitted.data));
    assert.equal(submitted.data.request.status, 'issuing');
    assert.equal(submitted.data.request.issuerProvider.status, 'processing');
    assert.equal(providerState.submitCount, 1);
    assert.equal(providerState.lastPayload.requestNo, first.requestNo);
    assert.equal(providerState.lastPayload.priceMode, 'tax_included');
    assert.equal(providerState.lastPayload.businessTag, 'building_service');
    assert.equal(providerState.lastPayload.invoiceMedium, 'digital');
    assert.equal(providerState.lastPayload.invoiceKind, 'normal');
    assert.equal(providerState.lastPayload.businessScenario, 'normal');
    assert.equal(providerState.lastPayload.sellerTaxpayerType, 'general');
    assert.equal(providerState.lastPayload.taxMethod, 'general');
    assert.equal(providerState.lastPayload.taxRateLocked, true);
    assert.equal(providerState.lastPayload.taxPolicyVersion, 'cn-vat-2026-02');
    const taxPolicySource = Array.isArray(providerState.lastPayload.taxPolicySource)
      ? providerState.lastPayload.taxPolicySource.join('\n')
      : String(providerState.lastPayload.taxPolicySource || '');
    assert.match(taxPolicySource, /增值税法|税率|建筑服务/);
    assert.doesNotMatch(taxPolicySource, /^https?:\/\//m);
    assert.equal(providerState.lastPayload.items[0].standardUnitPrice, '100.00');

    const duplicate = await request(
      baseUrl,
      `/issuer/api/requests/${first.id}/provider-submit`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: '服务商测试员' })
      }
    );
    assert.equal(duplicate.response.status, 409);
    assert.equal(duplicate.data.code, 'ISSUER_PROVIDER_ALREADY_SUBMITTED');
    assert.equal(providerState.submitCount, 1);

    const reconciled = await request(
      baseUrl,
      '/issuer/api/provider-reconcile',
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: '服务商测试员', limit: 10 })
      }
    );
    assert.equal(reconciled.response.status, 200);
    assert.equal(reconciled.data.checked, 1);
    assert.equal(reconciled.data.updated, 1);
    assert.equal(reconciled.data.results[0].providerStatus, 'issued');

    const synced = await request(
      baseUrl,
      `/issuer/api/requests/${first.id}/provider-sync`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: '服务商测试员' })
      }
    );
    assert.equal(synced.response.status, 200);
    assert.equal(synced.data.request.status, 'issued');
    assert.equal(synced.data.request.issuerProvider.status, 'issued');
    assert.match(synced.data.request.formalInvoiceNumber, /^PROV-provider-task-1$/);

    const second = await createReadyRequest(baseUrl, headers, '服务商失败回调客户有限公司');
    const secondSubmit = await request(
      baseUrl,
      `/issuer/api/requests/${second.id}/provider-submit`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: '服务商测试员' })
      }
    );
    assert.equal(secondSubmit.response.status, 200);
    const externalTaskId = secondSubmit.data.request.issuerProvider.externalTaskId;

    const badCallback = await request(baseUrl, '/issuer-provider/callback', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Issuer-Provider-Token': 'wrong-token'
      },
      body: JSON.stringify({
        externalTaskId,
        status: 'FAILED',
        failureCode: 'TAX_CODE_INVALID',
        failureMessage: '购买方税号需复核'
      })
    });
    assert.equal(badCallback.response.status, 401);
    assert.equal(badCallback.data.code, 'ISSUER_CALLBACK_UNAUTHORIZED');

    const callback = await request(baseUrl, '/issuer-provider/callback', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Issuer-Provider-Token': 'provider-test-token'
      },
      body: JSON.stringify({
        externalTaskId,
        status: 'FAILED',
        failureCode: 'TAX_CODE_INVALID',
        failureMessage: '购买方税号需复核'
      })
    });
    assert.equal(callback.response.status, 200);
    assert.equal(callback.data.request.status, 'issue_failed');
    assert.equal(callback.data.request.issuerProvider.status, 'failed');
    assert.equal(callback.data.request.issuerProvider.lastErrorCode, 'TAX_CODE_INVALID');
    assert.equal(callback.data.request.issueFailureReason, '购买方税号需复核');

    const third = await createReadyRequest(baseUrl, headers, '服务商异常返回客户有限公司');
    providerState.invalidNextSubmit = true;
    const originalConsoleError = console.error;
    console.error = (...args) => {
      if (args[0] && args[0].code === 'ISSUER_PROVIDER_INVALID_RESPONSE') return;
      originalConsoleError(...args);
    };
    let invalidResponse;
    try {
      invalidResponse = await request(
        baseUrl,
        `/issuer/api/requests/${third.id}/provider-submit`,
        {
          method: 'POST',
          headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
          body: JSON.stringify({ operator: '服务商测试员' })
        }
      );
    } finally {
      console.error = originalConsoleError;
    }
    assert.equal(invalidResponse.response.status, 502);
    assert.equal(invalidResponse.data.code, 'ISSUER_PROVIDER_INVALID_RESPONSE');
    assert.match(invalidResponse.data.displayMessage, /服务商|返回/);

    console.log('真实服务商 HTTP 适配测试通过：状态映射、幂等拦截、查询成功、失败回调和异常返回拦截均正常。');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => providerServer.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
