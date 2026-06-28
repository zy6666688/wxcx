const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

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

const { createServer } = require('../src/server');
const { updateBusinessState } = require('../src/repositories/business-repository');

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

async function createReadyRequest(baseUrl, headers, suffix = '') {
  const unitPrice = 106 + (Number(suffix) || (suffix ? String(suffix).length : 0));
  const created = await request(baseUrl, '/v1/invoice-requests', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      invoiceType: '增值税电子普通发票',
      includeTax: true,
      buyer: {
        companyName: '自动化测试客户有限公司',
        taxNumber: '91320594MA21MATURE'
      },
      seller: {
        companyName: '自动化测试销售方有限公司',
        taxNumber: '91320594MA21TE5TA1'
      },
      items: [{
        name: '*现代服务*自动化测试费',
        unit: '项',
        quantity: 1,
        unitPrice,
        taxRate: '6%'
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
    const seller = await request(baseUrl, '/admin/api/tenant/seller-profile', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: preferences.data.account.tenantId,
        companyName: '自动化测试销售方有限公司',
        taxNumber: '91320594MA21TE5TA1',
        address: '苏州市自动化路1号',
        taxpayerType: 'general',
        taxMethod: 'general'
      })
    });
    assert.equal(seller.response.status, 200);
    const readyRequest = await createReadyRequest(baseUrl, clientHeaders);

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

    const paused = await request(baseUrl, `/issuer/api/automation-jobs/${queueRequests[0].job.id}/pause`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '队列测试员', message: '等待资料' })
    });
    assert.equal(paused.response.status, 200);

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
    assert.equal(claimed.data.payload.requestNo, readyRequest.requestNo);
    assert.ok(claimed.data.payload.automationFields.some((field) => field.fieldKey === 'buyer.companyName'));

    const provisioned = await request(baseUrl, '/issuer/api/vm-pool/provision', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ size: 2 })
    });
    assert.equal(provisioned.response.status, 200, JSON.stringify(provisioned.data));
    assert.equal(provisioned.data.dryRun, false);
    assert.equal(provisioned.data.vms.length, 2);

    const vmPool = await request(baseUrl, '/issuer/api/vm-pool', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(vmPool.response.status, 200);
    assert.equal(vmPool.data.environment.ok, true);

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
    assert.equal(flow.data.flow.version, '2026-06-27.v1');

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
    assert.equal(precheckWithoutScreenshot.data.code, 'PRECHECK_SCREENSHOT_REQUIRED');

    const precheck = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/events`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'vm-test-1',
        status: 'precheck_waiting_confirm',
        step: 'precheck',
        fieldComparisonPassed: true,
        screenshotPath: 'C:\\tmp\\precheck.png'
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

    const confirmed = await request(baseUrl, `/issuer/api/automation-jobs/${claimed.data.job.id}/confirm-submit`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '复核开票员' })
    });
    assert.equal(confirmed.response.status, 200);
    assert.equal(confirmed.data.job.status, 'submitting');

    const completed = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/result`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'vm-test-1',
        success: true,
        formalInvoiceNumber: 'AUTO-TEST-001',
        formalInvoiceUrl: 'https://example.test/auto.pdf'
      })
    });
    assert.equal(completed.response.status, 200, JSON.stringify(completed.data));
    assert.equal(completed.data.job.status, 'issued');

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
