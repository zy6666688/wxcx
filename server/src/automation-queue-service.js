const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { publish } = require('./issuance-events');
const { moveRunningJobToManual } = require('./automation-runtime-service');
const {
  appendStep,
  cleanText,
  ensureQueueOrder,
  idleSince,
  isLiveAgent,
  nowIso,
  publicJob,
  queueSort,
  releaseExpiredLeases
} = require('./automation-job-shared');
const { markJobsWaitingForDevice } = require('./tax-terminal-service');
const { assertRealIssuanceAllowed } = require('./product-mode');

const ACTIVE_JOB_STATUSES = new Set([
  'waiting_owner_approval', 'approved', 'vm_assigned', 'waiting_tax_auth', 'filling',
  'precheck_waiting_confirm', 'submitting', 'result_unknown', 'manual_required'
]);

function automationQueueDirectOptions(tenantId) {
  return {
    directScope: {
      tenantId,
      readCollections: [
        'automationJobs', 'invoiceRequests', 'vmAgents', 'vmPool',
        'taxTerminals', 'executionPermits', 'invoiceLifecycleActions'
      ],
      writeCollections: [
        'automationJobs', 'invoiceRequests', 'vmAgents', 'vmPool',
        'taxTerminals', 'executionPermits', 'invoiceLifecycleActions',
        'invoiceRequestEvents', 'auditEvents'
      ]
    }
  };
}

function resourceVisible(identity = {}, resource = {}) {
  return identity.allTenants === true || Boolean(resource.tenantId && resource.tenantId === identity.tenantId);
}

function resourceMatchesJob(identity, resource, job) {
  return resourceVisible(identity, resource)
    && Boolean(resource.tenantId && resource.tenantId === job.tenantId);
}

function requireAutomationVmResources(store, identity, id) {
  const vm = (store.vmPool || []).find((item) => item.id === id || item.name === id || item.agentId === id);
  const agent = (store.vmAgents || []).find((item) => item.id === id || item.vmId === id);
  if ((!vm && !agent) || (vm && !resourceVisible(identity, vm)) || (agent && !resourceVisible(identity, agent))) {
    throw Object.assign(new Error('VM not found'), { statusCode: 404 });
  }
  return { vm, agent };
}

function queueJobView(job, request, index = -1) {
  const lastStep = (job.steps || [])[job.steps.length - 1] || null;
  return {
    ...publicJob(job),
    queueIndex: index >= 0 ? index + 1 : undefined,
    buyerCompanyName: request.buyer && request.buyer.companyName || '',
    invoiceType: request.invoiceType || '',
    totalAmount: request.totalAmount || '',
    sourceBatchId: request.sourceBatchId || '',
    sourceTaskId: request.sourceTaskId || '',
    batchSequence: request.batchSequence || '',
    lastStep
  };
}

function requireQueueJob(store, identity, jobId) {
  const job = (store.automationJobs || []).find((item) => item.id === jobId);
  if (!job || (!identity.allTenants && job.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
  }
  if (job.status !== 'approved') {
    const error = new Error('只有待分配的自动化任务可以调整队列');
    error.statusCode = 409;
    error.code = 'AUTOMATION_QUEUE_STATUS_INVALID';
    throw error;
  }
  ensureQueueOrder(store, job);
  return job;
}

function queueJobs(store, identity, includePaused = true) {
  return (store.automationJobs || [])
    .filter((job) => job.status === 'approved'
      && (includePaused || job.queuePaused !== true)
      && (identity.allTenants || job.tenantId === identity.tenantId))
    .sort(queueSort);
}

async function listAutomationQueue(identity, filters = {}) {
  // This legacy "read" also releases leases and updates dispatch state.
  assertRealIssuanceAllowed();
  const store = await updateBusinessState((state) => {
    releaseExpiredLeases(state);
    markJobsWaitingForDevice(state);
    return state;
  }, automationQueueDirectOptions(identity.tenantId || filters.tenantId));
  const requests = new Map((store.invoiceRequests || []).map((request) => [request.id, request]));
  const sourceBatchId = cleanText(filters.sourceBatchId, 120);
  const jobs = queueJobs(store, identity)
    .filter((job) => {
      if (!sourceBatchId) return true;
      const request = requests.get(job.invoiceRequestId) || {};
      return request.sourceBatchId === sourceBatchId;
    });
  const liveAgents = (store.vmAgents || []).filter((agent) => resourceVisible(identity, agent) && isLiveAgent(agent));
  const idleAgents = liveAgents.filter((agent) => agent.status === 'idle' && !agent.currentJobId);
  return {
    summary: {
      queuedCount: jobs.filter((job) => job.queuePaused !== true).length,
      pausedCount: jobs.filter((job) => job.queuePaused === true).length,
      liveAgentCount: liveAgents.length,
      idleAgentCount: idleAgents.length,
      busyAgentCount: liveAgents.length - idleAgents.length,
      nextJobId: (jobs.find((job) => job.queuePaused !== true) || {}).id || ''
    },
    jobs: jobs.map((job, index) => queueJobView(job, requests.get(job.invoiceRequestId) || {}, index)),
    activeJobs: (store.automationJobs || [])
      .filter((job) => ACTIVE_JOB_STATUSES.has(job.status)
        && (identity.allTenants || job.tenantId === identity.tenantId))
      .sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)))
      .slice(0, 500)
      .map((job) => queueJobView(job, requests.get(job.invoiceRequestId) || {})),
    agents: liveAgents
      .map((agent) => ({
        ...agent,
        idle: agent.status === 'idle' && !agent.currentJobId
      }))
      .sort((left, right) => idleSince(left) - idleSince(right) || String(left.id).localeCompare(String(right.id)))
  };
}

async function listAutomationVms(identity) {
  const store = await readBusinessState();
  const agents = (store.vmAgents || [])
    .filter((agent) => resourceVisible(identity, agent));
  const vms = (store.vmPool || []).filter((vm) => resourceVisible(identity, vm)).map((vm) => {
    const agent = agents.find((item) => item.id === vm.agentId || item.vmId === vm.id || item.vmId === vm.name);
    return {
      ...vm,
      agentId: agent && agent.id || (identity.allTenants ? vm.agentId || '' : ''),
      agentStatus: agent && agent.status || 'offline',
      currentJobId: agent && agent.currentJobId || '',
      lastSeenAt: agent && agent.lastSeenAt || '',
      terminalId: agent && agent.terminalId || '',
      credentialVersion: agent && agent.credentialVersion || 0,
      credentialExpiresAt: agent && agent.credentialExpiresAt || '',
      credentialRevokedAt: agent && agent.credentialRevokedAt || '',
      vmPaused: Boolean(vm.vmPaused || agent && agent.vmPaused),
      vmPausedReason: vm.vmPausedReason || agent && agent.vmPausedReason || ''
    };
  });
  agents.forEach((agent) => {
    if (vms.some((vm) => vm.agentId === agent.id)) return;
    vms.push({
      id: agent.vmId || agent.id,
      name: agent.vmId || agent.id,
      provider: 'agent',
      tenantId: agent.tenantId,
      agentId: agent.id,
      status: agent.status,
      agentStatus: agent.status,
      currentJobId: agent.currentJobId || '',
      lastSeenAt: agent.lastSeenAt || '',
      terminalId: agent.terminalId || '',
      credentialVersion: agent.credentialVersion || 0,
      credentialExpiresAt: agent.credentialExpiresAt || '',
      credentialRevokedAt: agent.credentialRevokedAt || '',
      vmPaused: Boolean(agent.vmPaused),
      vmPausedReason: agent.vmPausedReason || ''
    });
  });
  return {
    vms,
    summary: {
      total: vms.length,
      paused: vms.filter((vm) => vm.vmPaused || vm.status === 'paused').length,
      busy: vms.filter((vm) => vm.status === 'busy' || vm.agentStatus === 'busy').length,
      idle: vms.filter((vm) => vm.status === 'idle' || vm.agentStatus === 'idle').length
    }
  };
}

async function setAutomationVmPaused(identity, vmId, paused, input = {}) {
  assertRealIssuanceAllowed();
  const id = cleanText(vmId, 120);
  const operator = cleanText(input.operator || identity.displayName || identity.accountId, 120);
  const reason = cleanText(input.reason || input.message, 500);
  if (!id) throw Object.assign(new Error('vmId is required'), { statusCode: 400 });
  if (paused && !reason) throw Object.assign(new Error('reason is required'), { statusCode: 400, code: 'MANUAL_REASON_REQUIRED' });
  const result = await updateBusinessState((store) => {
    store.vmPool = store.vmPool || [];
    let { vm, agent } = requireAutomationVmResources(store, identity, id);
    if (!vm) {
      vm = {
        id: agent.vmId || agent.id,
        name: agent.vmId || agent.id,
        provider: 'agent',
        tenantId: agent.tenantId || '',
        agentId: agent.id,
        createdAt: nowIso()
      };
      store.vmPool.push(vm);
    }
    vm.vmPaused = paused;
    vm.vmPausedReason = paused ? reason : '';
    vm.vmPausedBy = paused ? operator : '';
    vm.vmPausedAt = paused ? nowIso() : '';
    vm.status = paused ? 'paused' : (agent && agent.currentJobId ? 'busy' : 'idle');
    vm.updatedAt = nowIso();
    if (agent) {
      if (paused && agent.currentJobId) {
        moveRunningJobToManual(store, agent.currentJobId, reason);
      }
      agent.vmPaused = paused;
      agent.vmPausedReason = vm.vmPausedReason;
      agent.vmPausedBy = vm.vmPausedBy;
      agent.vmPausedAt = vm.vmPausedAt;
      agent.status = paused ? 'paused' : (agent.currentJobId ? 'busy' : 'idle');
      if (paused) agent.currentJobId = '';
      agent.updatedAt = nowIso();
    }
    return { vm, agent };
  }, automationQueueDirectOptions(identity.tenantId || input.tenantId));
  publish('automation-vm', { action: paused ? 'paused' : 'resumed', vm: result.vm });
  return result;
}

function pauseAutomationVm(identity, vmId, input = {}) {
  return setAutomationVmPaused(identity, vmId, true, input);
}

function resumeAutomationVm(identity, vmId, input = {}) {
  return setAutomationVmPaused(identity, vmId, false, input);
}

async function moveAutomationQueueJob(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const direction = cleanText(input.direction, 20);
  if (!['up', 'down'].includes(direction)) {
    throw Object.assign(new Error('direction 必须是 up 或 down'), { statusCode: 400, code: 'QUEUE_DIRECTION_INVALID' });
  }
  const job = await updateBusinessState((store) => {
    const jobs = queueJobs(store, identity);
    const index = jobs.findIndex((item) => item.id === jobId);
    if (index < 0) requireQueueJob(store, identity, jobId);
    const swapIndex = direction === 'up' ? index - 1 : index + 1;
    if (swapIndex < 0 || swapIndex >= jobs.length) return jobs[index];
    ensureQueueOrder(store, jobs[index]);
    ensureQueueOrder(store, jobs[swapIndex]);
    const currentOrder = jobs[index].queueOrder;
    jobs[index].queueOrder = jobs[swapIndex].queueOrder;
    jobs[swapIndex].queueOrder = currentOrder;
    jobs[index].updatedAt = nowIso();
    jobs[swapIndex].updatedAt = nowIso();
    appendStep(jobs[index], {
      status: jobs[index].status,
      step: 'queue_moved',
      message: `队列已${direction === 'up' ? '上移' : '下移'}：${cleanText(input.operator || identity.displayName || identity.accountId, 120)}`
    });
    return jobs[index];
  }, automationQueueDirectOptions(identity.tenantId || input.tenantId));
  publish('automation-job', { action: 'queue_moved', job });
  return { job: publicJob(job) };
}

async function pauseAutomationJob(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const job = await updateBusinessState((store) => {
    const item = requireQueueJob(store, identity, jobId);
    item.queuePaused = true;
    item.queuePausedAt = nowIso();
    item.queuePausedBy = cleanText(input.operator || identity.displayName || identity.accountId, 120);
    item.updatedAt = nowIso();
    appendStep(item, {
      status: item.status,
      step: 'queue_paused',
      message: cleanText(input.message || '任务已暂停自动分配', 500)
    });
    return item;
  }, automationQueueDirectOptions(identity.tenantId || input.tenantId));
  publish('automation-job', { action: 'queue_paused', job });
  return { job: publicJob(job) };
}

async function resumeAutomationJob(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const job = await updateBusinessState((store) => {
    const item = requireQueueJob(store, identity, jobId);
    item.queuePaused = false;
    item.queuePausedAt = '';
    item.queuePausedBy = '';
    item.updatedAt = nowIso();
    appendStep(item, {
      status: item.status,
      step: 'queue_resumed',
      message: `任务已恢复自动分配：${cleanText(input.operator || identity.displayName || identity.accountId, 120)}`
    });
    return item;
  }, automationQueueDirectOptions(identity.tenantId || input.tenantId));
  publish('automation-job', { action: 'queue_resumed', job });
  return { job: publicJob(job) };
}

async function assignAutomationJobVm(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const agentId = cleanText(input.agentId, 120);
  if (!agentId) throw Object.assign(new Error('agentId 不能为空'), { statusCode: 400 });
  const job = await updateBusinessState((store) => {
    const item = requireQueueJob(store, identity, jobId);
    const agent = (store.vmAgents || []).find((entry) => entry.id === agentId);
    if (!agent || !resourceMatchesJob(identity, agent, item)) {
      throw Object.assign(new Error('VM Agent 不存在'), { statusCode: 404 });
    }
    if (!isLiveAgent(agent) || agent.status !== 'idle' || agent.currentJobId) {
      const error = new Error('只能指定在线且空闲的 VM Agent');
      error.statusCode = 409;
      error.code = 'AGENT_NOT_IDLE';
      throw error;
    }
    item.preferredAgentId = agentId;
    item.updatedAt = nowIso();
    appendStep(item, {
      status: item.status,
      step: 'queue_assigned_vm',
      message: `已指定 VM Agent：${agentId}`
    });
    return item;
  }, automationQueueDirectOptions(identity.tenantId || input.tenantId));
  publish('automation-job', { action: 'queue_assigned_vm', job });
  return { job: publicJob(job) };
}

async function switchAutomationJobVm(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const preferredAgentId = cleanText(input.agentId, 120);
  const job = await updateBusinessState((store) => {
    releaseExpiredLeases(store);
    const item = (store.automationJobs || []).find((entry) => entry.id === jobId);
    if (!item || (!identity.allTenants && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
    }
    if (!['vm_assigned', 'waiting_tax_auth', 'filling', 'precheck_waiting_confirm'].includes(item.status)) {
      const error = new Error('只有已分配或预检中的任务可以切换 VM');
      error.statusCode = 409;
      error.code = 'AUTOMATION_SWITCH_STATUS_INVALID';
      throw error;
    }
    if (preferredAgentId) {
      const preferred = (store.vmAgents || []).find((entry) => entry.id === preferredAgentId);
      if (!preferred || !resourceMatchesJob(identity, preferred, item)) {
        throw Object.assign(new Error('VM Agent 不存在'), { statusCode: 404 });
      }
      if (!isLiveAgent(preferred) || preferred.status !== 'idle' || preferred.currentJobId) {
        const error = new Error('只能切换到在线且空闲的 VM Agent');
        error.statusCode = 409;
        error.code = 'AGENT_NOT_IDLE';
        throw error;
      }
    }
    const oldAgentId = item.agentId;
    const oldVmId = item.vmId;
    const agent = (store.vmAgents || []).find((entry) => entry.id === item.agentId);
    if (agent && !resourceMatchesJob(identity, agent, item)) {
      throw Object.assign(new Error('VM Agent 不存在'), { statusCode: 404 });
    }
    if (agent) {
      agent.status = 'idle';
      agent.currentJobId = '';
      agent.lastIdleAt = nowIso();
      agent.updatedAt = nowIso();
    }
    const vm = (store.vmPool || []).find((entry) => entry.id === item.vmId || entry.name === item.vmId);
    if (vm && !resourceMatchesJob(identity, vm, item)) {
      throw Object.assign(new Error('VM not found'), { statusCode: 404 });
    }
    if (vm) {
      vm.status = 'idle';
      vm.updatedAt = nowIso();
    }
    item.status = 'approved';
    ensureQueueOrder(store, item);
    item.agentId = '';
    item.vmId = '';
    item.leaseExpiresAt = '';
    item.taxAuthPassed = false;
    item.fieldComparisonPassed = false;
    item.precheckScreenshotPath = '';
    item.preferredAgentId = preferredAgentId;
    item.updatedAt = nowIso();
    appendStep(item, {
      status: item.status,
      step: 'vm_switched',
      message: `VM 已释放：${oldAgentId || oldVmId || 'unknown'}${preferredAgentId ? `，等待 ${preferredAgentId} 领取` : '，任务已回到队列'}`
    });
    return item;
  }, automationQueueDirectOptions(identity.tenantId || input.tenantId));
  publish('automation-job', { action: 'vm_switched', job });
  return { job: publicJob(job) };
}


module.exports = {
  assignAutomationJobVm,
  listAutomationVms,
  listAutomationQueue,
  moveAutomationQueueJob,
  pauseAutomationJob,
  pauseAutomationVm,
  resumeAutomationJob,
  resumeAutomationVm,
  switchAutomationJobVm
};
