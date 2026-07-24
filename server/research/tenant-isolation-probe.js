'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-tenant-isolation-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.LOCAL_STORAGE_DIR = path.join(temporaryDirectory, 'objects');
process.env.STORAGE_BACKEND = 'json';
process.env.ADMIN_KEY = 'research-admin-key';
process.env.ISSUER_MODE = 'mock';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';

const { createServer } = require('../src/server');

async function call(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('json') ? await response.json() : await response.text();
  return { status: response.status, data, response };
}

async function clientLogin(baseUrl, accountId) {
  const result = await call(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId: `${accountId}_device_12345678`,
      legacyAccountId: accountId
    })
  });
  if (result.status !== 200) throw new Error(`client login failed: ${JSON.stringify(result)}`);
  return {
    tenantId: result.data.account.tenantId,
    headers: {
      Authorization: `Bearer ${result.data.token}`,
      'Content-Type': 'application/json'
    }
  };
}

async function adminLogin(baseUrl, tenantId, accountId) {
  const result = await call(baseUrl, '/admin/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      adminKey: 'research-admin-key',
      tenantId,
      accountId,
      displayName: `研究管理员-${accountId}`
    })
  });
  if (result.status !== 200) throw new Error(`admin login failed: ${JSON.stringify(result)}`);
  const cookie = String(result.response.headers.get('set-cookie') || '').split(';', 1)[0];
  const csrfToken = String(result.data.csrfToken || '');
  if (!cookie || !csrfToken) throw new Error('admin login did not return cookie and CSRF credentials');
  return {
    Cookie: cookie,
    'X-CSRF-Token': csrfToken,
    'Content-Type': 'application/json'
  };
}

async function saveSeller(baseUrl, headers, tenantId, suffix) {
  const result = await call(baseUrl, '/admin/api/tenant/seller-profile', {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      tenantId,
      companyName: `隔离研究销售方${suffix}有限公司`,
      taxNumber: suffix === 'A' ? '91320594MA21ABCD01' : '91320594MA21ABCD02',
      address: `苏州市隔离研究路${suffix}号`,
      phone: '0512-88889999',
      bankName: '研究银行苏州分行',
      bankAccount: `621483021000000000${suffix}`,
      payee: `收款人${suffix}`,
      reviewer: `复核人${suffix}`,
      drawer: `开票人${suffix}`,
      taxpayerType: 'general',
      industry: '现代服务',
      taxRegion: '江苏苏州',
      taxMethod: 'general'
    })
  });
  if (result.status !== 200) throw new Error(`save seller failed: ${JSON.stringify(result)}`);
}

async function createRequest(baseUrl, clientHeaders, attachmentId) {
  const result = await call(baseUrl, '/v1/invoice-requests', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      invoiceType: '增值税电子普通发票',
      includeTax: true,
      buyer: {
        companyName: '隔离研究购买方有限公司',
        taxNumber: '91320594MA21ABCD03'
      },
      items: [{
        name: '*现代服务*隔离研究服务费',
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
        selectedCompanyId: '91320594MA21ABCD03',
        sourceLabel: '隔离研究数据',
        matchStatus: '已核验',
        verifiedAt: '2026-07-09T00:00:00.000Z'
      },
      attachmentIds: [attachmentId]
    })
  });
  if (result.status !== 201) throw new Error(`create request failed: ${JSON.stringify(result)}`);
  return result.data.request;
}

function result(name, actualStatus, expectedStatuses, detail = '') {
  return {
    name,
    expected: expectedStatuses,
    actual: actualStatus,
    secure: expectedStatuses.includes(actualStatus),
    detail
  };
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const tenantA = await clientLogin(baseUrl, 'research_tenant_a');
    const tenantB = await clientLogin(baseUrl, 'research_tenant_b');
    const adminA = await adminLogin(baseUrl, tenantA.tenantId, 'owner_a');
    const adminB = await adminLogin(baseUrl, tenantB.tenantId, 'owner_b');
    const bootstrapHeaders = {
      'X-Admin-Key': 'research-admin-key',
      'Content-Type': 'application/json'
    };
    await saveSeller(baseUrl, bootstrapHeaders, tenantA.tenantId, 'A');
    await saveSeller(baseUrl, bootstrapHeaders, tenantB.tenantId, 'B');

    const attachment = await call(baseUrl, '/v1/attachments', {
      method: 'POST',
      headers: tenantA.headers,
      body: JSON.stringify({
        fileName: 'tenant-a-secret.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('tenant-a-sensitive-material').toString('base64'),
        source: 'production-research'
      })
    });
    if (attachment.status !== 201) throw new Error(`attachment failed: ${JSON.stringify(attachment)}`);
    const requestA = await createRequest(baseUrl, tenantA.headers, attachment.data.attachment.id);

    const checks = [];
    const detailControl = await call(baseUrl, `/issuer/api/requests/${requestA.id}`, { headers: adminB });
    checks.push(result('request detail resource scope control', detailControl.status, [403, 404]));

    const attachmentCrossRead = await call(
      baseUrl,
      `/issuer/api/attachments/${attachment.data.attachment.id}/download`,
      { headers: adminB }
    );
    checks.push(result(
      'issuer attachment cross-tenant download',
      attachmentCrossRead.status,
      [403, 404],
      typeof attachmentCrossRead.data === 'string' ? attachmentCrossRead.data : ''
    ));

    const messageCrossWrite = await call(baseUrl, `/issuer/api/requests/${requestA.id}/messages`, {
      method: 'POST',
      headers: adminB,
      body: JSON.stringify({
        operator: 'tenant-b-operator',
        type: 'action_required',
        title: 'cross-tenant-probe',
        content: 'this must never be delivered'
      })
    });
    checks.push(result('issuer message cross-tenant write', messageCrossWrite.status, [403, 404]));

    await call(baseUrl, `/issuer/api/compliance/reviews/${requestA.id}/approve`, {
      method: 'POST',
      headers: adminA,
      body: JSON.stringify({ operator: 'tenant-a-accountant' })
    });
    const ready = await call(baseUrl, `/issuer/api/requests/${requestA.id}`, {
      method: 'PATCH',
      headers: adminA,
      body: JSON.stringify({ operator: 'tenant-a-issuer', status: 'ready_to_issue' })
    });
    if (ready.status !== 200) throw new Error(`ready transition failed: ${JSON.stringify(ready)}`);

    const providerCrossWrite = await call(baseUrl, `/issuer/api/requests/${requestA.id}/provider-submit`, {
      method: 'POST',
      headers: adminB,
      body: JSON.stringify({ operator: 'tenant-b-operator' })
    });
    checks.push(result('provider submit cross-tenant write', providerCrossWrite.status, [403, 404]));

    const exportB = await call(baseUrl, '/issuer/api/requests/export.csv', { headers: adminB });
    checks.push({
      name: 'issuer export tenant filtering',
      expected: ['tenant A request absent'],
      actual: typeof exportB.data === 'string' && exportB.data.includes(requestA.requestNo)
        ? 'tenant A request present'
        : 'tenant A request absent',
      secure: !(typeof exportB.data === 'string' && exportB.data.includes(requestA.requestNo)),
      detail: ''
    });

    const report = {
      probe: 'tenant-isolation',
      generatedAt: new Date().toISOString(),
      isolatedTempDirectory: temporaryDirectory,
      tenantA: tenantA.tenantId,
      tenantB: tenantB.tenantId,
      checks,
      productionGatePassed: checks.every((item) => item.secure)
    };
    console.log(JSON.stringify(report, null, 2));
    if (!report.productionGatePassed) process.exitCode = 2;
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
