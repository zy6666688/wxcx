const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders: adminRequestHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-preproduction-hardening-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.LOCAL_STORAGE_DIR = path.join(temporaryDirectory, 'objects');
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';
process.env.ISSUER_MODE = 'manual';
process.env.FILE_SCAN_MODE = 'warn';
process.env.TAX_PORTAL_SECRET_KEY = Buffer.alloc(32, 9).toString('base64');

const { createServer } = require('../src/server');
const { claimAgentJob, getAgentTaxLoginSecret } = require('../src/automation-agent-service');
const { readBusinessState, updateBusinessState } = require('../src/repositories/business-repository');
const { encryptPassword } = require('../src/tax-portal-secret-service');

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
  return adminRequestHeaders(adminSessionFromLogin(result), 'POST', {
    'Content-Type': 'application/json'
  });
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
      items: [{
        name: '*现代服务*准生产测试费',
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
    const platformHeaders = { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' };
    const seller = await request(baseUrl, '/admin/api/tenant/seller-profile', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: client.account.tenantId,
        companyName: '准生产销售方有限公司',
        taxNumber: '91320594MA1PREPR2X',
        address: '苏州市准生产路1号',
        phone: '0512-88889999',
        bankName: '招商银行苏州分行',
        bankAccount: '6214830210000000000',
        payee: '准生产收款人',
        reviewer: '准生产复核人',
        drawer: '准生产开票人',
        taxpayerType: 'general',
        industry: '现代服务',
        taxRegion: '江苏苏州',
        taxMethod: 'general',
        defaultInvoiceMedium: 'digital',
        defaultInvoiceKind: 'normal',
        defaultBusinessScenario: 'normal'
      })
    });
    assert.equal(seller.response.status, 200, JSON.stringify(seller.data));

    const arbitraryPdfPath = await request(baseUrl, '/issuer/api/automation-samples/pdf', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ pdfPath: 'C:\\Windows\\win.ini', tenantId: 'other-tenant', accountId: 'other-account' })
    });
    assert.equal(arbitraryPdfPath.response.status, 400);
    assert.equal(arbitraryPdfPath.data.code, 'PDF_FILE_REQUIRED');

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

    const missingInvitee = await request(baseUrl, '/admin/api/tenant/invitations', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ roles: ['issuer'] })
    });
    assert.equal(missingInvitee.response.status, 400);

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
    const lockedInvitationRoles = await request(
      baseUrl,
      `/admin/api/tenant/invitations/${acceptedInvitation.data.invitation.id}`,
      {
        method: 'PATCH',
        headers: adminHeaders,
        body: JSON.stringify({ roles: ['tenant_owner'] })
      }
    );
    assert.equal(lockedInvitationRoles.response.status, 409);

    const unauthenticatedAccept = await request(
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
    assert.equal(unauthenticatedAccept.response.status, 401);

    const wrongInvitee = await clientLogin(baseUrl, 'wrong_invitation_account');
    const wrongAccountAccept = await request(
      baseUrl,
      `/admin/api/tenant/invitations/${acceptedInvitation.data.invitation.id}/accept`,
      {
        method: 'POST',
        headers: wrongInvitee.headers,
        body: JSON.stringify({
          inviteCode: acceptedInvitation.data.invitation.inviteCode,
          password: 'InvitePass123'
        })
      }
    );
    assert.equal(wrongAccountAccept.response.status, 403);
    assert.equal(wrongAccountAccept.data.code, 'INVITATION_ACCOUNT_MISMATCH');

    const invitedClient = await clientLogin(baseUrl, 'issuer_accepted');
    const accepted = await request(
      baseUrl,
      `/admin/api/tenant/invitations/${acceptedInvitation.data.invitation.id}/accept`,
      {
        method: 'POST',
        headers: invitedClient.headers,
        body: JSON.stringify({
          inviteCode: acceptedInvitation.data.invitation.inviteCode,
          accountId: 'attempted_invitation_takeover',
          displayName: '不应覆盖邀请显示名',
          roles: ['tenant_owner'],
          password: 'InvitePass123'
        })
      }
    );
    assert.equal(accepted.response.status, 200, JSON.stringify(accepted.data));
    assert.equal(accepted.data.member.accountId, 'issuer_accepted');
    assert.equal(accepted.data.member.displayName, '已接受开票员');
    assert.deepEqual(accepted.data.member.roles, ['issuer']);
    const replayedAccept = await request(
      baseUrl,
      `/admin/api/tenant/invitations/${acceptedInvitation.data.invitation.id}/accept`,
      {
        method: 'POST',
        headers: invitedClient.headers,
        body: JSON.stringify({
          inviteCode: acceptedInvitation.data.invitation.inviteCode,
          password: 'InvitePass123'
        })
      }
    );
    assert.equal(replayedAccept.response.status, 409);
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
    adminSessionFromLogin(acceptedLogin);

    const otherTenantClient = await clientLogin(baseUrl, 'preproduction_tenant_b');
    const otherTenantAdminHeaders = await adminLogin(baseUrl, otherTenantClient.account.tenantId);
    const tenantInjectionAttempt = await request(baseUrl, '/admin/api/members', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        tenantId: otherTenantClient.account.tenantId,
        accountId: otherTenantClient.account.accountId,
        displayName: '跨租户注入测试',
        roles: ['issuer']
      })
    });
    assert.equal(tenantInjectionAttempt.response.status, 201, JSON.stringify(tenantInjectionAttempt.data));
    assert.equal(tenantInjectionAttempt.data.member.tenantId, client.account.tenantId);
    const otherTenantMembers = await request(baseUrl, '/admin/api/members', {
      headers: otherTenantAdminHeaders
    });
    assert.equal(otherTenantMembers.response.status, 200);
    const otherTenantOwner = otherTenantMembers.data.members.find(
      (item) => item.accountId === otherTenantClient.account.accountId
    );
    assert.equal(otherTenantOwner.tenantId, otherTenantClient.account.tenantId);
    assert.equal(otherTenantOwner.roles.includes('tenant_owner'), true);
    assert.equal(otherTenantOwner.roles.includes('issuer'), false);
    const injectedQuotaUpdate = await request(
      baseUrl,
      `/admin/api/accounts/${encodeURIComponent(otherTenantClient.account.accountId)}`,
      {
        method: 'PATCH',
        headers: adminHeaders,
        body: JSON.stringify({ unlimited: true })
      }
    );
    assert.equal(injectedQuotaUpdate.response.status, 404);
    assert.equal(injectedQuotaUpdate.data.code, 'ACCOUNT_NOT_FOUND');
    const ownQuotaUpdate = await request(
      baseUrl,
      `/admin/api/accounts/${encodeURIComponent(client.account.accountId)}`,
      {
        method: 'PATCH',
        headers: adminHeaders,
        body: JSON.stringify({ extraQuota: 1 })
      }
    );
    assert.equal(ownQuotaUpdate.response.status, 200, JSON.stringify(ownQuotaUpdate.data));
    assert.equal(ownQuotaUpdate.data.quota.extraQuota, 1);

    const mixedSupport = await request(baseUrl, '/admin/api/members', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ accountId: 'support-mixed', roles: ['support', 'issuer'] })
    });
    assert.equal(mixedSupport.response.status, 400);
    assert.equal(mixedSupport.data.code, 'SUPPORT_ROLE_EXCLUSIVE');
    const supportMember = await request(baseUrl, '/admin/api/members', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ accountId: 'support-only', roles: ['support'] })
    });
    assert.equal(supportMember.response.status, 201, JSON.stringify(supportMember.data));
    const promotedSupport = await request(baseUrl, `/admin/api/members/${supportMember.data.member.id}`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ roles: ['issuer'] })
    });
    assert.equal(promotedSupport.response.status, 409);
    assert.equal(promotedSupport.data.code, 'SUPPORT_ROLE_PROMOTION_FORBIDDEN');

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
      headers: platformHeaders,
      body: JSON.stringify({
        status: 'pass',
        summary: '测试备份 manifest 已生成',
        manifest: { ok: true, backupRoot: temporaryDirectory }
      })
    });
    assert.equal(backupRun.response.status, 201, JSON.stringify(backupRun.data));

    const restoreDrill = await request(baseUrl, '/admin/api/ops/restore-drills', {
      method: 'POST',
      headers: platformHeaders,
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
      headers: platformHeaders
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

    const otherAccountAttachmentId = 'attachment_same_tenant_other_account';
    await updateBusinessState((store) => {
      store.attachments.unshift({
        id: otherAccountAttachmentId,
        tenantId: client.account.tenantId,
        accountId: 'another_account_in_same_tenant',
        requestId: '',
        fileName: 'other-account.txt',
        mimeType: 'text/plain',
        size: 5,
        source: 'client',
        storageProvider: 'local',
        storagePath: path.join(temporaryDirectory, 'other-account.txt'),
        objectKey: '',
        createdAt: new Date().toISOString()
      });
      return true;
    });
    const ownedAttachments = await request(baseUrl, '/v1/attachments', {
      headers: client.headers
    });
    assert.equal(ownedAttachments.response.status, 200);
    assert.equal(ownedAttachments.data.attachments.some((item) => item.id === otherAccountAttachmentId), false);
    const foreignSameTenantDownload = await rawRequest(
      baseUrl,
      `/v1/attachments/${otherAccountAttachmentId}/download`,
      { headers: { Authorization: `Bearer ${client.token}` } }
    );
    assert.equal(foreignSameTenantDownload.status, 404);

    const readyRequest = await createReadyRequest(baseUrl, client.headers, adminHeaders);
    await updateBusinessState((store) => {
      Object.values(store.sessions)
        .filter((session) => session.accountId === otherTenantClient.account.accountId)
        .forEach((session) => { session.tenantId = client.account.tenantId; });
      return true;
    });
    const forgedAttachment = await request(baseUrl, '/v1/attachments', {
      method: 'POST',
      headers: otherTenantClient.headers,
      body: JSON.stringify({
        requestId: readyRequest.id,
        fileName: 'forged-link.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('same tenant, different account').toString('base64')
      })
    });
    assert.equal(forgedAttachment.response.status, 201, JSON.stringify(forgedAttachment.data));
    assert.equal(forgedAttachment.data.attachment.requestId, '');
    await updateBusinessState((store) => {
      store.attachments.find((item) => item.id === forgedAttachment.data.attachment.id).requestId = readyRequest.id;
      return true;
    });
    const foreignRequestAttachments = await request(
      baseUrl,
      `/v1/attachments?requestId=${encodeURIComponent(readyRequest.id)}`,
      { headers: otherTenantClient.headers }
    );
    assert.equal(foreignRequestAttachments.response.status, 200);
    assert.equal(foreignRequestAttachments.data.attachments.length, 0);
    const ownerRequestAttachments = await request(
      baseUrl,
      `/v1/attachments?requestId=${encodeURIComponent(readyRequest.id)}`,
      { headers: client.headers }
    );
    assert.equal(ownerRequestAttachments.data.attachments.some((item) => (
      item.id === forgedAttachment.data.attachment.id
    )), false);
    const foreignAttachmentAsOwner = await rawRequest(
      baseUrl,
      `/v1/attachments/${forgedAttachment.data.attachment.id}/download`,
      { headers: { Authorization: `Bearer ${client.token}` } }
    );
    assert.equal(foreignAttachmentAsOwner.status, 404);
    const issuerRequestDetail = await request(baseUrl, `/issuer/api/requests/${readyRequest.id}`, {
      headers: adminHeaders
    });
    assert.equal(issuerRequestDetail.response.status, 200, JSON.stringify(issuerRequestDetail.data));
    assert.equal(issuerRequestDetail.data.request.attachments.some((item) => (
      item.id === forgedAttachment.data.attachment.id
    )), false);
    const issuerSameTenantAttachment = await rawRequest(
      baseUrl,
      `/issuer/api/attachments/${forgedAttachment.data.attachment.id}/download`,
      { headers: { Cookie: adminHeaders.Cookie } }
    );
    assert.equal(issuerSameTenantAttachment.status, 200);
    assert.equal(await issuerSameTenantAttachment.text(), 'same tenant, different account');

    const pdfContent = '%PDF-1.4 preproduction invoice file';
    const form = new FormData();
    form.append('role', 'formal_invoice_pdf');
    form.append('file', new Blob([Buffer.from(pdfContent)], {
      type: 'application/pdf'
    }), '正式发票.pdf');

    const uploaded = await rawRequest(baseUrl, `/issuer/api/requests/${readyRequest.id}/files`, {
      method: 'POST',
      headers: {
        Cookie: adminHeaders.Cookie,
        'X-CSRF-Token': adminHeaders['X-CSRF-Token']
      },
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

    const forbiddenArchiveRun = await request(baseUrl, '/admin/api/files/archive-jobs/run', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        fileIds: [uploadedData.file.id]
      })
    });
    assert.equal(forbiddenArchiveRun.response.status, 403);
    assert.equal(forbiddenArchiveRun.data.code, 'RBAC_FORBIDDEN');

    const archiveRun = await request(baseUrl, '/admin/api/files/archive-jobs/run', {
      method: 'POST',
      headers: platformHeaders,
      body: JSON.stringify({
        tenantId: client.account.tenantId,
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

    const secretTenantId = 'security_secret_tenant_a';
    const secretRequestId = 'security_secret_request_a';
    const secretJobId = 'security_secret_job_a';
    await updateBusinessState((store) => {
      store.sellerProfiles = store.sellerProfiles || {};
      store.sellerProfiles[secretTenantId] = {
        taxPortalLogin: {
          account: 'security-tax-account',
          portalUrl: 'https://tax.example.test/login',
          region: 'jiangsu-suzhou',
          loginMode: 'password_sms',
          passwordCipher: encryptPassword('security-tax-password')
        }
      };
      store.invoiceRequests.unshift({
        id: secretRequestId,
        tenantId: secretTenantId,
        productMode: 'full',
        accountId: 'security-client',
        requestNo: 'SECURITY-SECRET-001',
        status: 'ready_to_issue',
        auditTrail: []
      });
      store.automationJobs.unshift({
        id: secretJobId,
        tenantId: secretTenantId,
        invoiceRequestId: secretRequestId,
        agentId: 'security-agent-a',
        vmId: 'security-agent-a',
        region: 'jiangsu-suzhou',
        status: 'vm_assigned',
        leaseExpiresAt: new Date(Date.now() - 1000).toISOString(),
        steps: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      store.vmAgents.push({
        id: 'security-agent-a',
        tenantId: secretTenantId,
        vmId: 'security-agent-a',
        region: 'jiangsu-suzhou',
        status: 'busy',
        currentJobId: secretJobId,
        lastSeenAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }, {
        id: 'security-agent-b',
        tenantId: 'security_secret_tenant_b',
        vmId: 'security-agent-b',
        region: 'jiangsu-suzhou',
        status: 'idle',
        currentJobId: '',
        lastIdleAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      store.automationJobs.unshift({
        id: 'security_pool_job_a',
        tenantId: secretTenantId,
        invoiceRequestId: secretRequestId,
        region: 'jiangsu-suzhou',
        status: 'approved',
        queueOrder: Date.now(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      return true;
    });
    await assert.rejects(
      () => getAgentTaxLoginSecret(secretJobId, {
        agentId: 'security-agent-a',
        agentTenantId: secretTenantId
      }),
      (error) => error.code === 'AGENT_JOB_LEASE_EXPIRED'
    );
    await updateBusinessState((store) => {
      store.automationJobs.find((item) => item.id === secretJobId).leaseExpiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      return true;
    });
    const issuedSecret = await getAgentTaxLoginSecret(secretJobId, {
      agentId: 'security-agent-a',
      agentTenantId: secretTenantId
    });
    assert.equal(issuedSecret.taxPortalLogin.password, 'security-tax-password');
    assert.ok(Date.parse(issuedSecret.expiresAt) > Date.now());
    assert.ok(Date.parse(issuedSecret.expiresAt) <= Date.now() + 60 * 1000);
    await assert.rejects(
      () => getAgentTaxLoginSecret(secretJobId, {
        agentId: 'security-agent-a',
        agentTenantId: secretTenantId
      }),
      (error) => error.code === 'AUTOMATION_TAX_LOGIN_SECRET_ALREADY_ISSUED'
    );
    const foreignTenantClaim = await claimAgentJob({
      agentId: 'security-agent-b',
      agentTenantId: 'security_secret_tenant_b',
      region: 'jiangsu-suzhou'
    });
    assert.equal(foreignTenantClaim.job, null);
    const secretAudit = await readBusinessState();
    assert.equal(secretAudit.invoiceRequestEvents.some((item) => (
      item.invoiceRequestId === secretRequestId
      && item.eventType === 'automation_tax_login_secret_issued'
      && item.operator === 'security-agent-a'
    )), true);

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
