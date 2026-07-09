const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders: adminRequestHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-mature-foundation-${Date.now()}`);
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

async function clientLogin(baseUrl, accountId) {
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

async function getTenantId(baseUrl, headers) {
  const result = await request(baseUrl, '/v1/tenant/preferences', { headers });
  assert.equal(result.response.status, 200);
  return result.data.account.tenantId;
}

async function createReadyRequest(baseUrl, headers) {
  const created = await request(baseUrl, '/v1/invoice-requests', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      invoiceType: '数电票（普通）',
      includeTax: true,
      buyer: {
        companyName: '成熟化接口测试客户有限公司',
        taxNumber: '91320594MA21MATURE'
      },
      items: [{
        name: '*现代服务*成熟化接口测试费',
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
        selectedCompanyId: '91320594MA21MATURE',
        sourceLabel: '测试企业查询',
        matchStatus: '已选择：成熟化接口测试客户有限公司',
        verifiedAt: '2026-06-22T00:00:00.000Z'
      }
    })
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  const approved = await request(baseUrl, `/issuer/api/compliance/reviews/${created.data.request.id}/approve`, {
    method: 'POST',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ operator: '成熟化会计复核' })
  });
  assert.equal(approved.response.status, 200, JSON.stringify(approved.data));
  const ready = await request(baseUrl, `/issuer/api/requests/${created.data.request.id}`, {
    method: 'PATCH',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operator: '成熟化测试员',
      action: 'status_changed',
      status: 'ready_to_issue'
    })
  });
  assert.equal(ready.response.status, 200);
  return ready.data.request;
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const clientHeaders = await clientLogin(baseUrl, 'mature_foundation_account');
    const seller = await request(baseUrl, '/admin/api/tenant/seller-profile', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: await getTenantId(baseUrl, clientHeaders),
        companyName: '成熟化测试销售方有限公司',
        taxNumber: '91320594MA21TE5TA1',
        address: '苏州市销售方路1号',
        phone: '0512-88889999',
        bankName: '招商银行苏州分行',
        bankAccount: '6214830210000000000',
        payee: '成熟化收款人',
        reviewer: '成熟化复核人',
        drawer: '成熟化开票人',
        taxpayerType: 'general',
        industry: '现代服务',
        taxRegion: '江苏苏州',
        taxMethod: 'general',
        defaultInvoiceMedium: 'digital',
        defaultInvoiceKind: 'normal',
        defaultBusinessScenario: 'normal'
      })
    });
    assert.equal(seller.response.status, 200);

    const adminLogin = await request(baseUrl, '/admin/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adminKey: 'test-admin-key',
        tenantId: 'tenant_mature',
        accountId: 'owner',
        displayName: '企业管理员'
      })
    });
    assert.equal(adminLogin.response.status, 200);
    assert.ok(adminLogin.data.permissions.includes('member.manage'));
    const adminHeaders = adminRequestHeaders(adminSessionFromLogin(adminLogin), 'POST', {
      'Content-Type': 'application/json'
    });

    const me = await request(baseUrl, '/admin/auth/me', { headers: adminHeaders });
    assert.equal(me.response.status, 200);
    assert.equal(me.data.identity.displayName, '企业管理员');

    const member = await request(baseUrl, '/admin/api/members', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        accountId: 'issuer_001',
        displayName: '开票员一号',
        roles: ['issuer']
      })
    });
    assert.equal(member.response.status, 201);
    assert.equal(member.data.member.roles[0], 'issuer');

    const members = await request(baseUrl, '/admin/api/members', { headers: adminHeaders });
    assert.equal(members.response.status, 200);
    assert.ok(members.data.members.some((item) => item.accountId === 'issuer_001'));

    const readyRequest = await createReadyRequest(baseUrl, clientHeaders);

    const supplemented = await request(
      baseUrl,
      `/v1/invoice-requests/${readyRequest.id}/supplement`,
      {
        method: 'PATCH',
        headers: clientHeaders,
        body: JSON.stringify({
          buyer: { address: '苏州市成熟路1号' },
          remark: '客户补充地址'
        })
      }
    );
    assert.equal(supplemented.response.status, 200);
    assert.equal(supplemented.data.request.status, 'needs_customer_info');
    assert.equal(supplemented.data.request.buyer.address, '苏州市成熟路1号');

    const resubmitted = await request(
      baseUrl,
      `/v1/invoice-requests/${readyRequest.id}/resubmit`,
      {
        method: 'POST',
        headers: clientHeaders,
        body: JSON.stringify({})
      }
    );
    assert.equal(resubmitted.response.status, 200);
    assert.equal(resubmitted.data.request.status, 'pending');

    const approvedAgain = await request(baseUrl, `/issuer/api/compliance/reviews/${readyRequest.id}/approve`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '成熟化会计复核' })
    });
    assert.equal(approvedAgain.response.status, 200, JSON.stringify(approvedAgain.data));

    const readyAgain = await request(baseUrl, `/issuer/api/requests/${readyRequest.id}`, {
      method: 'PATCH',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operator: '成熟化测试员',
        action: 'status_changed',
        status: 'ready_to_issue'
      })
    });
    assert.equal(readyAgain.response.status, 200);

    const issueJob = await request(
      baseUrl,
      `/issuer/api/requests/${readyRequest.id}/issue-jobs`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: '成熟化测试员' })
      }
    );
    assert.equal(issueJob.response.status, 201, JSON.stringify(issueJob.data));
    assert.equal(issueJob.data.request.status, 'issued');
    assert.equal(issueJob.data.job.status, 'issued');
    assert.ok(issueJob.data.job.idempotencyKey.includes(readyRequest.id));

    const issueJobs = await request(
      baseUrl,
      `/issuer/api/requests/${readyRequest.id}/issue-jobs`,
      { headers: { 'X-Admin-Key': 'test-admin-key' } }
    );
    assert.equal(issueJobs.response.status, 200);
    assert.equal(issueJobs.data.jobs.length, 1);

    const exceptionTasks = await request(
      baseUrl,
      '/issuer/api/exception-tasks',
      { headers: { 'X-Admin-Key': 'test-admin-key' } }
    );
    assert.equal(exceptionTasks.response.status, 200);
    assert.equal(exceptionTasks.data.tasks.length, 0);

    console.log('成熟化底座测试通过：后台登录、RBAC 成员、补资料、正式开票任务接口均正常。');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
