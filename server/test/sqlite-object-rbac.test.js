const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-sqlite-object-rbac-${Date.now()}`);
process.env.STORAGE_BACKEND = 'sqlite';
process.env.SQLITE_DB_FILE = path.join(temporaryDirectory, 'store.sqlite');
process.env.LOCAL_STORAGE_DIR = path.join(temporaryDirectory, 'objects');
process.env.FILE_STORAGE_PROVIDER = 'local';
process.env.DATA_FILE = path.join(temporaryDirectory, 'legacy-store.json');
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';

const { createServer } = require('../src/server');
const { closeSqliteStore } = require('../src/db/sqlite-store');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function rawRequest(baseUrl, pathname, options = {}) {
  return fetch(`${baseUrl}${pathname}`, options);
}

async function listen() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`
  };
}

async function close(server) {
  await new Promise((resolve) => server.close(resolve));
}

async function run() {
  const first = await listen();
  let clientHeaders;
  let requestId;
  let fileId;
  let tenantId;

  try {
    const login = await request(first.baseUrl, '/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'sqlite_client_device_12345678',
        legacyAccountId: 'sqlite_client'
      })
    });
    assert.equal(login.response.status, 200);
    tenantId = login.data.account.tenantId;
    clientHeaders = {
      Authorization: `Bearer ${login.data.token}`,
      'Content-Type': 'application/json'
    };

    const seller = await request(first.baseUrl, '/admin/api/tenant/seller-profile', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId,
        companyName: 'SQLite 测试销售方有限公司',
        taxNumber: '91320594MA21TE5TA1',
        address: '苏州市数据库路1号'
      })
    });
    assert.equal(seller.response.status, 200);

    const created = await request(first.baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({
        invoiceType: '增值税电子普通发票',
        includeTax: true,
        buyer: {
          companyName: 'SQLite 测试客户有限公司',
          taxNumber: '91320594MA21DB002A'
        },
        seller: seller.data.profile,
        items: [{
          name: '*现代服务*数据库测试费',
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
          selectedCompanyId: '91320594MA21DB002A',
          sourceLabel: '测试企业查询',
          matchStatus: '已选择：SQLite 测试客户有限公司',
          verifiedAt: '2026-06-22T00:00:00.000Z'
        }
      })
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    requestId = created.data.request.id;

    const adminLogin = await request(first.baseUrl, '/admin/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adminKey: 'test-admin-key',
        tenantId,
        accountId: 'owner',
        displayName: '权限测试管理员'
      })
    });
    assert.equal(adminLogin.response.status, 200);
    const ownerHeaders = {
      Authorization: `Bearer ${adminLogin.data.token}`,
      'Content-Type': 'application/json'
    };

    const member = await request(first.baseUrl, '/admin/api/members', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        accountId: 'issuer_with_password',
        displayName: '密码登录开票员',
        password: 'IssuerPass123!',
        roles: ['issuer']
      })
    });
    assert.equal(member.response.status, 201);

    const readiness = await request(first.baseUrl, '/admin/api/system/production-readiness', {
      headers: ownerHeaders
    });
    assert.equal(readiness.response.status, 200);
    assert.equal(readiness.data.ok, true);
    assert.ok(Array.isArray(readiness.data.checks));
    assert.ok(readiness.data.checks.some((check) => check.name === 'redis'));

    const issuerLogin = await request(first.baseUrl, '/admin/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId,
        accountId: 'issuer_with_password',
        password: 'IssuerPass123!'
      })
    });
    assert.equal(issuerLogin.response.status, 200);
    const issuerHeaders = {
      Authorization: `Bearer ${issuerLogin.data.token}`,
      'Content-Type': 'application/json'
    };
    const forbiddenMembers = await request(first.baseUrl, '/admin/api/members', {
      headers: issuerHeaders
    });
    assert.equal(forbiddenMembers.response.status, 403);
    assert.equal(forbiddenMembers.data.code, 'RBAC_FORBIDDEN');

    const issuerRequestList = await request(first.baseUrl, '/issuer/api/requests', {
      headers: issuerHeaders
    });
    assert.equal(issuerRequestList.response.status, 200);
    assert.equal(issuerRequestList.data.requests.length, 1);

    const eventController = new AbortController();
    const eventResponse = await fetch(
      `${first.baseUrl}/issuer/events?adminToken=${encodeURIComponent(issuerLogin.data.token)}`,
      { signal: eventController.signal }
    );
    assert.equal(eventResponse.status, 200);
    eventController.abort();

    const forbiddenAccountQuota = await request(first.baseUrl, '/admin/api/accounts', {
      headers: issuerHeaders
    });
    assert.equal(forbiddenAccountQuota.response.status, 403);
    assert.equal(forbiddenAccountQuota.data.code, 'RBAC_FORBIDDEN');

    const uploaded = await request(first.baseUrl, `/issuer/api/requests/${requestId}/files`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        role: 'formal_invoice_pdf',
        fileName: '正式发票.pdf',
        mimeType: 'application/pdf',
        contentBase64: Buffer.from('%PDF-1.4 sqlite object storage test', 'utf8').toString('base64')
      })
    });
    assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data));
    fileId = uploaded.data.file.id;
    assert.equal(uploaded.data.file.role, 'formal_invoice_pdf');
    assert.ok(uploaded.data.file.sha256);

    const clientFiles = await request(first.baseUrl, `/v1/invoice-requests/${requestId}/files`, {
      headers: clientHeaders
    });
    assert.equal(clientFiles.response.status, 200);
    assert.equal(clientFiles.data.files.length, 1);

    const storageHealth = await request(first.baseUrl, '/admin/api/system/storage-health', {
      headers: ownerHeaders
    });
    assert.equal(storageHealth.response.status, 200);
    assert.equal(storageHealth.data.backend, 'sqlite');
    assert.equal(storageHealth.data.usesFormalTables, true);
    assert.ok(storageHealth.data.tables.invoice_requests >= 1);

    const dataIntegrity = await request(first.baseUrl, '/admin/api/system/data-integrity', {
      headers: ownerHeaders
    });
    assert.equal(dataIntegrity.response.status, 200);
    assert.equal(dataIntegrity.data.ok, true, JSON.stringify(dataIntegrity.data));
    assert.equal(dataIntegrity.data.actual.invoiceRequests, 1);
    assert.equal(dataIntegrity.data.actual.invoiceFiles, 1);

    const download = await rawRequest(first.baseUrl, `/v1/invoice-files/${fileId}/download`, {
      headers: { Authorization: clientHeaders.Authorization }
    });
    assert.equal(download.status, 200);
    assert.equal(await download.text(), '%PDF-1.4 sqlite object storage test');

    const issuerDownload = await rawRequest(first.baseUrl, `/issuer/api/invoice-files/${fileId}/download`, {
      headers: { Authorization: ownerHeaders.Authorization }
    });
    assert.equal(issuerDownload.status, 200);
    assert.equal(await issuerDownload.text(), '%PDF-1.4 sqlite object storage test');

    const csv = await rawRequest(first.baseUrl, '/issuer/api/requests/export.csv', {
      headers: { Authorization: ownerHeaders.Authorization }
    });
    assert.equal(csv.status, 200);
    assert.match(await csv.text(), /SQLite 测试客户有限公司/);

    const accountQuota = await request(first.baseUrl, '/admin/api/accounts', {
      headers: ownerHeaders
    });
    assert.equal(accountQuota.response.status, 200);
    assert.ok(Array.isArray(accountQuota.data.accounts));
  } finally {
    await close(first.server);
  }

  const second = await listen();
  try {
    const persisted = await request(second.baseUrl, '/v1/invoice-requests', {
      headers: clientHeaders
    });
    assert.equal(persisted.response.status, 200);
    assert.equal(persisted.data.requests.length, 1);
    assert.equal(persisted.data.requests[0].id, requestId);

    const filesAfterRestart = await request(second.baseUrl, `/v1/invoice-requests/${requestId}/files`, {
      headers: clientHeaders
    });
    assert.equal(filesAfterRestart.response.status, 200);
    assert.equal(filesAfterRestart.data.files[0].id, fileId);
  } finally {
    await close(second.server);
    closeSqliteStore();
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }

  console.log('SQLite/对象存储/RBAC 测试通过：数据持久化、正式发票文件、密码登录和权限拒绝均正常。');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
