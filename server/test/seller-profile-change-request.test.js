const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');

const temporaryDirectory = path.join(os.tmpdir(), `seller-profile-change-${Date.now()}`);
const legalDocumentsFile = path.join(temporaryDirectory, 'legal-documents.json');
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';
process.env.LEGAL_DOCUMENTS_FILE = legalDocumentsFile;

const { createServer } = require('../src/server');
const { saveSellerProfile } = require('../src/seller-profile-service');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

function jsonHeaders(extra = {}) {
  return { 'Content-Type': 'application/json', ...extra };
}

async function listen() {
  await fs.mkdir(temporaryDirectory, { recursive: true });
  await fs.writeFile(legalDocumentsFile, JSON.stringify({
    manifestVersion: 'test-v1',
    documents: [
      { documentType: 'service_agreement', version: 'test-v1', url: 'https://legal.example.test/service', sha256: 'a'.repeat(64) },
      { documentType: 'privacy_policy', version: 'test-v1', url: 'https://legal.example.test/privacy', sha256: 'b'.repeat(64) }
    ]
  }), 'utf8');
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function close(server) {
  await new Promise((resolve) => server.close(resolve));
}

async function clientLogin(baseUrl, suffix) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({
      deviceId: `seller_change_device_${suffix}`,
      legacyAccountId: `seller_change_${suffix}`
    })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return {
    tenantId: result.data.account.tenantId,
    headers: jsonHeaders({ Authorization: `Bearer ${result.data.token}` })
  };
}

async function createIssuer(baseUrl, tenantId) {
  const created = await request(baseUrl, '/admin/api/members', {
    method: 'POST',
    headers: jsonHeaders({ 'X-Admin-Key': 'test-admin-key' }),
    body: JSON.stringify({
      tenantId,
      accountId: 'issuer-only',
      displayName: '普通开票员',
      password: 'issuer-pass',
      roles: ['issuer']
    })
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  const login = await request(baseUrl, '/admin/auth/login', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ tenantId, accountId: 'issuer-only', password: 'issuer-pass' })
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.data));
  return adminHeaders(adminSessionFromLogin(login), 'POST', { 'Content-Type': 'application/json' });
}

async function run() {
  const { server, baseUrl } = await listen();
  try {
    const client = await clientLogin(baseUrl, 'client01');
    await saveSellerProfile(client.tenantId, {
      companyName: '变更测试企业有限公司',
      taxNumber: '91320594MA21ABCD18',
      taxpayerType: 'general',
      taxMethod: 'general',
      industry: '生产生活服务',
      taxRegion: '江苏苏州',
      defaultInvoiceMedium: 'digital',
      defaultInvoiceKind: 'normal',
      defaultBusinessScenario: 'normal',
      address: '江苏省苏州市工业园区星湖街 328 号',
      phone: '0512-88886666',
      bankName: '招商银行苏州分行',
      bankAccount: '6214830210000000000',
      drawer: '测试开票人',
      reviewer: '测试复核人',
      payee: '测试收款人'
    });
    const onboarding = await request(baseUrl, '/v1/onboarding', { headers: client.headers });
    const accepted = await request(baseUrl, '/v1/onboarding/agreements/accept', {
      method: 'POST',
      headers: client.headers,
      body: JSON.stringify({
        documents: onboarding.data.onboarding.documents.map(({ documentType, version, sha256 }) => ({ documentType, version, sha256 }))
      })
    });
    assert.equal(accepted.response.status, 200, JSON.stringify(accepted.data));
    const current = await request(baseUrl, '/v1/tenant/seller-profile', { headers: client.headers });
    assert.equal(current.response.status, 200);

    const empty = await request(baseUrl, '/v1/tenant/seller-profile-change-requests', {
      method: 'POST',
      headers: client.headers,
      body: JSON.stringify({ reason: '没有变化', profile: { companyName: current.data.profile.companyName } })
    });
    assert.equal(empty.response.status, 400);
    assert.equal(empty.data.code, 'SELLER_PROFILE_CHANGE_EMPTY');

    const created = await request(baseUrl, '/v1/tenant/seller-profile-change-requests', {
      method: 'POST',
      headers: client.headers,
      body: JSON.stringify({
        reason: '开户银行更新',
        profile: {
          bankName: '中国银行苏州分行',
          bankAccount: '6222000000000000000'
        }
      })
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.request.status, 'pending');
    assert.equal(created.data.request.diff.length, 2);

    const issuerHeaders = await createIssuer(baseUrl, client.tenantId);
    const issuerForbiddenList = await request(baseUrl, '/issuer/api/seller-profile-change-requests?status=pending', {
      headers: issuerHeaders
    });
    assert.equal(issuerForbiddenList.response.status, 403);
    assert.equal(issuerForbiddenList.data.code, 'RBAC_FORBIDDEN');

    const issuerAdminList = await request(baseUrl, '/issuer/api/seller-profile-change-requests?status=pending', {
      headers: jsonHeaders({ 'X-Admin-Key': 'test-admin-key' })
    });
    assert.equal(issuerAdminList.response.status, 200, JSON.stringify(issuerAdminList.data));
    assert.equal(issuerAdminList.data.requests.length, 1);
    assert.equal(issuerAdminList.data.requests[0].id, created.data.request.id);

    const forbidden = await request(baseUrl, '/issuer/api/control-center/commands', {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({
        command: 'seller_profile_change_approve',
        reason: '越权测试',
        payload: { sellerProfileChangeRequestId: created.data.request.id }
      })
    });
    assert.equal(forbidden.response.status, 403);
    assert.equal(forbidden.data.code, 'RBAC_FORBIDDEN');

    const approved = await request(baseUrl, '/issuer/api/control-center/commands', {
      method: 'POST',
      headers: jsonHeaders({ 'X-Admin-Key': 'test-admin-key' }),
      body: JSON.stringify({
        command: 'seller_profile_change_approve',
        operator: '管理员',
        reason: '资料核对通过',
        payload: { sellerProfileChangeRequestId: created.data.request.id }
      })
    });
    assert.equal(approved.response.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.request.status, 'approved');
    assert.equal(approved.data.profile.bankName, '中国银行苏州分行');

    const profile = await request(baseUrl, '/v1/tenant/seller-profile', { headers: client.headers });
    assert.equal(profile.data.profile.bankAccount, '6222000000000000000');

    const second = await request(baseUrl, '/v1/tenant/seller-profile-change-requests', {
      method: 'POST',
      headers: client.headers,
      body: JSON.stringify({ reason: '更换开票人', profile: { drawer: '新开票人' } })
    });
    assert.equal(second.response.status, 201);
    const rejected = await request(baseUrl, '/issuer/api/control-center/commands', {
      method: 'POST',
      headers: jsonHeaders({ 'X-Admin-Key': 'test-admin-key' }),
      body: JSON.stringify({
        command: 'seller_profile_change_reject',
        operator: '管理员',
        reason: '缺少授权证明',
        payload: { sellerProfileChangeRequestId: second.data.request.id }
      })
    });
    assert.equal(rejected.response.status, 200);
    assert.equal(rejected.data.request.status, 'rejected');
    assert.equal(rejected.data.request.rejectReason, '缺少授权证明');

    const list = await request(baseUrl, '/v1/tenant/seller-profile-change-requests', { headers: client.headers });
    assert.equal(list.response.status, 200);
    assert.equal(list.data.requests.length, 2);
    assert.equal(list.data.requests[0].status, 'rejected');
  } finally {
    await close(server);
  }
}

run().then(() => {
  console.log('seller profile change request test passed');
});
