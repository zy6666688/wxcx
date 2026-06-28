const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-preproduction-hardening-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.LOCAL_STORAGE_DIR = path.join(temporaryDirectory, 'objects');
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';
process.env.ISSUER_MODE = 'manual';
process.env.FILE_SCAN_MODE = 'warn';

const { createServer } = require('../src/server');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function rawRequest(baseUrl, pathname, options = {}) {
  return fetch(`${baseUrl}${pathname}`, options);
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
    token: result.data.token,
    account: result.data.account,
    headers: {
      Authorization: `Bearer ${result.data.token}`,
      'Content-Type': 'application/json'
    }
  };
}

async function adminLogin(baseUrl, tenantId) {
  const result = await request(baseUrl, '/admin/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      adminKey: 'test-admin-key',
      tenantId,
      accountId: 'owner',
      displayName: '准生产管理员'
    })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return {
    Authorization: `Bearer ${result.data.token}`,
    'Content-Type': 'application/json'
  };
}

async function createReadyRequest(baseUrl, clientHeaders, adminHeaders) {
  const created = await request(baseUrl, '/v1/invoice-requests', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      invoiceType: '增值税电子普通发票',
      includeTax: true,
      buyer: {
        companyName: '准生产客户有限公司',
        taxNumber: '91320594MA1PREPR1X'
      },
      seller: {
        companyName: '准生产销售方有限公司',
        taxNumber: '91320594MA1PREPR2X'
      },
      items: [{
        name: '*现代服务*准生产测试费',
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
        selectedCompanyId: '91320594MA1PREPR1X',
        sourceLabel: '测试企业查询',
        matchStatus: '已选择：准生产客户有限公司',
        verifiedAt: '2026-06-23T00:00:00.000Z'
      }
    })
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  const approved = await request(baseUrl, `/issuer/api/compliance/reviews/${created.data.request.id}/approve`, {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({ operator: '准生产会计复核' })
  });
  assert.equal(approved.response.status, 200, JSON.stringify(approved.data));
  const ready = await request(baseUrl, `/issuer/api/requests/${created.data.request.id}`, {
    method: 'PATCH',
    headers: adminHeaders,
    body: JSON.stringify({
      operator: '准生产测试员',
      action: 'status_changed',
      status: 'ready_to_issue'
    })
  });
  assert.equal(ready.response.status, 200, JSON.stringify(ready.data));
  return ready.data.request;
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const client = await clientLogin(baseUrl, 'preproduction_client');
    const adminHeaders = await adminLogin(baseUrl, client.account.tenantId);
    const seller = await request(baseUrl, '/admin/api/tenant/seller-profile', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({
        tenantId: client.account.tenantId,
        companyName: '准生产销售方有限公司',
        taxNumber: '91320594MA1PREPR2X',
        address: '苏州市准生产路1号'
      })
    });
    assert.equal(seller.response.status, 200);

    const settings = await request(baseUrl, '/admin/api/tenant/settings', { headers: adminHeaders });
    assert.equal(settings.response.status, 200);
    assert.equal(settings.data.settings.tenantId, client.account.tenantId);

    const updatedSettings = await request(baseUrl, '/admin/api/tenant/settings', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({
        fileRetentionDays: 1800,
        uploadPolicy: { fileScanMode: 'required' },
        providerModes: { issuerMode: 'manual' }
      })
    });
    assert.equal(updatedSettings.response.status, 200);
    assert.equal(updatedSettings.data.settings.fileRetentionDays, 1800);

    const invitation = await request(baseUrl, '/admin/api/tenant/invitations', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        accountId: 'issuer_invited',
        displayName: '受邀开票员',
        roles: ['issuer']
      })
    });
    assert.equal(invitation.response.status, 201);
    assert.ok(invitation.data.invitation.inviteCode);

    const revoked = await request(baseUrl, `/admin/api/tenant/invitations/${invitation.data.invitation.id}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ status: 'revoked' })
    });
    assert.equal(revoked.response.status, 200);
    assert.equal(revoked.data.invitation.status, 'revoked');

    const acceptedInvitation = await request(baseUrl, '/admin/api/tenant/invitations', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        accountId: 'issuer_accepted',
        displayName: '已接受开票员',
        roles: ['issuer']
      })
    });
    assert.equal(acceptedInvitation.response.status, 201);
    const accepted = await request(
      baseUrl,
      `/admin/api/tenant/invitations/${acceptedInvitation.data.invitation.id}/accept`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inviteCode: acceptedInvitation.data.invitation.inviteCode,
          password: 'InvitePass123'
        })
      }
    );
    assert.equal(accepted.response.status, 200, JSON.stringify(accepted.data));
    assert.equal(accepted.data.member.accountId, 'issuer_accepted');
    const acceptedLogin = await request(baseUrl, '/admin/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: client.account.tenantId,
        accountId: 'issuer_accepted',
        password: 'InvitePass123'
      })
    });
    assert.equal(acceptedLogin.response.status, 200, JSON.stringify(acceptedLogin.data));

    const customer = await request(baseUrl, '/admin/api/customers', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        companyName: '准生产归属客户有限公司',
        taxNumber: '91320594MACUSTOM1',
        ownerAccountId: 'owner',
        tags: ['重点客户', '试点']
      })
    });
    assert.equal(customer.response.status, 201, JSON.stringify(customer.data));
    assert.equal(customer.data.customer.tags.length, 2);

    const savedCustomer = await request(baseUrl, `/admin/api/customers/${customer.data.customer.id}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({
        status: 'paused',
        tags: ['重点客户']
      })
    });
    assert.equal(savedCustomer.response.status, 200);
    assert.equal(savedCustomer.data.customer.status, 'paused');

    const backupRun = await request(baseUrl, '/admin/api/ops/backup-runs', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        status: 'pass',
        summary: '测试备份 manifest 已生成',
        manifest: { ok: true, backupRoot: temporaryDirectory }
      })
    });
    assert.equal(backupRun.response.status, 201, JSON.stringify(backupRun.data));

    const restoreDrill = await request(baseUrl, '/admin/api/ops/restore-drills', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        status: 'pass',
        dbVerifyOk: true,
        objectStorageChecked: true,
        invoiceFileDownloadOk: true,
        crossTenantRejected: true
      })
    });
    assert.equal(restoreDrill.response.status, 201, JSON.stringify(restoreDrill.data));

    const opsReports = await request(baseUrl, '/admin/api/ops/reports', {
      headers: adminHeaders
    });
    assert.equal(opsReports.response.status, 200, JSON.stringify(opsReports.data));
    assert.ok(opsReports.data.reports.some((item) => item.type === 'backup'));
    assert.ok(opsReports.data.reports.some((item) => item.type === 'restore_drill'));

    const attachmentForm = new FormData();
    attachmentForm.append('source', 'client-material');
    attachmentForm.append('file', new Blob([Buffer.from('preproduction material')], {
      type: 'text/plain'
    }), 'material.txt');
    const attachment = await rawRequest(baseUrl, '/v1/attachments', {
      method: 'POST',
      headers: { Authorization: `Bearer ${client.token}` },
      body: attachmentForm
    });
    assert.equal(attachment.status, 201, await attachment.text());

    const readyRequest = await createReadyRequest(baseUrl, client.headers, adminHeaders);
    const pdfContent = '%PDF-1.4 preproduction invoice file';
    const form = new FormData();
    form.append('role', 'formal_invoice_pdf');
    form.append('file', new Blob([Buffer.from(pdfContent)], {
      type: 'application/pdf'
    }), '正式发票.pdf');

    const uploaded = await rawRequest(baseUrl, `/issuer/api/requests/${readyRequest.id}/files`, {
      method: 'POST',
      headers: { Authorization: adminHeaders.Authorization },
      body: form
    });
    const uploadedData = await uploaded.json();
    assert.equal(uploaded.status, 201, JSON.stringify(uploadedData));
    assert.equal(uploadedData.file.role, 'formal_invoice_pdf');
    assert.equal(uploadedData.file.scanStatus, 'skipped');
    assert.equal(uploadedData.file.previewStatus, 'available');
    assert.ok(uploadedData.file.retentionUntil);

    const files = await request(baseUrl, `/v1/invoice-requests/${readyRequest.id}/files`, {
      headers: client.headers
    });
    assert.equal(files.response.status, 200);
    assert.equal(files.data.files.length, 1);

    const preview = await rawRequest(baseUrl, `/v1/invoice-files/${uploadedData.file.id}/preview`, {
      headers: { Authorization: `Bearer ${client.token}` }
    });
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get('content-type'), /application\/pdf/);
    assert.equal(await preview.text(), pdfContent);

    const otherClient = await clientLogin(baseUrl, 'preproduction_other_client');
    const forbiddenPreview = await rawRequest(baseUrl, `/v1/invoice-files/${uploadedData.file.id}/preview`, {
      headers: { Authorization: `Bearer ${otherClient.token}` }
    });
    assert.equal(forbiddenPreview.status, 404);

    const archiveRun = await request(baseUrl, '/admin/api/files/archive-jobs/run', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        fileIds: [uploadedData.file.id]
      })
    });
    assert.equal(archiveRun.response.status, 201, JSON.stringify(archiveRun.data));
    assert.equal(archiveRun.data.job.status, 'completed');
    assert.equal(archiveRun.data.archivedFiles.length, 1);

    const archiveJobs = await request(baseUrl, '/admin/api/files/archive-jobs', {
      headers: adminHeaders
    });
    assert.equal(archiveJobs.response.status, 200, JSON.stringify(archiveJobs.data));
    assert.ok(archiveJobs.data.jobs.some((item) => item.id === archiveRun.data.job.id));

    console.log('准生产加固测试通过：租户运营、运维报告、归档任务、multipart 上传、文件预览和跨租户拒绝均正常。');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
