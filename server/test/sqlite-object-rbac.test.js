const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');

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
const { updateBusinessState } = require('../src/repositories/business-repository');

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
        address: '苏州市数据库路1号',
        phone: '0512-88889999',
        bankName: '招商银行苏州分行',
        bankAccount: '6214830210000000000',
        payee: '数据库收款人',
        reviewer: '数据库复核人',
        drawer: '数据库开票人',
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
        items: [{
          name: '*现代服务*数据库测试费',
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
    const ownerHeaders = adminHeaders(adminSessionFromLogin(adminLogin), 'POST', {
      'Content-Type': 'application/json'
    });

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

    const financeMember = await request(first.baseUrl, '/admin/api/members', {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        accountId: 'finance_manager_with_password',
        displayName: 'Manual Intervention Manager',
        password: 'FinancePass123!',
        roles: ['finance_manager']
      })
    });
    assert.equal(financeMember.response.status, 201);

    const readiness = await request(first.baseUrl, '/admin/api/system/production-readiness', {
      headers: ownerHeaders
    });
    assert.equal(readiness.response.status, 403);
    assert.equal(readiness.data.code, 'RBAC_FORBIDDEN');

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
    assert.equal(issuerLogin.data.permissions.includes('invoice.request.manual_intervene'), false);
    const issuerSession = adminSessionFromLogin(issuerLogin);
    const issuerHeaders = adminHeaders(issuerSession, 'POST', { 'Content-Type': 'application/json' });
    const financeLogin = await request(first.baseUrl, '/admin/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId,
        accountId: 'finance_manager_with_password',
        password: 'FinancePass123!'
      })
    });
    assert.equal(financeLogin.response.status, 200);
    assert.ok(financeLogin.data.permissions.includes('invoice.request.manual_intervene'));
    const financeHeaders = adminHeaders(adminSessionFromLogin(financeLogin), 'POST', {
      'Content-Type': 'application/json'
    });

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

    const controlTasks = await request(first.baseUrl, '/issuer/api/control-center/tasks?sort=created_desc', {
      headers: issuerHeaders
    });
    assert.equal(controlTasks.response.status, 200, JSON.stringify(controlTasks.data));
    assert.equal(controlTasks.data.tasks.length, 1);
    assert.equal(controlTasks.data.tasks[0].id, requestId);
    assert.equal(controlTasks.data.tasks[0].lane, 'new');

    const assignedControlTask = await request(first.baseUrl, `/issuer/api/control-center/tasks/${requestId}/assign`, {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: 'issuer-rbac-test', assignedOperator: 'issuer-rbac-test' })
    });
    assert.equal(assignedControlTask.response.status, 200, JSON.stringify(assignedControlTask.data));
    assert.equal(assignedControlTask.data.task.assignedOperator, 'issuer-rbac-test');

    const prioritizedControlTask = await request(first.baseUrl, `/issuer/api/control-center/tasks/${requestId}/priority`, {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: 'issuer-rbac-test', priority: 88 })
    });
    assert.equal(prioritizedControlTask.response.status, 200, JSON.stringify(prioritizedControlTask.data));
    assert.equal(prioritizedControlTask.data.task.priority, 88);

    const controlMetrics = await request(first.baseUrl, '/issuer/api/control-center/metrics', {
      headers: issuerHeaders
    });
    assert.equal(controlMetrics.response.status, 200, JSON.stringify(controlMetrics.data));
    assert.equal(controlMetrics.data.metrics.total, 1);

    const claimedControlTask = await request(first.baseUrl, `/issuer/api/control-center/tasks/${requestId}/claim`, {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: 'issuer-rbac-test' })
    });
    assert.equal(claimedControlTask.response.status, 200, JSON.stringify(claimedControlTask.data));
    assert.equal(claimedControlTask.data.task.claimedBy, 'issuer-rbac-test');

    const releasedControlTask = await request(first.baseUrl, `/issuer/api/control-center/tasks/${requestId}/release`, {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: 'issuer-rbac-test' })
    });
    assert.equal(releasedControlTask.response.status, 200, JSON.stringify(releasedControlTask.data));
    assert.equal(releasedControlTask.data.task.claimedBy, '');

    const bulkControlTask = await request(first.baseUrl, '/issuer/api/control-center/tasks/bulk', {
      method: 'PATCH',
      headers: financeHeaders,
      body: JSON.stringify({ operator: 'finance-rbac-test', action: 'claim', ids: [requestId] })
    });
    assert.equal(bulkControlTask.response.status, 200, JSON.stringify(bulkControlTask.data));
    assert.equal(bulkControlTask.data.updatedCount, 1);
    assert.equal(bulkControlTask.data.tasks[0].claimedBy, 'finance-rbac-test');

    const commandRelease = await request(first.baseUrl, '/issuer/api/control-center/commands', {
      method: 'POST',
      headers: financeHeaders,
      body: JSON.stringify({ operator: 'finance-rbac-test', command: 'release', requestId })
    });
    assert.equal(commandRelease.response.status, 200, JSON.stringify(commandRelease.data));
    assert.ok(commandRelease.data.commandId);
    assert.equal(commandRelease.data.task.claimedBy, '');

    const commandPriority = await request(first.baseUrl, '/issuer/api/control-center/commands', {
      method: 'POST',
      headers: financeHeaders,
      body: JSON.stringify({
        operator: 'finance-rbac-test',
        command: 'set_priority',
        requestId,
        payload: { priority: 77 }
      })
    });
    assert.equal(commandPriority.response.status, 200, JSON.stringify(commandPriority.data));
    assert.equal(commandPriority.data.task.priority, 77);

    const commandMissingReason = await request(first.baseUrl, '/issuer/api/control-center/commands', {
      method: 'POST',
      headers: financeHeaders,
      body: JSON.stringify({ operator: 'finance-rbac-test', command: 'pause_vm', vmId: 'missing-vm' })
    });
    assert.equal(commandMissingReason.response.status, 400);
    assert.equal(commandMissingReason.data.code, 'MANUAL_REASON_REQUIRED');

    const rejectedQueryToken = await request(
      first.baseUrl,
      `/issuer/events?adminToken=${encodeURIComponent(issuerSession.cookie.split('=')[1])}`
    );
    assert.equal(rejectedQueryToken.response.status, 401);
    assert.equal(rejectedQueryToken.data.code, 'AUTH_REQUIRED');

    const ignoredQueryLogout = await request(
      first.baseUrl,
      `/admin/auth/logout?adminToken=${encodeURIComponent(issuerSession.cookie.split('=')[1])}`,
      { method: 'POST' }
    );
    assert.equal(ignoredQueryLogout.response.status, 401);
    assert.equal(ignoredQueryLogout.data.code, 'AUTH_REQUIRED');
    const stillAuthenticated = await request(first.baseUrl, '/admin/auth/me', { headers: issuerHeaders });
    assert.equal(stillAuthenticated.response.status, 200);

    const eventController = new AbortController();
    const eventResponse = await fetch(`${first.baseUrl}/issuer/events`, {
      headers: issuerHeaders,
      signal: eventController.signal
    });
    assert.equal(eventResponse.status, 200);
    eventController.abort();

    const forbiddenAccountQuota = await request(first.baseUrl, '/admin/api/accounts', {
      headers: issuerHeaders
    });
    assert.equal(forbiddenAccountQuota.response.status, 403);
    assert.equal(forbiddenAccountQuota.data.code, 'RBAC_FORBIDDEN');

    for (const pathname of [
      '/issuer/api/automation-jobs/missing_job/confirm-submit',
      '/issuer/api/automation-jobs/missing_job/manual-required',
      '/issuer/api/automation-jobs/missing_job/control'
    ]) {
      const issuerManualIntervene = await request(first.baseUrl, pathname, {
        method: 'POST',
        headers: issuerHeaders,
        body: JSON.stringify({ operator: 'issuer-rbac-test', action: 'instruction', message: 'rbac control test' })
      });
      if (pathname.endsWith('/confirm-submit')) {
        assert.equal(issuerManualIntervene.response.status, 404);
      } else {
        assert.equal(issuerManualIntervene.response.status, 403);
        assert.equal(issuerManualIntervene.data.code, 'RBAC_FORBIDDEN');
      }

      const allowedManualIntervene = await request(first.baseUrl, pathname, {
        method: 'POST',
        headers: financeHeaders,
        body: JSON.stringify({ operator: 'finance-rbac-test', action: 'instruction', message: 'rbac control test' })
      });
      assert.equal(allowedManualIntervene.response.status, 404);
    }

    const issuerExceptionResolve = await request(first.baseUrl, '/issuer/api/exception-tasks/missing_exception/resolve', {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: 'issuer-rbac-test' })
    });
    assert.equal(issuerExceptionResolve.response.status, 403);
    assert.equal(issuerExceptionResolve.data.code, 'RBAC_FORBIDDEN');

    const allowedExceptionResolve = await request(first.baseUrl, '/issuer/api/exception-tasks/missing_exception/resolve', {
      method: 'PATCH',
      headers: financeHeaders,
      body: JSON.stringify({ operator: 'finance-rbac-test', reason: 'close missing exception test' })
    });
    assert.equal(allowedExceptionResolve.response.status, 404);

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

    const complianceApproved = await request(first.baseUrl, `/issuer/api/compliance/reviews/${requestId}/approve`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ operator: 'rbac-reviewer' })
    });
    assert.equal(complianceApproved.response.status, 200, JSON.stringify(complianceApproved.data));

    const readyToIssue = await request(first.baseUrl, `/issuer/api/requests/${requestId}`, {
      method: 'PATCH',
      headers: ownerHeaders,
      body: JSON.stringify({
        operator: 'rbac-reviewer',
        action: 'status_changed',
        status: 'ready_to_issue'
      })
    });
    assert.equal(readyToIssue.response.status, 200, JSON.stringify(readyToIssue.data));

    const requestStatusId = 'request_status_transition_rbac';
    const issueFailedStatusId = 'request_status_transition_failed_rbac';
    const exceptionTaskId = 'exception_task_rbac';
    await updateBusinessState((store) => {
      const source = store.invoiceRequests.find((item) => item.id === requestId);
      store.invoiceRequests.unshift({
        ...JSON.parse(JSON.stringify(source)),
        id: requestStatusId,
        requestNo: 'REQ-STATUS-RBAC',
        status: 'ready_to_issue',
        statusLabel: '待开票',
        auditTrail: []
      }, {
        ...JSON.parse(JSON.stringify(source)),
        id: issueFailedStatusId,
        requestNo: 'REQ-STATUS-FAILED-RBAC',
        status: 'ready_to_issue',
        statusLabel: '待开票',
        auditTrail: []
      });
      store.exceptionTasks = store.exceptionTasks || [];
      store.exceptionTasks.unshift({
        id: exceptionTaskId,
        tenantId,
        invoiceRequestId: requestId,
        type: 'provider',
        code: 'RBAC_EXCEPTION',
        status: 'open',
        message: 'exception command audit test',
        userMessage: '',
        operatorSuggestion: '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      return true;
    });

    const issuedTransition = await request(first.baseUrl, `/issuer/api/requests/${requestStatusId}`, {
      method: 'PATCH',
      headers: financeHeaders,
      body: JSON.stringify({
        operator: 'finance-rbac-test',
        status: 'issued',
        formalInvoiceNumber: 'RBAC-STATUS-001',
        formalInvoiceUrl: 'https://example.test/rbac-status.pdf'
      })
    });
    assert.equal(issuedTransition.response.status, 200, JSON.stringify(issuedTransition.data));
    assert.ok(issuedTransition.data.commandId);
    assert.equal(issuedTransition.data.request.status, 'issued');

    const issueFailedTransition = await request(first.baseUrl, `/issuer/api/requests/${issueFailedStatusId}`, {
      method: 'PATCH',
      headers: financeHeaders,
      body: JSON.stringify({
        operator: 'finance-rbac-test',
        status: 'issue_failed',
        issueFailureReason: 'manual fallback failed'
      })
    });
    assert.equal(issueFailedTransition.response.status, 200, JSON.stringify(issueFailedTransition.data));
    assert.ok(issueFailedTransition.data.commandId);
    assert.equal(issueFailedTransition.data.request.status, 'issue_failed');
    await updateBusinessState((store) => {
      store.invoiceRequests = store.invoiceRequests.filter((item) => ![requestStatusId, issueFailedStatusId].includes(item.id));
      return true;
    });

    const exceptionForbidden = await request(first.baseUrl, `/issuer/api/exception-tasks/${exceptionTaskId}/resolve`, {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: 'issuer-rbac-test', reason: 'must be rejected by RBAC' })
    });
    assert.equal(exceptionForbidden.response.status, 403);
    assert.equal(exceptionForbidden.data.code, 'RBAC_FORBIDDEN');

    const exceptionMissingReason = await request(first.baseUrl, `/issuer/api/exception-tasks/${exceptionTaskId}/resolve`, {
      method: 'PATCH',
      headers: financeHeaders,
      body: JSON.stringify({ operator: 'finance-rbac-test', resolution: 'closed without reason' })
    });
    assert.equal(exceptionMissingReason.response.status, 400);
    assert.equal(exceptionMissingReason.data.code, 'MANUAL_REASON_REQUIRED');

    const exceptionResolved = await request(first.baseUrl, `/issuer/api/exception-tasks/${exceptionTaskId}/resolve`, {
      method: 'PATCH',
      headers: financeHeaders,
      body: JSON.stringify({
        operator: 'finance-rbac-test',
        resolution: 'checked and closed',
        reason: 'operator confirmed exception is resolved'
      })
    });
    assert.equal(exceptionResolved.response.status, 200, JSON.stringify(exceptionResolved.data));
    assert.ok(exceptionResolved.data.commandId);
    assert.equal(exceptionResolved.data.task.status, 'resolved');

    const exceptionAudit = await request(first.baseUrl, `/issuer/api/control-center/command-audit?exceptionTaskId=${exceptionTaskId}`, {
      headers: issuerHeaders
    });
    assert.equal(exceptionAudit.response.status, 200, JSON.stringify(exceptionAudit.data));
    assert.equal(exceptionAudit.data.items.some((item) => item.command === 'resolve_exception_task'
      && item.exceptionTaskId === exceptionTaskId), true);

    const issueJobId = 'issue_job_manual_intervene_rbac';
    await updateBusinessState((store) => {
      store.invoiceJobs = store.invoiceJobs || [];
      store.invoiceJobs.unshift({
        id: issueJobId,
        tenantId,
        invoiceRequestId: requestId,
        provider: 'manual',
        providerTaskId: '',
        status: 'failed',
        attemptCount: 1,
        idempotencyKey: 'manual-intervene-rbac-test',
        lastErrorCode: 'AUTOMATION_FAILED',
        lastErrorMessage: 'VM failed, waiting for manual intervention',
        nextRetryAt: '',
        submittedAt: new Date().toISOString(),
        completedAt: '',
        createdBy: 'rbac-test',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      return true;
    });

    const manualCompleteForbidden = await request(first.baseUrl, `/issuer/api/issue-jobs/${issueJobId}/manual-complete`, {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({
        operator: 'issuer-rbac-test',
        formalInvoiceNumber: 'RBAC-MANUAL-001',
        formalInvoiceFileId: fileId,
        reason: 'must be rejected by RBAC'
      })
    });
    assert.equal(manualCompleteForbidden.response.status, 403);
    assert.equal(manualCompleteForbidden.data.code, 'RBAC_FORBIDDEN');

    const manualCompleteMissingReason = await request(first.baseUrl, `/issuer/api/issue-jobs/${issueJobId}/manual-complete`, {
      method: 'POST',
      headers: financeHeaders,
      body: JSON.stringify({
        operator: 'finance-rbac-test',
        formalInvoiceNumber: 'RBAC-MANUAL-001',
        formalInvoiceFileId: fileId
      })
    });
    assert.equal(manualCompleteMissingReason.response.status, 400);
    assert.equal(manualCompleteMissingReason.data.code, 'MANUAL_REASON_REQUIRED');

    const manualCompleted = await request(first.baseUrl, `/issuer/api/issue-jobs/${issueJobId}/manual-complete`, {
      method: 'POST',
      headers: financeHeaders,
      body: JSON.stringify({
        operator: 'finance-rbac-test',
        formalInvoiceNumber: 'RBAC-MANUAL-001',
        formalInvoiceFileId: fileId,
        reason: 'VM failed; manual official invoice uploaded'
      })
    });
    assert.equal(manualCompleted.response.status, 200, JSON.stringify(manualCompleted.data));
    assert.ok(manualCompleted.data.commandId);
    assert.equal(manualCompleted.data.request.status, 'issued');
    assert.equal(manualCompleted.data.job.status, 'manual_completed');

    const manualCompleteAudit = await request(first.baseUrl, `/issuer/api/control-center/command-audit?jobId=${issueJobId}`, {
      headers: issuerHeaders
    });
    assert.equal(manualCompleteAudit.response.status, 200, JSON.stringify(manualCompleteAudit.data));
    assert.equal(manualCompleteAudit.data.items.some((item) => item.command === 'manual_complete_issue_job'
      && item.jobId === issueJobId), true);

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
      headers: { Cookie: ownerHeaders.Cookie }
    });
    assert.equal(issuerDownload.status, 200);
    assert.equal(await issuerDownload.text(), '%PDF-1.4 sqlite object storage test');

    const csv = await rawRequest(first.baseUrl, '/issuer/api/requests/export.csv', {
      headers: { Cookie: ownerHeaders.Cookie }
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
