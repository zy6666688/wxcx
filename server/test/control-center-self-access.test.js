'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');

const temporaryDirectory = path.join(os.tmpdir(), `control-center-self-access-${Date.now()}`);
const legalDocumentsFile = path.join(temporaryDirectory, 'legal-documents.json');
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';
process.env.AUTH_MODE = 'demo';
process.env.PRODUCT_MODE = 'sample_only';
process.env.BUILD_CHANNEL = 'production_sample_only';
process.env.LEGAL_DOCUMENTS_FILE = legalDocumentsFile;
process.env.PUBLIC_API_HOST = 'api.quchuang.example.cn';
process.env.ADMIN_HOST = 'admin.quchuang.example.cn';
process.env.FILE_SCAN_MODE = 'disabled';

const { createServer } = require('../src/server');
const { readStore, updateStore } = require('../src/store');
const { hashPassword } = require('../src/rbac-service');

function jsonHeaders(token = '') {
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
}

async function request(baseUrl, pathname, options = {}) {
  const adminSurface = pathname === '/admin' || pathname.startsWith('/admin/')
    || pathname === '/issuer' || pathname.startsWith('/issuer/');
  const target = new URL(`${baseUrl}${pathname}`);
  return new Promise((resolve, reject) => {
    const requestHandle = http.request({
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: options.method || 'GET',
      headers: {
        Host: adminSurface ? process.env.ADMIN_HOST : process.env.PUBLIC_API_HOST,
        ...(options.headers || {})
      }
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = {};
        try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { text }; }
        resolve({ response: { status: response.statusCode, headers: response.headers }, data });
      });
    });
    requestHandle.on('error', reject);
    if (options.body) requestHandle.write(options.body);
    requestHandle.end();
  });
}

async function loginClient(baseUrl, accountId) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({
      legacyAccountId: accountId,
      deviceId: `${accountId}_device_12345678`
    })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return {
    accountId: result.data.account.accountId,
    tenantId: result.data.account.tenantId,
    token: result.data.token,
    headers: jsonHeaders(result.data.token)
  };
}

async function loginIssuer(baseUrl, tenantId, accountId, password) {
  return request(baseUrl, '/admin/auth/login', {
    method: 'POST',
    headers: jsonHeaders({ Origin: `https://${process.env.ADMIN_HOST}` }),
    body: JSON.stringify({ tenantId, accountId, password })
  });
}

async function run() {
  await fs.mkdir(temporaryDirectory, { recursive: true });
  await fs.writeFile(legalDocumentsFile, JSON.stringify({
    manifestVersion: 'control-center-self-access-v1',
    documents: [
      {
        documentType: 'service_agreement',
        version: 'v1',
        url: 'https://legal.example.test/service-v1',
        sha256: 'a'.repeat(64)
      },
      {
        documentType: 'privacy_policy',
        version: 'v1',
        url: 'https://legal.example.test/privacy-v1',
        sha256: 'b'.repeat(64)
      }
    ]
  }), 'utf8');

  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const ownerA = await loginClient(baseUrl, 'wechat_owner_a');
    const ownerB = await loginClient(baseUrl, 'wechat_owner_b');
    assert.notEqual(ownerA.tenantId, ownerB.tenantId);

    const platformPasswordHash = await hashPassword('PlatformRoot!2026');
    await updateStore((store) => {
      const now = new Date().toISOString();
      store.tenants.platform = {
        id: 'platform', name: '平台', status: 'active', createdAt: now, updatedAt: now
      };
      store.tenantMembers.push({
        id: 'platform_release_member',
        tenantId: 'platform',
        accountId: 'platform-release',
        displayName: '平台发布负责人',
        status: 'active',
        passwordHash: platformPasswordHash,
        passwordUpdatedAt: now,
        createdAt: now,
        updatedAt: now
      });
      store.invoiceRequests.push({
        id: 'request-owned-by-a',
        requestNo: 'SAMPLE-A-001',
        tenantId: ownerA.tenantId,
        accountId: ownerA.accountId,
        status: 'draft',
        productMode: 'sample_only',
        buyer: { companyName: 'A 租户购方' },
        seller: { companyName: 'A 租户销售方' },
        items: [],
        createdAt: now,
        updatedAt: now
      }, {
        id: 'request-owned-by-b',
        requestNo: 'SAMPLE-B-001',
        tenantId: ownerB.tenantId,
        accountId: ownerB.accountId,
        status: 'draft',
        productMode: 'sample_only',
        buyer: { companyName: 'B 租户购方' },
        seller: { companyName: 'B 租户销售方' },
        items: [],
        createdAt: now,
        updatedAt: now
      });
      store.attachments.push({
        id: 'attachment-owned-by-b',
        requestId: 'request-owned-by-b',
        tenantId: ownerB.tenantId,
        accountId: ownerB.accountId,
        fileName: 'b-only.pdf',
        mimeType: 'application/pdf',
        role: 'customer_attachment',
        scanStatus: 'clean',
        sha256: 'c'.repeat(64),
        size: 12,
        createdAt: now,
        updatedAt: now
      });
      return true;
    });

    const initialA = await request(baseUrl, '/v1/control-center-access', { headers: ownerA.headers });
    assert.equal(initialA.response.status, 200, JSON.stringify(initialA.data));
    assert.deepEqual(initialA.data.access, {
      tenantId: ownerA.tenantId,
      accountId: ownerA.accountId,
      role: 'tenant_owner',
      controlCenterUrl: 'https://admin.quchuang.example.cn/issuer',
      hasPassword: false,
      passwordUpdatedAt: ''
    });
    assert.doesNotMatch(JSON.stringify(initialA.data), /passwordHash|scrypt:/i);

    const initialB = await request(baseUrl, '/v1/control-center-access', { headers: ownerB.headers });
    assert.equal(initialB.response.status, 200, JSON.stringify(initialB.data));
    assert.equal(initialB.data.access.accountId, ownerB.accountId);
    assert.equal(initialB.data.access.tenantId, ownerB.tenantId);

    const weak = await request(baseUrl, '/v1/control-center-access/password', {
      method: 'POST',
      headers: ownerA.headers,
      body: JSON.stringify({ password: 'Weak123!' })
    });
    assert.equal(weak.response.status, 400, JSON.stringify(weak.data));
    assert.equal(weak.data.code, 'CONTROL_CENTER_PASSWORD_WEAK');

    const crossTenant = await request(baseUrl, '/v1/control-center-access/password', {
      method: 'POST',
      headers: ownerA.headers,
      body: JSON.stringify({
        tenantId: ownerB.tenantId,
        accountId: ownerB.accountId,
        password: 'CrossTenant!2026A'
      })
    });
    assert.equal(crossTenant.response.status, 400, JSON.stringify(crossTenant.data));
    assert.equal(crossTenant.data.code, 'SELF_SERVICE_SCOPE_FORBIDDEN');

    const firstPassword = 'QuChuang!2026A';
    const created = await request(baseUrl, '/v1/control-center-access/password', {
      method: 'POST',
      headers: ownerA.headers,
      body: JSON.stringify({ password: firstPassword })
    });
    assert.equal(created.response.status, 200, JSON.stringify(created.data));
    assert.equal(created.data.access.hasPassword, true);
    assert.ok(created.data.access.passwordUpdatedAt);
    assert.doesNotMatch(JSON.stringify(created.data), /passwordHash|scrypt:/i);
    assert.equal(JSON.stringify(created.data).includes(firstPassword), false);

    const issuerLogin = await loginIssuer(
      baseUrl,
      ownerA.tenantId,
      ownerA.accountId,
      firstPassword
    );
    assert.equal(issuerLogin.response.status, 200, JSON.stringify(issuerLogin.data));
    const permissions = issuerLogin.data.permissions || [];
    for (const permission of [
      'invoice.request.view_tenant',
      'invoice.request.review',
      'invoice.request.export'
    ]) assert.equal(permissions.includes(permission), true, permission);
    for (const permission of [
      'invoice.request.issue',
      'invoice.request.manual_intervene',
      'invoice.request.retry',
      'invoice.inventory.manage',
      'tax_reporting.manage',
      'payment.manage',
      'provider.manage'
    ]) assert.equal(permissions.includes(permission), false, permission);

    const issuerHeaders = adminHeaders(adminSessionFromLogin(issuerLogin), 'POST', {
      'Content-Type': 'application/json'
    });
    const tenantList = await request(baseUrl, '/issuer/api/requests', { headers: issuerHeaders });
    assert.equal(tenantList.response.status, 200, JSON.stringify(tenantList.data));
    assert.equal(tenantList.data.requests.some((item) => item.id === 'request-owned-by-a'), true);
    assert.equal(tenantList.data.requests.some((item) => item.id === 'request-owned-by-b'), false);

    const crossDetail = await request(baseUrl, '/issuer/api/requests/request-owned-by-b', {
      headers: issuerHeaders
    });
    assert.equal(crossDetail.response.status, 404, JSON.stringify(crossDetail.data));
    const crossPatch = await request(baseUrl, '/issuer/api/requests/request-owned-by-b/sample', {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: 'A 租户审核员', reason: '越权修改' })
    });
    assert.equal(crossPatch.response.status, 404, JSON.stringify(crossPatch.data));
    const crossAttachment = await request(baseUrl, '/issuer/api/attachments/attachment-owned-by-b/download', {
      headers: issuerHeaders
    });
    assert.equal(crossAttachment.response.status, 404);

    const secondPassword = 'NewQuChuang#2026B';
    const reset = await request(baseUrl, '/v1/control-center-access/password', {
      method: 'POST',
      headers: ownerA.headers,
      body: JSON.stringify({ password: secondPassword })
    });
    assert.equal(reset.response.status, 200, JSON.stringify(reset.data));
    const revoked = await request(baseUrl, '/admin/auth/me', { headers: issuerHeaders });
    assert.equal(revoked.response.status, 401, JSON.stringify(revoked.data));
    const oldPasswordLogin = await loginIssuer(baseUrl, ownerA.tenantId, ownerA.accountId, firstPassword);
    assert.equal(oldPasswordLogin.response.status, 401, JSON.stringify(oldPasswordLogin.data));
    const newPasswordLogin = await loginIssuer(baseUrl, ownerA.tenantId, ownerA.accountId, secondPassword);
    assert.equal(newPasswordLogin.response.status, 200, JSON.stringify(newPasswordLogin.data));
    adminSessionFromLogin(newPasswordLogin);

    const finalStore = await readStore();
    const ownerBMember = finalStore.tenantMembers.find((item) => (
      item.tenantId === ownerB.tenantId && item.accountId === ownerB.accountId
    ));
    assert.equal(ownerBMember.passwordHash, '');
    const platformMember = finalStore.tenantMembers.find((item) => item.id === 'platform_release_member');
    assert.equal(platformMember.passwordHash, platformPasswordHash);
    const credentialAudits = (finalStore.auditEvents || []).filter((item) => (
      item.accountId === ownerA.accountId
      && ['control_center_password_created', 'control_center_password_reset'].includes(item.action)
    ));
    assert.deepEqual(credentialAudits.map((item) => item.action), [
      'control_center_password_created',
      'control_center_password_reset'
    ]);
    assert.equal(credentialAudits.every((item) => item.tenantId === ownerA.tenantId), true);
    assert.doesNotMatch(JSON.stringify(credentialAudits), /passwordHash|scrypt:/i);
    assert.equal(JSON.stringify(credentialAudits).includes(firstPassword), false);
    assert.equal(JSON.stringify(credentialAudits).includes(secondPassword), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run()
  .then(() => console.log('control center self access test passed'))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
