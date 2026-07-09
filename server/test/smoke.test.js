const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders: adminRequestHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-smoke-test-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'smoke-admin-key';
process.env.AUTH_MODE = 'demo';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';
process.env.PAYMENT_MODE = 'demo';
process.env.ISSUER_MODE = 'mock';
process.env.DAILY_LIMIT = '200';

const { createServer } = require('../src/server');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

function jsonHeaders(extra = {}) {
  return { 'Content-Type': 'application/json', ...extra };
}

async function login(baseUrl, accountId) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({
      deviceId: `${accountId}_device_12345678`,
      legacyAccountId: accountId
    })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return {
    Authorization: `Bearer ${result.data.token}`,
    'Content-Type': 'application/json'
  };
}

async function getTenantId(baseUrl, headers) {
  const result = await request(baseUrl, '/v1/tenant/preferences', { headers });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return result.data.account.tenantId;
}

function adminKeyHeaders() {
  return {
    'X-Admin-Key': 'smoke-admin-key',
    'Content-Type': 'application/json'
  };
}

function sellerProfile() {
  return {
      companyName: '苏州企瞬宝企业服务有限公司',
      taxNumber: '91320506MA21TE5TA1',
      address: '江苏省苏州市吴中区测试路1号',
      phone: '0512-66668888',
      bankName: '中国建设银行苏州测试支行',
      bankAccount: '32050123456789001234',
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

function invoicePayload(overrides = {}) {
  return {
    entryMode: 'manual',
    invoiceType: '数电票（普通）',
    invoiceMedium: 'digital',
    invoiceKind: 'normal',
    businessScenario: 'normal',
    includeTax: true,
    buyer: {
      companyName: '蓝鲸财税咨询（苏州）有限公司',
      taxNumber: '91320594MA21ABCD01',
      address: '苏州市吴中区测试路18号'
    },
    items: [{
      name: '*现代服务*财税咨询服务费',
      specification: '标准服务',
      unit: '项',
      quantity: 1,
      unitPrice: 1060,
      taxRate: '6%',
      taxClassificationCode: '3040603990000000000',
      taxClassificationName: '生产生活服务',
      amountWithoutTax: '1000.00',
      taxAmount: '60.00',
      amount: '1060.00'
    }],
    totalWithoutTax: '1000.00',
    totalTax: '60.00',
    totalAmount: '1060.00',
    totalUppercase: '壹仟零陆拾元整',
    sourceChannel: 'quick_menu',
    menuSelections: [{
      menuItemId: 'tax-consulting',
      menuTitle: '财税咨询',
      itemName: '*现代服务*财税咨询服务费',
      quantity: '1',
      unitPrice: '1060',
      taxRate: '6%',
      taxClassificationCode: '3040603990000000000',
      taxClassificationName: '生产生活服务'
    }],
    buyerMeta: {
      headerType: 'company',
      verified: true,
      selectedCompanyId: '91320594MA21ABCD01',
      sourceLabel: '企业查询',
      matchStatus: '已选择：蓝鲸财税咨询（苏州）有限公司',
      verifiedAt: '2026-06-22T00:00:00.000Z'
    },
    ...overrides
  };
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const health = await request(baseUrl, '/health');
    assert.equal(health.response.status, 200);
    assert.deepEqual(health.data, {
      ok: true,
      probe: 'readiness',
      modes: { product: 'full' }
    });

    const clientHeaders = await login(baseUrl, 'smoke_client_account');
    const otherHeaders = await login(baseUrl, 'smoke_other_account');

    const blockedSellerWrite = await request(baseUrl, '/v1/tenant/seller-profile', {
      method: 'PUT',
      headers: clientHeaders,
      body: JSON.stringify(sellerProfile())
    });
    assert.equal(blockedSellerWrite.response.status, 403);
    assert.equal(blockedSellerWrite.data.code, 'SELLER_PROFILE_ADMIN_ONLY');

    const seller = await request(baseUrl, '/admin/api/tenant/seller-profile', {
      method: 'PUT',
      headers: adminKeyHeaders(),
      body: JSON.stringify({
        tenantId: await getTenantId(baseUrl, clientHeaders),
        ...sellerProfile()
      })
    });
    assert.equal(seller.response.status, 200, JSON.stringify(seller.data));

    const menu = await request(baseUrl, '/v1/invoice-menu', { headers: clientHeaders });
    assert.equal(menu.response.status, 200);
    assert.ok(menu.data.categories.length >= 1);
    assert.ok(menu.data.categories[0].items.some((item) => item.amountMode === 'custom'));

    const search = await request(
      baseUrl,
      '/v1/companies/search?keyword=%E8%93%9D%E9%B2%B8%E8%B4%A2%E7%A8%8E',
      { headers: clientHeaders }
    );
    assert.equal(search.response.status, 200);
    assert.ok(Array.isArray(search.data.results));
    assert.ok(search.data.quota);

    const buyerNotVerified = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify(invoicePayload({
        buyerMeta: { headerType: 'company', verified: false }
      }))
    });
    assert.equal(buyerNotVerified.response.status, 400);
    assert.equal(buyerNotVerified.data.code, 'BUYER_NOT_VERIFIED');
    assert.match(buyerNotVerified.data.displayMessage, /购买方企业信息/);

    const zeroAmount = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify(invoicePayload({
        totalWithoutTax: '0.00',
        totalTax: '0.00',
        totalAmount: '0.00',
        items: [{
          ...invoicePayload().items[0],
          unitPrice: 0,
          amountWithoutTax: '0.00',
          taxAmount: '0.00',
          amount: '0.00'
        }]
      }))
    });
    assert.equal(zeroAmount.response.status, 400);
    assert.equal(zeroAmount.data.code, 'INVOICE_AMOUNT_INVALID');
    assert.match(zeroAmount.data.displayMessage, /价税合计/);

    const attachment = await request(baseUrl, '/v1/attachments', {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({
        fileName: 'smoke-material.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('smoke test material', 'utf8').toString('base64'),
        source: 'smoke',
        note: '冒烟测试附件'
      })
    });
    assert.equal(attachment.response.status, 201);

    const created = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify(invoicePayload({
        attachmentIds: [attachment.data.attachment.id]
      }))
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.request.status, 'pending');
    assert.equal(created.data.request.sourceChannel, 'quick_menu');
    assert.ok(created.data.request.requestNo);

    const duplicate = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify(invoicePayload())
    });
    assert.equal(duplicate.response.status, 409);
    assert.equal(duplicate.data.code, 'INVOICE_DUPLICATE_RISK');
    assert.match(duplicate.data.displayMessage, /重复开票申请/);

    const isolated = await request(baseUrl, '/v1/invoice-requests', { headers: otherHeaders });
    assert.equal(isolated.response.status, 200);
    assert.equal(isolated.data.requests.length, 0);

    const issuerList = await request(baseUrl, '/issuer/api/requests', {
      headers: { 'X-Admin-Key': 'smoke-admin-key' }
    });
    assert.equal(issuerList.response.status, 200);
    assert.ok(issuerList.data.requests.some((item) => item.id === created.data.request.id));

    const requestId = created.data.request.id;
    const claimed = await request(baseUrl, `/issuer/api/requests/${requestId}`, {
      method: 'PATCH',
      headers: jsonHeaders({ 'X-Admin-Key': 'smoke-admin-key' }),
      body: JSON.stringify({
        operator: '冒烟开票员',
        action: 'claim',
        status: 'claimed'
      })
    });
    assert.equal(claimed.response.status, 200);
    assert.equal(claimed.data.request.claimedBy, '冒烟开票员');

    const message = await request(baseUrl, `/issuer/api/requests/${requestId}/messages`, {
      method: 'POST',
      headers: jsonHeaders({ 'X-Admin-Key': 'smoke-admin-key' }),
      body: JSON.stringify({
        operator: '冒烟开票员',
        type: 'action_required',
        title: '冒烟测试补资料提醒',
        content: '请补充资料。'
      })
    });
    assert.equal(message.response.status, 201);

    const clientMessages = await request(baseUrl, '/v1/messages', { headers: clientHeaders });
    assert.equal(clientMessages.response.status, 200);
    assert.ok(clientMessages.data.unreadCount >= 1);

    const complianceApproved = await request(baseUrl, `/issuer/api/compliance/reviews/${requestId}/approve`, {
      method: 'POST',
      headers: jsonHeaders({ 'X-Admin-Key': 'smoke-admin-key' }),
      body: JSON.stringify({ operator: '冒烟会计复核' })
    });
    assert.equal(complianceApproved.response.status, 200, JSON.stringify(complianceApproved.data));

    const ready = await request(baseUrl, `/issuer/api/requests/${requestId}`, {
      method: 'PATCH',
      headers: jsonHeaders({ 'X-Admin-Key': 'smoke-admin-key' }),
      body: JSON.stringify({
        operator: '冒烟开票员',
        action: 'status_changed',
        status: 'ready_to_issue'
      })
    });
    assert.equal(ready.response.status, 200);
    assert.equal(ready.data.request.status, 'ready_to_issue');

    const issueJob = await request(baseUrl, `/issuer/api/requests/${requestId}/issue-jobs`, {
      method: 'POST',
      headers: jsonHeaders({ 'X-Admin-Key': 'smoke-admin-key' }),
      body: JSON.stringify({ operator: '冒烟开票员' })
    });
    assert.equal(issueJob.response.status, 201, JSON.stringify(issueJob.data));
    assert.equal(issueJob.data.request.status, 'issued');
    assert.equal(issueJob.data.job.status, 'issued');
    assert.match(issueJob.data.request.formalInvoiceNumber, /^MOCK/);

    const issueAgain = await request(baseUrl, `/issuer/api/requests/${requestId}/issue-jobs`, {
      method: 'POST',
      headers: jsonHeaders({ 'X-Admin-Key': 'smoke-admin-key' }),
      body: JSON.stringify({ operator: '冒烟开票员' })
    });
    assert.equal(issueAgain.response.status, 409);
    assert.equal(issueAgain.data.code, 'ISSUER_ALREADY_ISSUED');

    const adminLogin = await request(baseUrl, '/admin/auth/login', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        adminKey: 'smoke-admin-key',
        tenantId: 'smoke_tenant',
        accountId: 'owner',
        displayName: '冒烟企业管理员'
      })
    });
    assert.equal(adminLogin.response.status, 200);
    const adminHeaders = adminRequestHeaders(adminSessionFromLogin(adminLogin), 'POST', {
      'Content-Type': 'application/json'
    });

    const member = await request(baseUrl, '/admin/api/members', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        accountId: 'issuer_001',
        displayName: '冒烟开票员一号',
        password: 'IssuerSmoke123!',
        roles: ['issuer']
      })
    });
    assert.equal(member.response.status, 201);

    const issuerLogin = await request(baseUrl, '/admin/auth/login', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        tenantId: 'smoke_tenant',
        accountId: 'issuer_001',
        password: 'IssuerSmoke123!'
      })
    });
    assert.equal(issuerLogin.response.status, 200);
    const issuerHeaders = adminRequestHeaders(adminSessionFromLogin(issuerLogin));
    const issuerRequestList = await request(baseUrl, '/issuer/api/requests', {
      headers: issuerHeaders
    });
    assert.equal(issuerRequestList.response.status, 200);

    const forbidden = await request(baseUrl, '/admin/api/members', {
      headers: issuerHeaders
    });
    assert.equal(forbidden.response.status, 403);
    assert.equal(forbidden.data.code, 'RBAC_FORBIDDEN');
    assert.match(forbidden.data.displayMessage, /没有权限|权限/);

    const batch = await request(baseUrl, '/v1/batches/demo', {
      method: 'POST',
      headers: clientHeaders
    });
    assert.equal(batch.response.status, 201);
    assert.equal(batch.data.batch.taskCount, 3);
    assert.ok(batch.data.batch.invalidCount >= 1);

    const exceptions = await request(baseUrl, '/issuer/api/exception-tasks', {
      headers: { 'X-Admin-Key': 'smoke-admin-key' }
    });
    assert.equal(exceptions.response.status, 200);
    assert.ok(Array.isArray(exceptions.data.tasks));

    console.log('全方位冒烟测试通过：健康检查、点菜式开票、阻断防呆、接收端、消息、Mock开票、RBAC、批量入口均正常。');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
