'use strict';

const config = require('../config');
const { readJson, sendJson } = require('../http-utils');
const {
  approveAutomationByToken,
  assignAutomationJobVm,
  claimAgentJob,
  completeAgentJob,
  confirmAutomationSubmit,
  createAutomationJob,
  getAutomationJobEvidence,
  getAgentJob,
  listAutomationQueue,
  listAutomationJobs,
  markAutomationManualRequired,
  moveAutomationQueueJob,
  pauseAutomationJob,
  recordAgentEvidence,
  recordAgentEvent,
  registerAgent,
  resumeAutomationJob,
  switchAutomationJobVm,
  requireAgent
} = require('../automation-job-service');
const {
  listVmPool,
  provisionVmPool,
  resetVm,
  startVm
} = require('../vm-orchestrator');
const { getAutomationRules } = require('../automation-rules');
const { getAutomationPreflight } = require('../automation-preflight-service');
const {
  getAutomationFlow,
  validateAutomationFlow,
  validateAutomationFlowByRegion
} = require('../automation-flow-service');
const { createAutomationSampleFromPdf } = require('../automation-sample-service');

function sendAutomationApprovalPage(response, token) {
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Access-Control-Allow-Origin': '*'
  });
  response.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>自动开票授权</title><style>body{font-family:"Microsoft YaHei",Arial,sans-serif;background:#f5f7fb;margin:0;padding:32px;color:#182235}.card{max-width:520px;margin:auto;background:white;border:1px solid #e3e9f3;border-radius:12px;padding:24px;box-shadow:0 12px 28px rgba(24,36,64,.08)}button{width:100%;height:44px;border:0;border-radius:8px;background:#ef6c2c;color:white;font-weight:700;font-size:16px}input{width:100%;height:40px;margin:14px 0;border:1px solid #d6deea;border-radius:8px;padding:0 10px}</style></head><body><main class="card"><h1>自动开票授权</h1><p>请确认是否允许本次自动登录税务局并开具发票。系统不会绕过扫码、人脸或短信验证，税务局验证仍需由授权人完成。</p><input id="name" placeholder="授权人姓名（可选）"><button onclick="approve()">确认授权</button><p id="msg"></p></main><script>async function approve(){const r=await fetch('/automation/approvals/${encodeURIComponent(token)}/approve',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({approvedBy:document.getElementById('name').value||'owner'})});const d=await r.json();document.getElementById('msg').textContent=r.ok?'已授权，可以关闭页面。':(d.displayMessage||d.message||'授权失败')}</script></body></html>`);
}

async function handleAutomationRoute(request, response, url, context) {
  const { requireIssuer } = context;
  const approvalPageMatch = url.pathname.match(/^\/automation\/approvals\/([^/]+)$/);
  if (request.method === 'GET' && approvalPageMatch) {
    sendAutomationApprovalPage(response, decodeURIComponent(approvalPageMatch[1]));
    return true;
  }
  const approvalApproveMatch = url.pathname.match(/^\/automation\/approvals\/([^/]+)\/approve$/);
  if (request.method === 'POST' && approvalApproveMatch) {
    sendJson(response, 200, await approveAutomationByToken(
      decodeURIComponent(approvalApproveMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/agent/api/bootstrap') {
    requireAgent(request);
    sendJson(response, 200, await registerAgent(await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/agent/api/heartbeat') {
    requireAgent(request);
    sendJson(response, 200, await registerAgent(await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/agent/api/jobs/claim') {
    requireAgent(request);
    sendJson(response, 200, await claimAgentJob(await readJson(request)));
    return true;
  }
  const agentJobEventMatch = url.pathname.match(/^\/agent\/api\/jobs\/([^/]+)\/events$/);
  const agentJobMatch = url.pathname.match(/^\/agent\/api\/jobs\/([^/]+)$/);
  if (request.method === 'GET' && agentJobMatch) {
    requireAgent(request);
    sendJson(response, 200, await getAgentJob(
      decodeURIComponent(agentJobMatch[1]),
      { agentId: url.searchParams.get('agentId') }
    ));
    return true;
  }
  if (request.method === 'POST' && agentJobEventMatch) {
    requireAgent(request);
    sendJson(response, 200, await recordAgentEvent(
      decodeURIComponent(agentJobEventMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  const agentJobEvidenceMatch = url.pathname.match(/^\/agent\/api\/jobs\/([^/]+)\/evidence$/);
  if (request.method === 'POST' && agentJobEvidenceMatch) {
    requireAgent(request);
    sendJson(response, 200, await recordAgentEvidence(
      decodeURIComponent(agentJobEvidenceMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  const agentJobResultMatch = url.pathname.match(/^\/agent\/api\/jobs\/([^/]+)\/result$/);
  if (request.method === 'POST' && agentJobResultMatch) {
    requireAgent(request);
    sendJson(response, 200, await completeAgentJob(
      decodeURIComponent(agentJobResultMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/vm-pool') {
    await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listVmPool());
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/vm-pool/provision') {
    await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 200, await provisionVmPool(await readJson(request)));
    return true;
  }
  const vmPoolStartMatch = url.pathname.match(/^\/issuer\/api\/vm-pool\/([^/]+)\/start$/);
  if (request.method === 'POST' && vmPoolStartMatch) {
    await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 200, await startVm(decodeURIComponent(vmPoolStartMatch[1])));
    return true;
  }
  const vmPoolResetMatch = url.pathname.match(/^\/issuer\/api\/vm-pool\/([^/]+)\/reset$/);
  if (request.method === 'POST' && vmPoolResetMatch) {
    await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 200, await resetVm(decodeURIComponent(vmPoolResetMatch[1])));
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
    sendJson(response, 200, await listAutomationQueue(identity));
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
  const actionRoutes = [
    ['confirm-submit', confirmAutomationSubmit],
    ['queue-move', moveAutomationQueueJob],
    ['pause', pauseAutomationJob],
    ['resume', resumeAutomationJob],
    ['assign-vm', assignAutomationJobVm],
    ['switch-vm', switchAutomationJobVm],
    ['manual-required', markAutomationManualRequired]
  ];
  for (const [suffix, handler] of actionRoutes) {
    const match = url.pathname.match(new RegExp(`^/issuer/api/automation-jobs/([^/]+)/${suffix}$`));
    if (request.method === 'POST' && match) {
      const identity = await requireIssuer(request, url, 'invoice.request.issue');
      sendJson(response, 200, await handler(identity, decodeURIComponent(match[1]), await readJson(request)));
      return true;
    }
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
