'use strict';

const config = require('../config');
const { readJson, sendJson } = require('../http-utils');
const { runIdempotentCommand } = require('../idempotency-service');
const {
  decideAutomationByToken,
  claimAgentJob,
  completeAgentJob,
  createAutomationJob,
  getAutomationJobEvidence,
  getAgentJob,
  getAgentTaxLoginSecret,
  listAutomationVms,
  listAutomationQueue,
  listAutomationJobs,
  recordAgentEvidence,
  recordAgentEvent,
  recordRedConfirmationCheck,
  recordRedConfirmationResult,
  registerAgent,
  requireAgent,
  revokeAgentCredential,
  rotateAgentCredential,
  uploadAgentJobFile
} = require('../automation-job-service');
const { executeControlCenterCommand } = require('../control-center-command-service');
const {
  listVmPool
} = require('../vm-orchestrator');
const { getAutomationRules } = require('../automation-rules');
const { getAutomationPreflight } = require('../automation-preflight-service');
const {
  listTaxTerminalAudit,
  listTaxTerminalJobs,
  listTaxTerminals,
  saveTaxTerminal
} = require('../tax-terminal-service');
const {
  getAutomationFlow,
  validateAutomationFlow,
  validateAutomationFlowByRegion
} = require('../automation-flow-service');
const { createAutomationSampleFromPdf } = require('../automation-sample-service');
const { getIssuerBatchResults } = require('../batch-service');
const { ACTIVE_STATUSES } = require('../automation-job-shared');
const { getAutomationRuntime, setAutomationRuntime } = require('../automation-runtime-service');
const { getTaxPortalBinding, saveTaxPortalBinding } = require('../seller-profile-service');
const { assertRealIssuanceAllowed, isSampleOnly } = require('../product-mode');

const SAMPLE_ONLY_AUTOMATION_PATH = /^(?:\/agent\/|\/automation\/approvals\/|\/issuer\/api\/(?:automation|vm-|tax-portal-binding|tax-terminals|requests\/[^/]+\/automation-jobs|batches\/[^/]+\/automation-jobs))/;

function legacyAutomationCommand(suffix, jobId, body = {}) {
  const commands = {
    'confirm-submit': 'confirm_submit',
    'queue-move': 'move_job',
    pause: 'pause_job',
    resume: 'resume_job',
    'assign-vm': 'assign_vm',
    'switch-vm': 'switch_vm',
    'manual-required': 'manual_required',
    retry: 'retry_job'
  };
  const command = suffix === 'control'
    ? (body.action === 'interrupt' ? 'interrupt_job' : 'update_instruction')
    : commands[suffix];
  return {
    command,
    jobId,
    operator: body.operator,
    reason: body.reason || body.message,
    payload: body
  };
}

function sendAutomationApprovalPage(response, token) {
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Access-Control-Allow-Origin': '*'
  });
  response.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>自动开票授权</title><style>body{font-family:"Microsoft YaHei",Arial,sans-serif;background:#f5f7fb;margin:0;padding:32px;color:#182235}.card{max-width:520px;margin:auto;background:white;border:1px solid #e3e9f3;border-radius:12px;padding:24px;box-shadow:0 12px 28px rgba(24,36,64,.08)}button{width:100%;height:44px;border:0;border-radius:8px;background:#ef6c2c;color:white;font-weight:700;font-size:16px;margin-top:10px}.reject{background:#fff;color:#a33;border:1px solid #d9a6a6}</style></head><body><main class="card"><h1>租户自动开票授权</h1><p>本授权用于开启约定期限内的自动模式、蓝红权限、金额边界、凭证版本和能力范围。低风险白名单内单张票不再重复审批；每次最终提交仍由后端同步复核。实名、人脸、短信、验证码或税局风控出现时会立即转人工，不会绕过。</p><button onclick="decide('approve')">批准授权范围</button><button class="reject" onclick="decide('reject')">拒绝授权</button><p id="msg"></p></main><script>async function decide(decision){const r=await fetch('/automation/approvals/${encodeURIComponent(token)}/decision',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({decision})});const d=await r.json();document.getElementById('msg').textContent=r.ok?(decision==='approve'?'已授权，可以关闭页面。':'已拒绝，可以关闭页面。'):(d.displayMessage||d.message||'操作失败')}</script></body></html>`);
}

async function handleAutomationRoute(request, response, url, context) {
  const { requireIssuer } = context;
  if (isSampleOnly() && SAMPLE_ONLY_AUTOMATION_PATH.test(url.pathname)) {
    assertRealIssuanceAllowed();
  }
  const approvalPageMatch = url.pathname.match(/^\/automation\/approvals\/([^/]+)$/);
  if (request.method === 'GET' && approvalPageMatch) {
    sendAutomationApprovalPage(response, decodeURIComponent(approvalPageMatch[1]));
    return true;
  }
  const approvalApproveMatch = url.pathname.match(/^\/automation\/approvals\/([^/]+)\/approve$/);
  if (request.method === 'POST' && approvalApproveMatch) {
    await readJson(request);
    sendJson(response, 200, await decideAutomationByToken(
      decodeURIComponent(approvalApproveMatch[1]),
      { decision: 'approve' }
    ));
    return true;
  }
  const approvalDecisionMatch = url.pathname.match(/^\/automation\/approvals\/([^/]+)\/decision$/);
  if (request.method === 'POST' && approvalDecisionMatch) {
    sendJson(response, 200, await decideAutomationByToken(
      decodeURIComponent(approvalDecisionMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/agent/api/bootstrap') {
    const body = await readJson(request);
    const agentIdentity = await requireAgent(request, body.agentId || body.vmId);
    sendJson(response, 200, await registerAgent({ ...body, agentId: agentIdentity.agentId || body.agentId, tenantId: agentIdentity.tenantId }));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/agent/api/heartbeat') {
    const body = await readJson(request);
    const agentIdentity = await requireAgent(request, body.agentId || body.vmId);
    sendJson(response, 200, await registerAgent({ ...body, agentId: agentIdentity.agentId || body.agentId, tenantId: agentIdentity.tenantId }));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/agent/api/jobs/claim') {
    const body = await readJson(request);
    const agentIdentity = await requireAgent(request, body.agentId);
    sendJson(response, 200, await claimAgentJob({ ...body, agentId: agentIdentity.agentId, agentTenantId: agentIdentity.tenantId }));
    return true;
  }
  const agentJobEventMatch = url.pathname.match(/^\/agent\/api\/jobs\/([^/]+)\/events$/);
  const agentJobTaxLoginSecretMatch = url.pathname.match(/^\/agent\/api\/jobs\/([^/]+)\/tax-login-secret$/);
  const agentJobMatch = url.pathname.match(/^\/agent\/api\/jobs\/([^/]+)$/);
  if (request.method === 'GET' && agentJobMatch) {
    const agentIdentity = await requireAgent(request, url.searchParams.get('agentId'));
    sendJson(response, 200, await getAgentJob(
      decodeURIComponent(agentJobMatch[1]),
      { agentId: agentIdentity.agentId, agentTenantId: agentIdentity.tenantId }
    ));
    return true;
  }
  if (request.method === 'POST' && agentJobEventMatch) {
    const body = await readJson(request);
    const agentIdentity = await requireAgent(request, body.agentId);
    sendJson(response, 200, await recordAgentEvent(
      decodeURIComponent(agentJobEventMatch[1]),
      { ...body, agentId: agentIdentity.agentId, agentTenantId: agentIdentity.tenantId }
    ));
    return true;
  }
  if (request.method === 'POST' && agentJobTaxLoginSecretMatch) {
    const body = await readJson(request);
    const agentIdentity = await requireAgent(request, body.agentId);
    sendJson(response, 200, await getAgentTaxLoginSecret(
      decodeURIComponent(agentJobTaxLoginSecretMatch[1]),
      { ...body, agentId: agentIdentity.agentId, agentTenantId: agentIdentity.tenantId }
    ));
    return true;
  }
  const agentJobEvidenceMatch = url.pathname.match(/^\/agent\/api\/jobs\/([^/]+)\/evidence$/);
  const agentJobFilesMatch = url.pathname.match(/^\/agent\/api\/jobs\/([^/]+)\/files$/);
  if (request.method === 'POST' && agentJobFilesMatch) {
    const body = await readJson(request);
    const agentIdentity = await requireAgent(request, body.agentId);
    sendJson(response, 201, await uploadAgentJobFile(
      decodeURIComponent(agentJobFilesMatch[1]),
      { ...body, agentId: agentIdentity.agentId, agentTenantId: agentIdentity.tenantId }
    ));
    return true;
  }
  if (request.method === 'POST' && agentJobEvidenceMatch) {
    const body = await readJson(request);
    const agentIdentity = await requireAgent(request, body.agentId);
    sendJson(response, 200, await recordAgentEvidence(
      decodeURIComponent(agentJobEvidenceMatch[1]),
      { ...body, agentId: agentIdentity.agentId, agentTenantId: agentIdentity.tenantId }
    ));
    return true;
  }
  const agentJobResultMatch = url.pathname.match(/^\/agent\/api\/jobs\/([^/]+)\/result$/);
  if (request.method === 'POST' && agentJobResultMatch) {
    const body = await readJson(request);
    const agentIdentity = await requireAgent(request, body.agentId);
    const jobId = decodeURIComponent(agentJobResultMatch[1]);
    const command = await runIdempotentCommand(request, response, {
      tenantId: agentIdentity.tenantId,
      scope: 'agent_job_result',
      derivedKey: `agent-result:${jobId}:${body.attempt || body.attemptCount || 1}`,
      requestBody: body,
      ttlDays: 365,
      resourceId: () => jobId
    }, (repositoryClient) => completeAgentJob(
      jobId,
      { ...body, agentId: agentIdentity.agentId, agentTenantId: agentIdentity.tenantId },
      { client: repositoryClient }
    ));
    sendJson(response, command.statusCode, command.body);
    return true;
  }
  const redConfirmationResultMatch = url.pathname.match(/^\/agent\/api\/jobs\/([^/]+)\/red-confirmation-result$/);
  if (request.method === 'POST' && redConfirmationResultMatch) {
    const body = await readJson(request);
    const agentIdentity = await requireAgent(request, body.agentId);
    const jobId = decodeURIComponent(redConfirmationResultMatch[1]);
    const command = await runIdempotentCommand(request, response, {
      tenantId: agentIdentity.tenantId,
      scope: 'agent_red_confirmation_result',
      derivedKey: `agent-red-result:${jobId}:${body.attempt || body.attemptCount || 1}`,
      requestBody: body,
      ttlDays: 365,
      resourceId: () => jobId
    }, (repositoryClient) => recordRedConfirmationResult(
      jobId,
      { ...body, agentId: agentIdentity.agentId, agentTenantId: agentIdentity.tenantId },
      { client: repositoryClient }
    ));
    sendJson(response, command.statusCode, command.body);
    return true;
  }
  const redConfirmationCheckMatch = url.pathname.match(/^\/agent\/api\/jobs\/([^/]+)\/red-confirmation-check$/);
  if (request.method === 'POST' && redConfirmationCheckMatch) {
    const body = await readJson(request);
    const agentIdentity = await requireAgent(request, body.agentId);
    sendJson(response, 200, await recordRedConfirmationCheck(
      decodeURIComponent(redConfirmationCheckMatch[1]),
      { ...body, agentId: agentIdentity.agentId, agentTenantId: agentIdentity.tenantId }
    ));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/vm-pool') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listVmPool(identity));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/automation-runtime') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await getAutomationRuntime(identity));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/tax-portal-binding') {
    const identity = await requireIssuer(request, url, 'provider.manage');
    const tenantId = identity.allTenants ? url.searchParams.get('tenantId') : identity.tenantId;
    if (!tenantId) throw Object.assign(new Error('tenantId 不能为空'), { statusCode: 400 });
    sendJson(response, 200, await getTaxPortalBinding(tenantId));
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/issuer/api/tax-portal-binding') {
    const identity = await requireIssuer(request, url, 'provider.manage');
    const body = await readJson(request);
    const tenantId = identity.allTenants ? body.tenantId : identity.tenantId;
    if (!tenantId) throw Object.assign(new Error('tenantId 不能为空'), { statusCode: 400 });
    sendJson(response, 200, await saveTaxPortalBinding(
      tenantId,
      body,
      identity.displayName || identity.accountId
    ));
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/issuer/api/automation-runtime') {
    const identity = await requireIssuer(request, url, 'invoice.request.manual_intervene');
    sendJson(response, 200, await setAutomationRuntime(identity, await readJson(request)));
    return true;
  }
  const vmAgentCredentialMatch = url.pathname.match(/^\/issuer\/api\/vm-agents\/([^/]+)\/credential$/);
  if (request.method === 'POST' && vmAgentCredentialMatch) {
    const identity = await requireIssuer(request, url, 'provider.manage');
    sendJson(response, 201, await rotateAgentCredential(identity, decodeURIComponent(vmAgentCredentialMatch[1]), await readJson(request)));
    return true;
  }
  if (request.method === 'DELETE' && vmAgentCredentialMatch) {
    const identity = await requireIssuer(request, url, 'provider.manage');
    sendJson(response, 200, await revokeAgentCredential(identity, decodeURIComponent(vmAgentCredentialMatch[1])));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/vm-pool/provision') {
    const identity = await requireIssuer(request, url, 'invoice.request.manual_intervene');
    const body = await readJson(request);
    sendJson(response, 200, await executeControlCenterCommand(identity, {
      command: 'provision_vm_pool',
      operator: body.operator,
      payload: body
    }));
    return true;
  }
  const vmPoolStartMatch = url.pathname.match(/^\/issuer\/api\/vm-pool\/([^/]+)\/start$/);
  if (request.method === 'POST' && vmPoolStartMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.manual_intervene');
    const body = await readJson(request);
    sendJson(response, 200, await executeControlCenterCommand(identity, {
      command: 'start_vm',
      vmId: decodeURIComponent(vmPoolStartMatch[1]),
      operator: body.operator,
      payload: body
    }));
    return true;
  }
  const vmPoolResetMatch = url.pathname.match(/^\/issuer\/api\/vm-pool\/([^/]+)\/reset$/);
  if (request.method === 'POST' && vmPoolResetMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.manual_intervene');
    const body = await readJson(request);
    sendJson(response, 200, await executeControlCenterCommand(identity, {
      command: 'reset_vm',
      vmId: decodeURIComponent(vmPoolResetMatch[1]),
      operator: body.operator,
      payload: body
    }));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/automation-rules') {
    await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, { rules: getAutomationRules() });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/automation-preflight') {
    await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await getAutomationPreflight(url.searchParams.get('region') || config.automationDefaultRegion));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/automation-queue') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listAutomationQueue(identity, {
      sourceBatchId: url.searchParams.get('sourceBatchId')
    }));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/automation-vms') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listAutomationVms(identity));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/tax-terminals') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listTaxTerminals(identity, {
      sellerTaxNumber: url.searchParams.get('sellerTaxNumber'),
      status: url.searchParams.get('status')
    }));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/tax-terminals') {
    const identity = await requireIssuer(request, url, 'provider.manage');
    sendJson(response, 201, await saveTaxTerminal(identity, await readJson(request)));
    return true;
  }
  const taxTerminalMatch = url.pathname.match(/^\/issuer\/api\/tax-terminals\/([^/]+)$/);
  if (request.method === 'PATCH' && taxTerminalMatch) {
    const identity = await requireIssuer(request, url, 'provider.manage');
    sendJson(response, 200, await saveTaxTerminal(identity, {
      ...(await readJson(request)),
      id: decodeURIComponent(taxTerminalMatch[1])
    }));
    return true;
  }
  const taxTerminalJobsMatch = url.pathname.match(/^\/issuer\/api\/tax-terminals\/([^/]+)\/jobs$/);
  if (request.method === 'GET' && taxTerminalJobsMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listTaxTerminalJobs(identity, decodeURIComponent(taxTerminalJobsMatch[1])));
    return true;
  }
  const taxTerminalAuditMatch = url.pathname.match(/^\/issuer\/api\/tax-terminals\/([^/]+)\/audit$/);
  if (request.method === 'GET' && taxTerminalAuditMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listTaxTerminalAudit(identity, decodeURIComponent(taxTerminalAuditMatch[1])));
    return true;
  }
  const automationVmPauseMatch = url.pathname.match(/^\/issuer\/api\/automation-vms\/([^/]+)\/pause$/);
  if (request.method === 'POST' && automationVmPauseMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.manual_intervene');
    const body = await readJson(request);
    sendJson(response, 200, await executeControlCenterCommand(identity, {
      command: 'pause_vm',
      vmId: decodeURIComponent(automationVmPauseMatch[1]),
      operator: body.operator,
      reason: body.reason || body.message,
      payload: body
    }));
    return true;
  }
  const automationVmResumeMatch = url.pathname.match(/^\/issuer\/api\/automation-vms\/([^/]+)\/resume$/);
  if (request.method === 'POST' && automationVmResumeMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.manual_intervene');
    const body = await readJson(request);
    sendJson(response, 200, await executeControlCenterCommand(identity, {
      command: 'resume_vm',
      vmId: decodeURIComponent(automationVmResumeMatch[1]),
      operator: body.operator,
      payload: body
    }));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/automation-samples/pdf') {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 201, await createAutomationSampleFromPdf(identity, await readJson(request)));
    return true;
  }
  const automationFlowMatch = url.pathname.match(/^\/issuer\/api\/automation-flows\/([^/]+)$/);
  if (request.method === 'GET' && automationFlowMatch) {
    await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await getAutomationFlow(decodeURIComponent(automationFlowMatch[1])));
    return true;
  }
  const automationFlowValidateMatch = url.pathname.match(/^\/issuer\/api\/automation-flows\/([^/]+)\/validate$/);
  if (request.method === 'POST' && automationFlowValidateMatch) {
    await requireIssuer(request, url, 'invoice.request.issue');
    const body = await readJson(request);
    sendJson(response, 200, body && body.flow
      ? { validation: validateAutomationFlow(body.flow) }
      : await validateAutomationFlowByRegion(decodeURIComponent(automationFlowValidateMatch[1])));
    return true;
  }
  const jobsForRequestMatch = url.pathname.match(/^\/issuer\/api\/requests\/([^/]+)\/automation-jobs$/);
  if (request.method === 'GET' && jobsForRequestMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listAutomationJobs(identity, decodeURIComponent(jobsForRequestMatch[1])));
    return true;
  }
  if (request.method === 'POST' && jobsForRequestMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 201, await createAutomationJob(
      identity,
      decodeURIComponent(jobsForRequestMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  const jobsForBatchMatch = url.pathname.match(/^\/issuer\/api\/batches\/([^/]+)\/automation-jobs$/);
  if (request.method === 'POST' && jobsForBatchMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    const body = await readJson(request);
    const batchResults = await getIssuerBatchResults(identity, decodeURIComponent(jobsForBatchMatch[1]));
    const results = [];
    for (const item of batchResults.results || []) {
      if (!item.invoiceRequestId) {
        results.push({ taskId: item.taskId, status: 'skipped', message: '批量任务尚未生成开票申请' });
        continue;
      }
      const existing = (await listAutomationJobs(identity, item.invoiceRequestId)).jobs
        .find((job) => ACTIVE_STATUSES.includes(job.status));
      if (existing) {
        results.push({ taskId: item.taskId, requestId: item.invoiceRequestId, status: 'existing', job: existing });
        continue;
      }
      try {
        const created = await createAutomationJob(identity, item.invoiceRequestId, body);
        results.push({ taskId: item.taskId, requestId: item.invoiceRequestId, status: 'created', ...created });
      } catch (error) {
        results.push({
          taskId: item.taskId,
          requestId: item.invoiceRequestId,
          status: 'failed',
          code: error.code || 'AUTOMATION_JOB_CREATE_FAILED',
          message: error.message
        });
      }
    }
    sendJson(response, 201, {
      batch: batchResults.batch,
      createdCount: results.filter((item) => item.status === 'created').length,
      existingCount: results.filter((item) => item.status === 'existing').length,
      failedCount: results.filter((item) => item.status === 'failed').length,
      skippedCount: results.filter((item) => item.status === 'skipped').length,
      results
    });
    return true;
  }
  const actionRoutes = [
    'confirm-submit',
    'queue-move',
    'pause',
    'resume',
    'assign-vm',
    'switch-vm',
    'manual-required',
    'control',
    'retry'
  ];
  for (const suffix of actionRoutes) {
    const match = url.pathname.match(new RegExp(`^/issuer/api/automation-jobs/([^/]+)/${suffix}$`));
    if (request.method === 'POST' && match) {
      const identity = await requireIssuer(request, url, suffix === 'confirm-submit'
        ? 'invoice.request.issue'
        : 'invoice.request.manual_intervene');
      sendJson(response, 200, await executeControlCenterCommand(
        identity,
        legacyAutomationCommand(suffix, decodeURIComponent(match[1]), await readJson(request))
      ));
      return true;
    }
  }
  const errorClassificationMatch = url.pathname.match(/^\/issuer\/api\/automation-jobs\/([^/]+)\/error-classification$/);
  if (request.method === 'PATCH' && errorClassificationMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.manual_intervene');
    const body = await readJson(request);
    sendJson(response, 200, await executeControlCenterCommand(identity, {
      command: 'classify_error',
      jobId: decodeURIComponent(errorClassificationMatch[1]),
      operator: body.operator,
      reason: body.reason || body.message,
      payload: body
    }));
    return true;
  }
  const evidenceMatch = url.pathname.match(/^\/issuer\/api\/automation-jobs\/([^/]+)\/evidence$/);
  if (request.method === 'GET' && evidenceMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await getAutomationJobEvidence(identity, decodeURIComponent(evidenceMatch[1])));
    return true;
  }
  return false;
}

module.exports = {
  handleAutomationRoute
};
