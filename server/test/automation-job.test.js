const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-automation-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';
process.env.AGENT_TOKEN = 'test-agent-token';
process.env.VM_PROVIDER = 'mock';
process.env.RPA_MODE = 'real_submit';
process.env.REAL_TAX_SUBMIT_ENABLED = '1';
process.env.TAX_PORTAL_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');

const { createServer } = require('../src/server');
const { readBusinessState, updateBusinessState } = require('../src/repositories/business-repository');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function clientLogin(baseUrl) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId: 'automation_device_12345678',
      legacyAccountId: 'automation_account'
    })
  });
  assert.equal(result.response.status, 200);
  return {
    Authorization: `Bearer ${result.data.token}`,
    'Content-Type': 'application/json'
  };
}

async function issuerLogin(baseUrl, tenantId, accountId) {
  const result = await request(baseUrl, '/admin/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ adminKey: 'test-admin-key', tenantId, accountId })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return adminHeaders(adminSessionFromLogin(result), 'POST', { 'Content-Type': 'application/json' });
}

async function createReadyRequest(baseUrl, headers, suffix = '') {
  const unitPrice = 106 + (Number(suffix) || (suffix ? String(suffix).length : 0));
  const created = await request(baseUrl, '/v1/invoice-requests', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      invoiceType: '数电票（普通）',
      includeTax: true,
      buyer: {
        companyName: '自动化测试客户有限公司',
        taxNumber: '91320594MA21MATURE'
      },
      items: [{
        name: '*现代服务*自动化测试费',
        unit: '项',
        quantity: 1,
        unitPrice,
        taxRate: '6%',
        taxClassificationCode: '3040603990000000000',
        taxClassificationName: '生产生活服务'
      }],
      totalAmount: unitPrice.toFixed(2),
      buyerMeta: {
        headerType: 'company',
        verified: true,
        selectedCompanyId: '91320594MA21MATURE',
        sourceLabel: '测试企业查询',
        matchStatus: '已选择：自动化测试客户有限公司',
        verifiedAt: '2026-06-27T00:00:00.000Z'
      }
    })
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  const approved = await request(baseUrl, `/issuer/api/compliance/reviews/${created.data.request.id}/approve`, {
    method: 'POST',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ operator: '自动化会计复核' })
  });
  assert.equal(approved.response.status, 200, JSON.stringify(approved.data));
  const ready = await request(baseUrl, `/issuer/api/requests/${created.data.request.id}`, {
    method: 'PATCH',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operator: '自动化测试员',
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
  const agentHeaders = {
    'X-Agent-Token': 'test-agent-token',
    'Content-Type': 'application/json'
  };

  try {
    const clientHeaders = await clientLogin(baseUrl);
    const preferences = await request(baseUrl, '/v1/tenant/preferences', {
      headers: clientHeaders
    });
    assert.equal(preferences.response.status, 200);
    const tenantId = preferences.data.account.tenantId;
    const otherTenantId = 'automation-scope-other-tenant';
    const tenantHeaders = await issuerLogin(baseUrl, tenantId, 'automation-scope-owner');
    const otherTenantHeaders = await issuerLogin(baseUrl, otherTenantId, 'automation-scope-other-owner');
    const seller = await request(baseUrl, '/admin/api/tenant/seller-profile', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId,
        companyName: '自动化测试销售方有限公司',
        taxNumber: '91320594MA21TE5TA1',
        address: '苏州市自动化路1号',
        phone: '0512-88889999',
        bankName: '招商银行苏州分行',
        bankAccount: '6214830210000000000',
        payee: '自动化收款人',
        reviewer: '自动化复核人',
        drawer: '自动化开票人',
        taxpayerType: 'general',
        industry: '现代服务',
        taxRegion: '江苏苏州',
        taxMethod: 'general',
        defaultInvoiceMedium: 'digital',
        defaultInvoiceKind: 'normal',
        defaultBusinessScenario: 'normal',
        taxPortalLogin: {
          account: 'tenant-tax-account',
          region: 'jiangsu-suzhou',
          loginMode: 'password_sms',
          portalUrl: 'https://tax.example.test/login',
          password: 'tenant-tax-password'
        }
      })
    });
    assert.equal(seller.response.status, 200);
    assert.equal(seller.data.profile.taxPortalLogin.hasPassword, true);
    assert.equal(seller.data.profile.taxPortalLogin.password, undefined);
    assert.equal(seller.data.profile.taxPortalLogin.passwordCipher, undefined);
    const credential = await request(baseUrl, '/issuer/api/vm-agents/credential-agent/credential', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId, expiresInDays: 30 })
    });
    assert.equal(credential.response.status, 201, JSON.stringify(credential.data));
    assert.ok(credential.data.token);
    const credentialHeartbeat = await request(baseUrl, '/agent/api/heartbeat', {
      method: 'POST',
      headers: { 'X-Agent-Token': credential.data.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'credential-agent', region: 'jiangsu-suzhou' })
    });
    assert.equal(credentialHeartbeat.response.status, 200, JSON.stringify(credentialHeartbeat.data));
    const rotatedCredential = await request(baseUrl, '/issuer/api/vm-agents/credential-agent/credential', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId, expiresInDays: 30 })
    });
    assert.equal(rotatedCredential.response.status, 201, JSON.stringify(rotatedCredential.data));
    const oldCredentialRejected = await request(baseUrl, '/agent/api/heartbeat', {
      method: 'POST',
      headers: { 'X-Agent-Token': credential.data.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'credential-agent' })
    });
    assert.equal(oldCredentialRejected.response.status, 401);
    const wrongAgentRejected = await request(baseUrl, '/agent/api/heartbeat', {
      method: 'POST',
      headers: { 'X-Agent-Token': rotatedCredential.data.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'another-agent' })
    });
    assert.equal(wrongAgentRejected.response.status, 401);
    const revokedCredential = await request(baseUrl, '/issuer/api/vm-agents/credential-agent/credential', {
      method: 'DELETE',
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(revokedCredential.response.status, 200, JSON.stringify(revokedCredential.data));
    const revokedCredentialRejected = await request(baseUrl, '/agent/api/heartbeat', {
      method: 'POST',
      headers: { 'X-Agent-Token': rotatedCredential.data.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'credential-agent' })
    });
    assert.equal(revokedCredentialRejected.response.status, 401);
    const readyRequest = await createReadyRequest(baseUrl, clientHeaders);
    await updateBusinessState((store) => {
      const request = store.invoiceRequests.find((item) => item.id === readyRequest.id);
      request.taxPortalLogin = { account: '', portalUrl: '', hasPassword: false };
      return true;
    });
    const blockedMissingLogin = await request(baseUrl, `/issuer/api/requests/${readyRequest.id}/automation-jobs`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '自动化测试员', region: 'jiangsu-suzhou' })
    });
    assert.equal(blockedMissingLogin.response.status, 409);
    assert.equal(blockedMissingLogin.data.code, 'AUTOMATION_TAX_LOGIN_CONFIG_MISSING');
    assert.equal(blockedMissingLogin.data.blockingReasons[0].owner, 'system');
    await updateBusinessState((store) => {
      const request = store.invoiceRequests.find((item) => item.id === readyRequest.id);
      request.taxPortalLogin = {
        account: 'tenant-tax-account',
        region: 'jiangsu-suzhou',
        loginMode: 'password_sms',
        portalUrl: 'https://tax.example.test/login',
        hasPassword: true
      };
      return true;
    });

    const expiredRequest = await createReadyRequest(baseUrl, clientHeaders, 'EXPIRE');
    const expiredStarted = await request(baseUrl, `/issuer/api/requests/${expiredRequest.id}/automation-jobs`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '自动化测试员', region: 'jiangsu-suzhou' })
    });
    assert.equal(expiredStarted.response.status, 201, JSON.stringify(expiredStarted.data));
    await updateBusinessState((store) => {
      const approval = store.automationApprovals.find((item) => item.id === expiredStarted.data.approval.id);
      approval.expiresAt = new Date(Date.now() - 1000).toISOString();
      return true;
    });
    const expiredApproval = await request(baseUrl, `/automation/approvals/${expiredStarted.data.approval.token}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: '老板A' })
    });
    assert.equal(expiredApproval.response.status, 409);
    assert.equal(expiredApproval.data.code, 'AUTOMATION_APPROVAL_EXPIRED');
    const expiredEvidence = await request(baseUrl, `/issuer/api/automation-jobs/${expiredStarted.data.job.id}/evidence`, {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(expiredEvidence.response.status, 200);
    assert.equal(expiredEvidence.data.job.status, 'manual_required');
    assert.equal(expiredEvidence.data.approval.status, 'expired');

    const rejectedRequest = await createReadyRequest(baseUrl, clientHeaders, 77);
    const rejectedStarted = await request(baseUrl, `/issuer/api/requests/${rejectedRequest.id}/automation-jobs`, {
      method: 'POST', headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '拒绝测试员', region: 'jiangsu-suzhou' })
    });
    const rejectedDecision = await request(baseUrl, `/automation/approvals/${rejectedStarted.data.approval.token}/decision`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'reject' })
    });
    assert.equal(rejectedDecision.response.status, 200, JSON.stringify(rejectedDecision.data));
    assert.equal(rejectedDecision.data.job.status, 'owner_rejected');
    assert.equal(rejectedDecision.data.approval.status, 'rejected');

    const queueRequests = [];
    for (const suffix of [1, 2, 3]) {
      const ready = await createReadyRequest(baseUrl, clientHeaders, suffix);
      const startedQueue = await request(baseUrl, `/issuer/api/requests/${ready.id}/automation-jobs`, {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ operator: '队列测试员', region: 'jiangsu-suzhou' })
      });
      assert.equal(startedQueue.response.status, 201, JSON.stringify(startedQueue.data));
      const approvedQueue = await request(baseUrl, `/automation/approvals/${startedQueue.data.approval.token}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvedBy: '老板A' })
      });
      assert.equal(approvedQueue.response.status, 200, JSON.stringify(approvedQueue.data));
      queueRequests.push({ request: ready, job: approvedQueue.data.job });
    }
    const firstQueue = await request(baseUrl, '/issuer/api/automation-queue', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(firstQueue.response.status, 200);
    assert.equal(firstQueue.data.summary.queuedCount >= 3, true);
    assert.deepEqual(firstQueue.data.jobs.slice(0, 3).map((job) => job.id), queueRequests.map((item) => item.job.id));
    assert.equal(firstQueue.data.activeJobs.some((job) => job.id === queueRequests[0].job.id), true);

    const batchReady = await createReadyRequest(baseUrl, clientHeaders, 'batch');
    const batchId = 'batch_auto_test';
    const taskId = 'task_auto_1';
    await updateBusinessState((store) => {
      const linked = store.invoiceRequests.find((item) => item.id === batchReady.id);
      linked.source = 'batch';
      linked.sourceBatchId = batchId;
      linked.sourceTaskId = taskId;
      linked.batchSequence = 1;
      store.batches.unshift({
        id: batchId,
        accountId: linked.accountId,
        tenantId: linked.tenantId,
        name: '自动化批量测试',
        status: 'submitted',
        taskCount: 1,
        readyCount: 1,
        invalidCount: 0,
        submittedAt: new Date().toISOString(),
        tasks: [{
          id: taskId,
          sequence: 1,
          status: 'submitted',
          buyerName: linked.buyer.companyName,
          totalAmount: linked.totalAmount,
          invoiceRequestId: linked.id,
          requestNo: linked.requestNo,
          issuerStatus: linked.status
        }]
      });
      return true;
    });
    const batchStarted = await request(baseUrl, `/issuer/api/batches/${batchId}/automation-jobs`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '批量入队员', region: 'jiangsu-suzhou' })
    });
    assert.equal(batchStarted.response.status, 201, JSON.stringify(batchStarted.data));
    assert.equal(batchStarted.data.createdCount, 1);
    const batchStartedAgain = await request(baseUrl, `/issuer/api/batches/${batchId}/automation-jobs`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '批量入队员', region: 'jiangsu-suzhou' })
    });
    assert.equal(batchStartedAgain.data.existingCount, 1);
    const missingPauseReason = await request(baseUrl, `/issuer/api/automation-jobs/${queueRequests[0].job.id}/pause`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: 'queue-test-operator' })
    });
    assert.equal(missingPauseReason.response.status, 400);
    assert.equal(missingPauseReason.data.code, 'MANUAL_REASON_REQUIRED');
    const paused = await request(baseUrl, `/issuer/api/automation-jobs/${queueRequests[0].job.id}/pause`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '队列测试员', message: '等待资料' })
    });
    assert.equal(paused.response.status, 200);
    assert.ok(paused.data.commandId);

    await request(baseUrl, '/agent/api/bootstrap', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'queue-old', region: 'jiangsu-suzhou', status: 'idle' })
    });
    await request(baseUrl, '/agent/api/bootstrap', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'queue-new', region: 'jiangsu-suzhou', status: 'idle' })
    });
    await updateBusinessState((store) => {
      store.vmAgents.filter((agent) => ['queue-old', 'queue-new'].includes(agent.id)).forEach((agent) => {
        agent.tenantId = tenantId;
      });
      store.vmPool.filter((vm) => ['queue-old', 'queue-new'].includes(vm.id)).forEach((vm) => {
        vm.tenantId = tenantId;
      });
      store.vmAgents.find((agent) => agent.id === 'queue-old').lastIdleAt = '2026-06-27T00:00:00.000Z';
      store.vmAgents.find((agent) => agent.id === 'queue-new').lastIdleAt = '2026-06-27T01:00:00.000Z';
      return true;
    });

    const tooNewClaim = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'queue-new', region: 'jiangsu-suzhou' })
    });
    assert.equal(tooNewClaim.response.status, 200);
    assert.equal(tooNewClaim.data.job, null);

    const oldClaim = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'queue-old', region: 'jiangsu-suzhou' })
    });
    assert.equal(oldClaim.response.status, 200, JSON.stringify(oldClaim.data));
    assert.equal(oldClaim.data.job.id, queueRequests[1].job.id);
    const unknownResult = await request(baseUrl, `/agent/api/jobs/${oldClaim.data.job.id}/result`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'queue-old',
        success: false,
        errorCode: 'RPA_TEMPORARY_FAILURE',
        errorMessage: 'Temporary automation failure',
        retryDelayMs: 1000
      })
    });
    assert.equal(unknownResult.response.status, 200, JSON.stringify(unknownResult.data));
    assert.equal(unknownResult.data.job.status, 'result_unknown');
    assert.equal(unknownResult.data.job.retryCount, 0);
    assert.equal(unknownResult.data.job.nextRetryAt, '');
    assert.equal(unknownResult.data.job.errorType, 'unknown');

    const manualRetry = await request(baseUrl, `/issuer/api/automation-jobs/${oldClaim.data.job.id}/retry`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: 'manual-control-test', message: 'retry now' })
    });
    assert.equal(manualRetry.response.status, 409, JSON.stringify(manualRetry.data));
    assert.equal(manualRetry.data.code, 'AUTOMATION_RETRY_STATUS_INVALID');

    const resolvedUnknown = await request(baseUrl, '/issuer/api/control-center/commands', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command: 'resolve_unknown_result',
        jobId: oldClaim.data.job.id,
        operator: 'manual-control-test',
        reason: '已登录税局数字账户人工核对',
        payload: { outcome: 'not_issued', evidenceReference: 'tax-portal-check-001' }
      })
    });
    assert.equal(resolvedUnknown.response.status, 200, JSON.stringify(resolvedUnknown.data));
    assert.equal(resolvedUnknown.data.job.status, 'manual_required');

    await request(baseUrl, `/issuer/api/automation-jobs/${oldClaim.data.job.id}/manual-required`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '队列测试员', message: '释放队列测试任务' })
    });

    const moved = await request(baseUrl, `/issuer/api/automation-jobs/${queueRequests[2].job.id}/queue-move`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '队列测试员', direction: 'up' })
    });
    assert.equal(moved.response.status, 200, JSON.stringify(moved.data));
    const assigned = await request(baseUrl, `/issuer/api/automation-jobs/${queueRequests[2].job.id}/assign-vm`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '队列测试员', agentId: 'queue-new' })
    });
    assert.equal(assigned.response.status, 200, JSON.stringify(assigned.data));
    const wrongAgentClaim = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'queue-old', region: 'jiangsu-suzhou' })
    });
    assert.equal(wrongAgentClaim.response.status, 200);
    assert.equal(wrongAgentClaim.data.job, null);
    const assignedAgentClaim = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'queue-new', region: 'jiangsu-suzhou' })
    });
    assert.equal(assignedAgentClaim.response.status, 200, JSON.stringify(assignedAgentClaim.data));
    assert.equal(assignedAgentClaim.data.job.id, queueRequests[2].job.id);
    const switched = await request(baseUrl, `/issuer/api/automation-jobs/${assignedAgentClaim.data.job.id}/switch-vm`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '队列测试员', agentId: 'queue-old' })
    });
    assert.equal(switched.response.status, 200, JSON.stringify(switched.data));
    assert.equal(switched.data.job.status, 'approved');
    assert.equal(switched.data.job.preferredAgentId, 'queue-old');
    const oldAgentSwitchClaim = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'queue-old', region: 'jiangsu-suzhou' })
    });
    assert.equal(oldAgentSwitchClaim.response.status, 200, JSON.stringify(oldAgentSwitchClaim.data));
    assert.equal(oldAgentSwitchClaim.data.job.id, queueRequests[2].job.id);
    await request(baseUrl, `/issuer/api/automation-jobs/${assignedAgentClaim.data.job.id}/manual-required`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '队列测试员', message: '释放指定 VM 测试任务' })
    });
    await updateBusinessState((store) => {
      store.vmAgents = store.vmAgents.filter((agent) => !['queue-old', 'queue-new'].includes(agent.id));
      store.vmPool = store.vmPool.filter((vm) => !['queue-old', 'queue-new'].includes(vm.id));
      return true;
    });

    const invalidRequest = await createReadyRequest(baseUrl, clientHeaders, 11);
    const invalidStarted = await request(baseUrl, `/issuer/api/requests/${invalidRequest.id}/automation-jobs`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: 'error-split-test', region: 'jiangsu-suzhou' })
    });
    assert.equal(invalidStarted.response.status, 201, JSON.stringify(invalidStarted.data));
    const invalidApproved = await request(baseUrl, `/automation/approvals/${invalidStarted.data.approval.token}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: '鑰佹澘A' })
    });
    assert.equal(invalidApproved.response.status, 200, JSON.stringify(invalidApproved.data));
    const invalidClaim = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'error-data-vm', region: 'jiangsu-suzhou' })
    });
    assert.equal(invalidClaim.response.status, 200, JSON.stringify(invalidClaim.data));
    assert.equal(invalidClaim.data.job.id, invalidApproved.data.job.id);
    const invalidResult = await request(baseUrl, `/agent/api/jobs/${invalidClaim.data.job.id}/result`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'error-data-vm',
        success: false,
        errorType: 'data_invalid',
        errorMessage: '购买方税号格式不正确'
      })
    });
    assert.equal(invalidResult.response.status, 200, JSON.stringify(invalidResult.data));
    assert.equal(invalidResult.data.job.status, 'manual_required');
    assert.equal(invalidResult.data.job.errorType, 'data_invalid');
    await request(baseUrl, `/automation/approvals/${batchStarted.data.results[0].approval.token}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: '批量老板' })
    });
    const batchQueue = await request(baseUrl, `/issuer/api/automation-queue?sourceBatchId=${batchId}`, {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(batchQueue.response.status, 200);
    assert.equal(batchQueue.data.jobs.length, 1);
    assert.equal(batchQueue.data.jobs[0].sourceBatchId, batchId);
    assert.equal(batchQueue.data.jobs[0].batchSequence, 1);
    await request(baseUrl, `/issuer/api/automation-jobs/${batchQueue.data.jobs[0].id}/pause`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '批量入队员', message: '批量过滤测试完成' })
    });
    const missingClassificationReason = await request(baseUrl, `/issuer/api/automation-jobs/${invalidClaim.data.job.id}/error-classification`, {
      method: 'PATCH',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: 'error-split-test', errorType: 'provider_rule' })
    });
    assert.equal(missingClassificationReason.response.status, 400);
    assert.equal(missingClassificationReason.data.code, 'MANUAL_REASON_REQUIRED');
    const classified = await request(baseUrl, `/issuer/api/automation-jobs/${invalidClaim.data.job.id}/error-classification`, {
      method: 'PATCH',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: 'error-split-test', errorType: 'provider_rule', reason: 'Provider rule requires manual review' })
    });
    assert.equal(classified.response.status, 200, JSON.stringify(classified.data));
    assert.equal(classified.data.job.errorType, 'provider_rule');
    await updateBusinessState((store) => {
      store.vmAgents = store.vmAgents.filter((agent) => agent.id !== 'error-data-vm');
      store.vmPool = store.vmPool.filter((vm) => vm.id !== 'error-data-vm');
      return true;
    });

    const authVmRequest = await createReadyRequest(baseUrl, clientHeaders, 12);
    const authVmStarted = await request(baseUrl, `/issuer/api/requests/${authVmRequest.id}/automation-jobs`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: 'error-split-test', region: 'jiangsu-suzhou' })
    });
    assert.equal(authVmStarted.response.status, 201, JSON.stringify(authVmStarted.data));
    const authVmApproved = await request(baseUrl, `/automation/approvals/${authVmStarted.data.approval.token}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: '鑰佹澘A' })
    });
    assert.equal(authVmApproved.response.status, 200, JSON.stringify(authVmApproved.data));
    const authVmClaim = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'auth-paused-vm', region: 'jiangsu-suzhou' })
    });
    assert.equal(authVmClaim.response.status, 200, JSON.stringify(authVmClaim.data));
    assert.equal(authVmClaim.data.job.id, authVmApproved.data.job.id);
    const authVmResult = await request(baseUrl, `/agent/api/jobs/${authVmClaim.data.job.id}/result`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'auth-paused-vm',
        success: false,
        errorType: 'auth_or_vm',
        errorMessage: 'Tax portal login expired'
      })
    });
    assert.equal(authVmResult.response.status, 200, JSON.stringify(authVmResult.data));
    assert.equal(authVmResult.data.job.status, 'manual_required');
    assert.equal(authVmResult.data.job.errorType, 'auth_or_vm');
    const automationVms = await request(baseUrl, '/issuer/api/automation-vms', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(automationVms.response.status, 200, JSON.stringify(automationVms.data));
    assert.equal(automationVms.data.vms.find((vm) => vm.agentId === 'auth-paused-vm').vmPaused, true);
    const pausedClaim = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'auth-paused-vm', region: 'jiangsu-suzhou' })
    });
    assert.equal(pausedClaim.response.status, 200);
    assert.equal(pausedClaim.data.job, null);

    const started = await request(baseUrl, `/issuer/api/requests/${readyRequest.id}/automation-jobs`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '自动化测试员', region: 'jiangsu-suzhou' })
    });
    assert.equal(started.response.status, 201, JSON.stringify(started.data));
    assert.equal(started.data.job.status, 'waiting_owner_approval');
    assert.equal(started.data.approval.channel, 'local');
    assert.ok(started.data.approval.token);

    const emptyClaim = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'vm-test-1', region: 'jiangsu-suzhou' })
    });
    assert.equal(emptyClaim.response.status, 200);
    assert.equal(emptyClaim.data.job, null);

    const approved = await request(baseUrl, `/automation/approvals/${started.data.approval.token}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: '老板A' })
    });
    assert.equal(approved.response.status, 200);
    assert.equal(approved.data.job.status, 'approved');

    const claimed = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'vm-test-1', region: 'jiangsu-suzhou' })
    });
    assert.equal(claimed.response.status, 200, JSON.stringify(claimed.data));
    assert.equal(claimed.data.job.status, 'vm_assigned');
    assert.equal(claimed.data.job.complianceAgentVerdict.status, 'passed');
    assert.equal(claimed.data.job.complianceAgentVerdict.ruleVersion, 'cn-js-suzhou-invoice-2026-01');
    assert.ok(claimed.data.job.complianceAgentSnapshotHash);
    assert.equal(claimed.data.payload.requestNo, readyRequest.requestNo);
    assert.equal(claimed.data.payload.taxPortalLogin.account, 'tenant-tax-account');
    assert.equal(claimed.data.payload.taxPortalLogin.hasPassword, true);
    assert.equal(claimed.data.payload.taxPortalLogin.password, undefined);
    assert.equal(claimed.data.payload.taxPortalLogin.passwordCipher, undefined);
    assert.ok(claimed.data.payload.automationFields.some((field) => field.fieldKey === 'buyer.companyName'));

    const loginSecret = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/tax-login-secret`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'vm-test-1' })
    });
    assert.equal(loginSecret.response.status, 200);
    assert.equal(loginSecret.data.taxPortalLogin.account, 'tenant-tax-account');
    assert.equal(loginSecret.data.taxPortalLogin.password, 'tenant-tax-password');

    const controlled = await request(baseUrl, `/issuer/api/automation-jobs/${claimed.data.job.id}/control`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operator: 'manual-control-test',
        action: 'instruction',
        message: 'Use the latest buyer title from the manual control console.'
      })
    });
    assert.equal(controlled.response.status, 200, JSON.stringify(controlled.data));
    assert.ok(controlled.data.commandId);
    assert.equal(controlled.data.job.controlInstruction, 'Use the latest buyer title from the manual control console.');

    const commandAudit = await request(baseUrl, `/issuer/api/control-center/command-audit?jobId=${encodeURIComponent(claimed.data.job.id)}`, {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(commandAudit.response.status, 200, JSON.stringify(commandAudit.data));
    assert.equal(commandAudit.data.items.some((item) => item.command === 'update_instruction'
      && item.reason === 'Use the latest buyer title from the manual control console.'), true);

    const controlledAgentView = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}?agentId=vm-test-1`, {
      headers: agentHeaders
    });
    assert.equal(controlledAgentView.response.status, 200, JSON.stringify(controlledAgentView.data));
    assert.equal(controlledAgentView.data.job.controlInstruction, 'Use the latest buyer title from the manual control console.');

    const provisioned = await request(baseUrl, '/issuer/api/vm-pool/provision', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ size: 2 })
    });
    assert.equal(provisioned.response.status, 200, JSON.stringify(provisioned.data));
    assert.equal(provisioned.data.command, 'provision_vm_pool');
    assert.ok(provisioned.data.commandId);
    assert.equal(provisioned.data.dryRun, false);
    assert.equal(provisioned.data.vms.length, 2);

    const startedVm = await request(baseUrl, '/issuer/api/vm-pool/invoice-vm-001/start', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: 'vm-pool-legacy-route-test' })
    });
    assert.equal(startedVm.response.status, 200, JSON.stringify(startedVm.data));
    assert.equal(startedVm.data.command, 'start_vm');
    assert.ok(startedVm.data.commandId);

    const resetVm = await request(baseUrl, '/issuer/api/vm-pool/invoice-vm-001/reset', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: 'vm-pool-legacy-route-test' })
    });
    assert.equal(resetVm.response.status, 200, JSON.stringify(resetVm.data));
    assert.equal(resetVm.data.command, 'reset_vm');
    assert.ok(resetVm.data.commandId);

    const vmCommandAudit = await request(baseUrl, '/issuer/api/control-center/command-audit?vmId=invoice-vm-001', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(vmCommandAudit.response.status, 200, JSON.stringify(vmCommandAudit.data));
    assert.equal(vmCommandAudit.data.items.some((item) => item.command === 'provision_vm_pool'), true);
    assert.equal(vmCommandAudit.data.items.some((item) => item.command === 'start_vm'), true);
    assert.equal(vmCommandAudit.data.items.some((item) => item.command === 'reset_vm'), true);

    const vmPool = await request(baseUrl, '/issuer/api/vm-pool', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(vmPool.response.status, 200);
    assert.equal(vmPool.data.environment.ok, true);

    const scopeNow = new Date().toISOString();
    const scopeLease = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const scopeAgentIds = [
      'scope-owned-pause-agent', 'scope-owned-assign-agent', 'scope-owned-next-agent',
      'scope-owned-busy-agent', 'scope-foreign-agent', 'scope-unbound-agent'
    ];
    const scopeVmIds = [
      'scope-owned-pause-vm', 'scope-owned-assign-vm', 'scope-owned-next-vm',
      'scope-owned-busy-vm', 'scope-foreign-vm', 'scope-unbound-vm'
    ];
    const scopeJobIds = [
      'scope-owned-queue-job', 'scope-owned-assign-job', 'scope-foreign-job',
      'scope-unbound-job', 'scope-switch-job', 'scope-tainted-switch-job'
    ];
    await updateBusinessState((store) => {
      store.vmAgents = store.vmAgents || [];
      store.vmPool = store.vmPool || [];
      store.automationJobs = store.automationJobs || [];
      [
        ['scope-owned-pause-agent', 'scope-owned-pause-vm', tenantId, 'idle', ''],
        ['scope-owned-assign-agent', 'scope-owned-assign-vm', tenantId, 'idle', ''],
        ['scope-owned-next-agent', 'scope-owned-next-vm', tenantId, 'idle', ''],
        ['scope-owned-busy-agent', 'scope-owned-busy-vm', tenantId, 'busy', 'scope-switch-job'],
        ['scope-foreign-agent', 'scope-foreign-vm', otherTenantId, 'idle', ''],
        ['scope-unbound-agent', 'scope-unbound-vm', '', 'busy', 'scope-tainted-switch-job']
      ].forEach(([id, vmId, resourceTenantId, status, currentJobId]) => store.vmAgents.push({
        id,
        vmId,
        tenantId: resourceTenantId,
        status,
        currentJobId,
        lastSeenAt: scopeNow,
        lastIdleAt: scopeNow,
        createdAt: scopeNow,
        updatedAt: scopeNow
      }));
      [
        ['scope-owned-pause-vm', 'scope-owned-pause-agent', tenantId, 'idle', 'scope-owned-audit'],
        ['scope-owned-assign-vm', 'scope-owned-assign-agent', tenantId, 'idle', ''],
        ['scope-owned-next-vm', 'scope-owned-next-agent', tenantId, 'idle', ''],
        ['scope-owned-busy-vm', 'scope-owned-busy-agent', tenantId, 'busy', ''],
        ['scope-foreign-vm', 'scope-foreign-agent', otherTenantId, 'idle', 'scope-foreign-audit'],
        ['scope-unbound-vm', 'scope-unbound-agent', '', 'busy', 'scope-unbound-audit']
      ].forEach(([id, agentId, resourceTenantId, status, auditId]) => store.vmPool.push({
        id,
        name: id,
        agentId,
        tenantId: resourceTenantId,
        provider: 'mock',
        status,
        controlCommands: auditId ? [{ commandId: auditId, command: 'pause_vm', vmId: id, createdAt: scopeNow }] : [],
        createdAt: scopeNow,
        updatedAt: scopeNow
      }));
      [
        ['scope-owned-queue-job', tenantId, 'approved', '', '', 9001],
        ['scope-owned-assign-job', tenantId, 'approved', '', '', 9002],
        ['scope-foreign-job', otherTenantId, 'approved', '', '', 9003],
        ['scope-unbound-job', '', 'approved', '', '', 9004],
        ['scope-switch-job', tenantId, 'vm_assigned', 'scope-owned-busy-agent', 'scope-owned-busy-vm', 9005],
        ['scope-tainted-switch-job', tenantId, 'vm_assigned', 'scope-unbound-agent', 'scope-unbound-vm', 9006]
      ].forEach(([id, jobTenantId, status, agentId, vmId, queueOrder]) => store.automationJobs.push({
        id,
        tenantId: jobTenantId,
        invoiceRequestId: '',
        status,
        agentId,
        vmId,
        region: 'jiangsu-suzhou',
        queueOrder,
        leaseExpiresAt: status === 'vm_assigned' ? scopeLease : '',
        steps: [],
        createdAt: scopeNow,
        updatedAt: scopeNow
      }));
      return true;
    });

    const tenantQueue = await request(baseUrl, '/issuer/api/automation-queue', { headers: tenantHeaders });
    assert.equal(tenantQueue.response.status, 200, JSON.stringify(tenantQueue.data));
    assert.equal(tenantQueue.data.jobs.some((job) => job.id === 'scope-owned-queue-job'), true);
    assert.equal(tenantQueue.data.jobs.some((job) => job.id === 'scope-foreign-job' || job.id === 'scope-unbound-job'), false);
    assert.equal(tenantQueue.data.agents.some((agent) => agent.id === 'scope-owned-assign-agent'), true);
    assert.equal(tenantQueue.data.agents.some((agent) => agent.id === 'scope-foreign-agent' || agent.id === 'scope-unbound-agent'), false);

    const tenantVms = await request(baseUrl, '/issuer/api/automation-vms', { headers: tenantHeaders });
    assert.equal(tenantVms.response.status, 200, JSON.stringify(tenantVms.data));
    assert.equal(tenantVms.data.vms.some((vm) => vm.id === 'scope-owned-pause-vm'), true);
    assert.equal(tenantVms.data.vms.some((vm) => vm.id === 'scope-foreign-vm' || vm.id === 'scope-unbound-vm'), false);
    const tenantLegacyPool = await request(baseUrl, '/issuer/api/vm-pool', { headers: tenantHeaders });
    assert.deepEqual(Object.keys(tenantLegacyPool.data.environment).sort(), ['ok', 'provider']);
    assert.equal(tenantLegacyPool.data.vms.some((vm) => vm.id === 'scope-owned-pause-vm'), true);
    assert.equal(tenantLegacyPool.data.vms.some((vm) => vm.id === 'scope-foreign-vm' || vm.id === 'scope-unbound-vm'), false);

    for (const jobId of ['scope-foreign-job', 'scope-unbound-job']) {
      const denied = await request(baseUrl, `/issuer/api/automation-jobs/${jobId}/pause`, {
        method: 'POST', headers: tenantHeaders, body: JSON.stringify({ reason: 'tenant boundary test' })
      });
      assert.equal(denied.response.status, 404, JSON.stringify(denied.data));
    }
    const ownedJobPause = await request(baseUrl, '/issuer/api/automation-jobs/scope-owned-queue-job/pause', {
      method: 'POST', headers: tenantHeaders, body: JSON.stringify({ reason: 'owned pause test' })
    });
    assert.equal(ownedJobPause.response.status, 200, JSON.stringify(ownedJobPause.data));

    for (const agentId of ['scope-foreign-agent', 'scope-unbound-agent']) {
      const denied = await request(baseUrl, '/issuer/api/automation-jobs/scope-owned-assign-job/assign-vm', {
        method: 'POST', headers: tenantHeaders, body: JSON.stringify({ agentId })
      });
      assert.equal(denied.response.status, 404, JSON.stringify(denied.data));
      const platformDenied = await request(baseUrl, '/issuer/api/automation-jobs/scope-owned-assign-job/assign-vm', {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId })
      });
      assert.equal(platformDenied.response.status, 404, JSON.stringify(platformDenied.data));
    }
    const ownedAssign = await request(baseUrl, '/issuer/api/automation-jobs/scope-owned-assign-job/assign-vm', {
      method: 'POST', headers: tenantHeaders, body: JSON.stringify({ agentId: 'scope-owned-assign-agent' })
    });
    assert.equal(ownedAssign.response.status, 200, JSON.stringify(ownedAssign.data));

    for (const agentId of ['scope-foreign-agent', 'scope-unbound-agent']) {
      const denied = await request(baseUrl, '/issuer/api/automation-jobs/scope-switch-job/switch-vm', {
        method: 'POST', headers: tenantHeaders, body: JSON.stringify({ agentId })
      });
      assert.equal(denied.response.status, 404, JSON.stringify(denied.data));
      const platformDenied = await request(baseUrl, '/issuer/api/automation-jobs/scope-switch-job/switch-vm', {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId })
      });
      assert.equal(platformDenied.response.status, 404, JSON.stringify(platformDenied.data));
    }
    const taintedSwitch = await request(baseUrl, '/issuer/api/automation-jobs/scope-tainted-switch-job/switch-vm', {
      method: 'POST', headers: tenantHeaders, body: JSON.stringify({ agentId: 'scope-owned-next-agent' })
    });
    assert.equal(taintedSwitch.response.status, 404, JSON.stringify(taintedSwitch.data));
    const platformTaintedSwitch = await request(baseUrl, '/issuer/api/automation-jobs/scope-tainted-switch-job/switch-vm', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'scope-owned-next-agent' })
    });
    assert.equal(platformTaintedSwitch.response.status, 404, JSON.stringify(platformTaintedSwitch.data));
    const taintedState = await readBusinessState();
    assert.equal(taintedState.automationJobs.find((job) => job.id === 'scope-tainted-switch-job').status, 'vm_assigned');
    assert.equal(taintedState.vmAgents.find((agent) => agent.id === 'scope-unbound-agent').status, 'busy');
    assert.equal(taintedState.vmAgents.find((agent) => agent.id === 'scope-unbound-agent').currentJobId, 'scope-tainted-switch-job');
    const ownedSwitch = await request(baseUrl, '/issuer/api/automation-jobs/scope-switch-job/switch-vm', {
      method: 'POST', headers: tenantHeaders, body: JSON.stringify({ agentId: 'scope-owned-next-agent' })
    });
    assert.equal(ownedSwitch.response.status, 200, JSON.stringify(ownedSwitch.data));

    for (const vmId of ['scope-foreign-vm', 'scope-unbound-vm']) {
      const denied = await request(baseUrl, `/issuer/api/automation-vms/${vmId}/pause`, {
        method: 'POST', headers: tenantHeaders, body: JSON.stringify({ reason: 'tenant boundary test' })
      });
      assert.equal(denied.response.status, 404, JSON.stringify(denied.data));
    }
    const ownedVmPause = await request(baseUrl, '/issuer/api/automation-vms/scope-owned-pause-vm/pause', {
      method: 'POST', headers: tenantHeaders, body: JSON.stringify({ reason: 'owned VM pause test' })
    });
    assert.equal(ownedVmPause.response.status, 200, JSON.stringify(ownedVmPause.data));

    const tenantProvision = await request(baseUrl, '/issuer/api/vm-pool/provision', {
      method: 'POST', headers: tenantHeaders, body: JSON.stringify({ size: 1 })
    });
    assert.equal(tenantProvision.response.status, 403, JSON.stringify(tenantProvision.data));
    assert.equal(tenantProvision.data.code, 'PLATFORM_SCOPE_REQUIRED');
    for (const vmId of ['scope-foreign-vm', 'scope-unbound-vm']) {
      const denied = await request(baseUrl, `/issuer/api/vm-pool/${vmId}/start`, {
        method: 'POST', headers: tenantHeaders, body: JSON.stringify({ operator: 'tenant boundary test' })
      });
      assert.equal(denied.response.status, 404, JSON.stringify(denied.data));
    }
    const ownedVmStart = await request(baseUrl, '/issuer/api/vm-pool/scope-owned-assign-vm/start', {
      method: 'POST', headers: tenantHeaders, body: JSON.stringify({ operator: 'owned VM start test' })
    });
    assert.equal(ownedVmStart.response.status, 200, JSON.stringify(ownedVmStart.data));
    const ownedVmReset = await request(baseUrl, '/issuer/api/vm-pool/scope-owned-assign-vm/reset', {
      method: 'POST', headers: tenantHeaders, body: JSON.stringify({ operator: 'owned VM reset test' })
    });
    assert.equal(ownedVmReset.response.status, 200, JSON.stringify(ownedVmReset.data));

    const ownedVmAudit = await request(baseUrl, '/issuer/api/control-center/command-audit?vmId=scope-owned-pause-vm', { headers: tenantHeaders });
    assert.equal(ownedVmAudit.data.items.some((item) => item.commandId === 'scope-owned-audit'), true);
    for (const vmId of ['scope-foreign-vm', 'scope-unbound-vm']) {
      const hiddenAudit = await request(baseUrl, `/issuer/api/control-center/command-audit?vmId=${vmId}`, { headers: tenantHeaders });
      assert.deepEqual(hiddenAudit.data.items, []);
    }

    const otherTenantQueue = await request(baseUrl, '/issuer/api/automation-queue', { headers: otherTenantHeaders });
    assert.equal(otherTenantQueue.data.jobs.some((job) => job.id === 'scope-foreign-job'), true);
    assert.equal(otherTenantQueue.data.jobs.some((job) => job.id === 'scope-owned-queue-job' || job.id === 'scope-unbound-job'), false);
    const platformPool = await request(baseUrl, '/issuer/api/vm-pool', { headers: { 'X-Admin-Key': 'test-admin-key' } });
    assert.equal(platformPool.data.vms.some((vm) => vm.id === 'scope-foreign-vm'), true);
    assert.equal(platformPool.data.vms.some((vm) => vm.id === 'scope-unbound-vm'), true);

    await updateBusinessState((store) => {
      store.vmAgents = (store.vmAgents || []).filter((item) => !scopeAgentIds.includes(item.id));
      store.vmPool = (store.vmPool || []).filter((item) => !scopeVmIds.includes(item.id));
      store.automationJobs = (store.automationJobs || []).filter((item) => !scopeJobIds.includes(item.id));
      return true;
    });

    const rules = await request(baseUrl, '/issuer/api/automation-rules', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(rules.response.status, 200);
    assert.ok(rules.data.rules.finalSubmit.includes('成功回写前必须开启 RPA_MODE=real_submit 和 REAL_TAX_SUBMIT_ENABLED=1'));

    const preflight = await request(baseUrl, '/issuer/api/automation-preflight?region=jiangsu-suzhou', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(preflight.response.status, 200);
    assert.equal(preflight.data.ok, true);
    assert.ok(preflight.data.checks.some((item) => item.name === 'playwright_browser'));

    const flow = await request(baseUrl, '/issuer/api/automation-flows/jiangsu-suzhou', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(flow.response.status, 200);
    assert.equal(flow.data.flow.version, '2026-07-10.v2');

    const flowValidation = await request(baseUrl, '/issuer/api/automation-flows/jiangsu-suzhou/validate', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(flowValidation.response.status, 200);
    assert.equal(flowValidation.data.validation.ok, true);

    const blockedFill = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/events`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'vm-test-1', status: 'filling', step: 'fill' })
    });
    assert.equal(blockedFill.response.status, 409);
    assert.equal(blockedFill.data.code, 'TAX_AUTH_REQUIRED');
    assert.equal(blockedFill.data.blockingReasons[0].owner, 'issuer');

    const waitingTaxAuth = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/events`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'vm-test-1',
        status: 'waiting_tax_auth',
        step: 'login_waiting',
        screenshotPath: 'C:\\tmp\\login.png'
      })
    });
    assert.equal(waitingTaxAuth.response.status, 200);

    const taxAuth = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/events`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'vm-test-1',
        status: 'filling',
        step: 'tax_auth_passed',
        taxAuthPassed: true
      })
    });
    assert.equal(taxAuth.response.status, 200);
    assert.equal(taxAuth.data.job.taxAuthPassed, true);

    const precheckWithoutScreenshot = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/events`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'vm-test-1',
        status: 'precheck_waiting_confirm',
        step: 'precheck',
        fieldComparisonPassed: true
      })
    });
    assert.equal(precheckWithoutScreenshot.response.status, 409);
    assert.equal(precheckWithoutScreenshot.data.code, 'PRECHECK_EVIDENCE_REQUIRED');
    assert.equal(precheckWithoutScreenshot.data.blockingReasons[0].owner, 'issuer');

    const uploadedPrecheck = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/files`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'vm-test-1',
        role: 'precheck_evidence',
        fileName: 'precheck.png',
        mimeType: 'image/png',
        contentBase64: Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.from('precheck-image')
        ]).toString('base64')
      })
    });
    assert.equal(uploadedPrecheck.response.status, 201, JSON.stringify(uploadedPrecheck.data));
    const precheck = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/events`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'vm-test-1',
        status: 'precheck_waiting_confirm',
        step: 'precheck',
        fieldComparisonPassed: true,
        evidenceFileId: uploadedPrecheck.data.file.id
      })
    });
    assert.equal(precheck.response.status, 200);
    assert.equal(precheck.data.job.status, 'precheck_waiting_confirm');

    const evidence = await request(baseUrl, `/issuer/api/automation-jobs/${claimed.data.job.id}/evidence`, {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(evidence.response.status, 200);
    assert.ok(evidence.data.fieldSnapshot.some((field) => field.fieldKey === 'buyer.companyName'));
    assert.equal(evidence.data.fieldComparison.passed, true);
    assert.equal(evidence.data.evidence.some((item) => item.file && item.file.id === uploadedPrecheck.data.file.id), true);

    const prematureResult = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/result`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'vm-test-1',
        success: true,
        formalInvoiceNumber: 'AUTO-TEST-001',
        formalInvoiceUrl: 'https://example.test/auto.pdf'
      })
    });
    assert.equal(prematureResult.response.status, 409);
    assert.equal(prematureResult.data.code, 'FINAL_CONFIRM_REQUIRED');
    assert.equal(prematureResult.data.blockingReasons[0].owner, 'issuer');

    const confirmed = await request(baseUrl, `/issuer/api/automation-jobs/${claimed.data.job.id}/confirm-submit`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '复核开票员' })
    });
    assert.equal(confirmed.response.status, 200, JSON.stringify(confirmed.data));
    assert.equal(confirmed.data.job.status, 'submitting');
    assert.equal(confirmed.data.job.submitPermitId, undefined);
    const authorizedAgentView = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}?agentId=vm-test-1`, { headers: agentHeaders });
    assert.equal(authorizedAgentView.response.status, 200, JSON.stringify(authorizedAgentView.data));
    assert.ok(authorizedAgentView.data.submitAuthorization.submitPermitId);

    const missingFormalFile = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/result`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'vm-test-1',
        success: true,
        submitPermitId: authorizedAgentView.data.submitAuthorization.submitPermitId,
        formalInvoiceNumber: 'AUTO-TEST-001'
      })
    });
    assert.equal(missingFormalFile.response.status, 409);
    assert.equal(missingFormalFile.data.code, 'ISSUER_PROVIDER_INVALID_RESPONSE');
    assert.equal(missingFormalFile.data.blockingReasons[0].owner, 'system');

    const uploadedResultEvidence = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/files`, {
      method: 'POST', headers: agentHeaders, body: JSON.stringify({
        agentId: 'vm-test-1', role: 'result_evidence', fileName: 'issued.png', mimeType: 'image/png',
        contentBase64: Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.from('issued-result')
        ]).toString('base64')
      })
    });
    assert.equal(uploadedResultEvidence.response.status, 201, JSON.stringify(uploadedResultEvidence.data));
    const uploadedFormalFile = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/files`, {
      method: 'POST', headers: agentHeaders, body: JSON.stringify({
        agentId: 'vm-test-1', role: 'formal_invoice_pdf', fileName: 'AUTO-TEST-001.pdf', mimeType: 'application/pdf',
        contentBase64: Buffer.from('%PDF-1.4 test').toString('base64')
      })
    });
    assert.equal(uploadedFormalFile.response.status, 201, JSON.stringify(uploadedFormalFile.data));
    const completed = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/result`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'vm-test-1',
        success: true,
        submitPermitId: authorizedAgentView.data.submitAuthorization.submitPermitId,
        formalInvoiceNumber: 'AUTO-TEST-001',
        formalInvoiceFileIds: [uploadedFormalFile.data.file.id],
        resultEvidenceFileId: uploadedResultEvidence.data.file.id
      })
    });
    assert.equal(completed.response.status, 200, JSON.stringify(completed.data));
    assert.equal(completed.data.job.status, 'issued');
    const reusedPermit = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/result`, {
      method: 'POST', headers: agentHeaders, body: JSON.stringify({
        agentId: 'vm-test-1', success: true,
        submitPermitId: authorizedAgentView.data.submitAuthorization.submitPermitId,
        formalInvoiceNumber: 'AUTO-TEST-002', formalInvoiceFileIds: [uploadedFormalFile.data.file.id],
        resultEvidenceFileId: uploadedResultEvidence.data.file.id
      })
    });
    assert.equal(reusedPermit.response.status, 409);
    assert.equal(reusedPermit.data.code, 'AUTOMATION_LATE_RESULT_CONFLICT');

    const detail = await request(baseUrl, `/issuer/api/requests/${readyRequest.id}`, {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(detail.response.status, 200);
    assert.equal(detail.data.request.status, 'issued');
    assert.equal(detail.data.request.formalInvoiceNumber, 'AUTO-TEST-001');

    console.log('自动化任务测试通过：老板授权、VM 领取、税务验证门禁、最终确认和结果回写均正常。');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
