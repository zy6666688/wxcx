const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { getAutomationPayload } = require('./automation-request-port');
const { sendAutomationNotice } = require('./wecom-service');
const { publish } = require('./issuance-events');
const {
  assertAgentTransition,
  assertCanFill,
  assertCanPrecheck,
  validatePayloadForAutomation
} = require('./automation-rules');
const {
  appendRequestEvent,
  appendStep,
  cleanText,
  createId,
  ensureQueueOrder,
  liveIdleAgents,
  nowIso,
  publicJob,
  queueSort,
  releaseExpiredLeases
} = require('./automation-job-shared');

async function registerAgent(input = {}) {
  const agentId = cleanText(input.agentId || input.vmId, 120);
  if (!agentId) throw Object.assign(new Error('AGENT_ID 不能为空'), { statusCode: 400 });
  const agent = await updateBusinessState((store) => {
    store.vmAgents = store.vmAgents || [];
    let item = store.vmAgents.find((entry) => entry.id === agentId);
    if (!item) {
      item = {
        id: agentId,
        vmId: cleanText(input.vmId || agentId, 120),
        region: cleanText(input.region || config.automationDefaultRegion, 80) || 'jiangsu-suzhou',
        status: 'idle',
        currentJobId: '',
        capabilities: [],
        lastIdleAt: nowIso(),
        lastSeenAt: '',
        createdAt: nowIso(),
        updatedAt: nowIso()
      };
      store.vmAgents.push(item);
    }
    item.vmId = cleanText(input.vmId || item.vmId || agentId, 120);
    item.region = cleanText(input.region || item.region || config.automationDefaultRegion, 80);
    item.status = item.currentJobId ? 'busy' : cleanText(input.status || item.status || 'idle', 40);
    item.capabilities = Array.isArray(input.capabilities) ? input.capabilities.map(String).slice(0, 20) : item.capabilities;
    item.lastSeenAt = nowIso();
    if (item.status === 'idle' && !item.lastIdleAt) item.lastIdleAt = nowIso();
    item.updatedAt = nowIso();
    store.vmPool = store.vmPool || [];
    let vm = store.vmPool.find((entry) => entry.id === item.vmId || entry.name === item.vmId);
    if (!vm) {
      vm = {
        id: item.vmId,
        name: item.vmId,
        provider: 'agent',
        agentId: item.id,
        status: item.currentJobId ? 'busy' : 'idle',
        createdAt: nowIso(),
        updatedAt: nowIso()
      };
      store.vmPool.push(vm);
    }
    vm.agentId = item.id;
    vm.status = item.currentJobId ? 'busy' : 'idle';
    vm.updatedAt = nowIso();
    return item;
  });
  return { agent };
}

async function claimAgentJob(input = {}) {
  const agentId = cleanText(input.agentId, 120);
  if (!agentId) throw Object.assign(new Error('AGENT_ID 不能为空'), { statusCode: 400 });
  const region = cleanText(input.region || config.automationDefaultRegion, 80);
  const claimed = await updateBusinessState((store) => {
    releaseExpiredLeases(store);
    store.vmAgents = store.vmAgents || [];
    let agent = store.vmAgents.find((item) => item.id === agentId);
    if (!agent) {
      agent = {
        id: agentId,
        vmId: agentId,
        region,
        status: 'idle',
        currentJobId: '',
        capabilities: [],
        lastIdleAt: nowIso(),
        lastSeenAt: nowIso(),
        createdAt: nowIso(),
        updatedAt: nowIso()
      };
      store.vmAgents.push(agent);
    }
    agent.lastSeenAt = nowIso();
    if (agent.currentJobId) {
      agent.status = 'busy';
      agent.updatedAt = nowIso();
      return { agent, job: null };
    }
    agent.status = 'idle';
    if (!agent.lastIdleAt) agent.lastIdleAt = nowIso();
    const firstIdleAgent = liveIdleAgents(store, region)[0];
    const job = (store.automationJobs || [])
      .filter((item) => item.status === 'approved'
        && item.queuePaused !== true
        && (!region || item.region === region)
        && (!item.preferredAgentId || item.preferredAgentId === agentId))
      .sort(queueSort)[0];
    if (!job) {
      agent.status = 'idle';
      agent.currentJobId = '';
      agent.updatedAt = nowIso();
      return { agent, job: null };
    }
    if (!job.preferredAgentId && firstIdleAgent && firstIdleAgent.id !== agentId) {
      agent.updatedAt = nowIso();
      return { agent, job: null };
    }
    const request = (store.invoiceRequests || []).find((item) => item.id === job.invoiceRequestId);
    job.status = 'vm_assigned';
    ensureQueueOrder(store, job);
    job.agentId = agentId;
    job.vmId = agent.vmId || agentId;
    job.leaseExpiresAt = new Date(Date.now() + Number(input.leaseMs || 15 * 60 * 1000)).toISOString();
    job.updatedAt = nowIso();
    appendStep(job, { status: job.status, step: 'vm_assigned', message: `VM Agent 已领取：${agentId}` });
    if (request) appendRequestEvent(store, request, 'automation_vm_assigned', agentId, `自动化任务已分配到 ${agentId}`);
    agent.status = 'busy';
    agent.currentJobId = job.id;
    agent.updatedAt = nowIso();
    const vm = (store.vmPool || []).find((item) => item.id === agent.vmId || item.name === agent.vmId);
    if (vm) {
      vm.status = 'busy';
      vm.agentId = agentId;
      vm.updatedAt = nowIso();
    }
    return { agent, job };
  });
  if (!claimed.job) return { agent: claimed.agent, job: null };
  const payload = await getAutomationPayload(claimed.job.invoiceRequestId, { allTenants: true });
  validatePayloadForAutomation(payload.payload);
  await updateBusinessState((store) => {
    const job = (store.automationJobs || []).find((item) => item.id === claimed.job.id);
    if (job) {
      job.fieldSnapshot = payload.payload.automationFields || [];
      job.rpaMode = config.rpaMode;
      job.updatedAt = nowIso();
    }
    return true;
  });
  return { agent: claimed.agent, job: publicJob(claimed.job), payload: payload.payload };
}

async function recordAgentEvent(jobId, input = {}) {
  const agentId = cleanText(input.agentId, 120);
  const updated = await updateBusinessState((store) => {
    const job = (store.automationJobs || []).find((item) => item.id === jobId);
    if (!job) throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
    if (job.agentId && job.agentId !== agentId) {
      const error = new Error('该任务不属于当前 VM Agent');
      error.statusCode = 403;
      error.code = 'AGENT_JOB_FORBIDDEN';
      throw error;
    }
    const nextStatus = cleanText(input.status || job.status, 80);
    if (nextStatus === 'filling') assertCanFill(job, input);
    assertAgentTransition(job, nextStatus);
    if (nextStatus === 'precheck_waiting_confirm' && input.fieldComparisonPassed === false) {
      job.status = 'manual_required';
      job.lastErrorCode = 'FIELD_COMPARISON_FAILED';
      job.lastErrorMessage = cleanText(input.message || '提交前字段比对失败', 500);
    } else {
      if (nextStatus === 'precheck_waiting_confirm') {
        assertCanPrecheck(input);
        job.fieldComparisonPassed = true;
        job.fieldComparisonAt = nowIso();
        job.precheckScreenshotPath = cleanText(input.screenshotPath, 500);
        job.fieldComparison = {
          passed: true,
          comparedAt: job.fieldComparisonAt,
          screenshotPath: job.precheckScreenshotPath,
          differences: Array.isArray(input.differences) ? input.differences.slice(0, 50) : []
        };
      }
      if (input.taxAuthPassed === true) job.taxAuthPassed = true;
      job.status = nextStatus;
    }
    job.updatedAt = nowIso();
    appendStep(job, input);
    if (input.screenshotPath || input.evidenceType) {
      job.evidence = job.evidence || [];
      job.evidence.push({
        id: createId('evidence'),
        type: cleanText(input.evidenceType || input.step || 'event', 80),
        step: cleanText(input.step || '', 120),
        screenshotPath: cleanText(input.screenshotPath, 500),
        message: cleanText(input.message || '', 800),
        createdAt: nowIso()
      });
      job.evidence = job.evidence.slice(-200);
    }
    if (job.status === 'manual_required') {
      const agent = (store.vmAgents || []).find((item) => item.id === job.agentId);
      if (agent) {
        agent.status = 'idle';
        agent.currentJobId = '';
        agent.lastIdleAt = nowIso();
        agent.updatedAt = nowIso();
      }
      const vm = (store.vmPool || []).find((item) => item.id === job.vmId || item.name === job.vmId);
      if (vm) {
        vm.status = 'idle';
        vm.updatedAt = nowIso();
      }
    }
    return job;
  });
  publish('automation-job', { action: 'updated', job: updated });
  if (updated.status === 'waiting_tax_auth' && input.step === 'login_waiting') {
    sendAutomationNotice({
      title: '税务局登录验证',
      description: [
        `申请编号：${updated.requestNo || updated.invoiceRequestId}`,
        'VM 已打开税务局入口，请完成扫码、人脸、短信或企业授权验证。'
      ].join('<br>'),
      btntxt: '查看'
    }).catch(() => {});
  }
  return { job: publicJob(updated) };
}

async function getAgentJob(jobId, input = {}) {
  const agentId = cleanText(input.agentId, 120);
  const store = await readBusinessState();
  const job = (store.automationJobs || []).find((item) => item.id === jobId);
  if (!job) throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
  if (job.agentId && job.agentId !== agentId) {
    const error = new Error('该任务不属于当前 VM Agent');
    error.statusCode = 403;
    error.code = 'AGENT_JOB_FORBIDDEN';
    throw error;
  }
  return { job: publicJob(job) };
}


module.exports = {
  claimAgentJob,
  getAgentJob,
  recordAgentEvent,
  registerAgent
};
