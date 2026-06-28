const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { publish } = require('./issuance-events');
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

async function listAutomationQueue(identity) {
  const store = await updateBusinessState((state) => {
    releaseExpiredLeases(state);
    return state;
  });
  const requests = new Map((store.invoiceRequests || []).map((request) => [request.id, request]));
  const jobs = queueJobs(store, identity);
  const liveAgents = (store.vmAgents || []).filter((agent) => isLiveAgent(agent));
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
    jobs: jobs.map((job, index) => {
      const request = requests.get(job.invoiceRequestId) || {};
      const lastStep = (job.steps || [])[job.steps.length - 1] || null;
      return {
        ...publicJob(job),
        queueIndex: index + 1,
        buyerCompanyName: request.buyer && request.buyer.companyName || '',
        invoiceType: request.invoiceType || '',
        totalAmount: request.totalAmount || '',
        lastStep
      };
    }),
    agents: liveAgents
      .map((agent) => ({
        ...agent,
        idle: agent.status === 'idle' && !agent.currentJobId
      }))
      .sort((left, right) => idleSince(left) - idleSince(right) || String(left.id).localeCompare(String(right.id)))
  };
}

async function moveAutomationQueueJob(identity, jobId, input = {}) {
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
  });
  publish('automation-job', { action: 'queue_moved', job });
  return { job: publicJob(job) };
}

async function pauseAutomationJob(identity, jobId, input = {}) {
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
  });
  publish('automation-job', { action: 'queue_paused', job });
  return { job: publicJob(job) };
}

async function resumeAutomationJob(identity, jobId, input = {}) {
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
  });
  publish('automation-job', { action: 'queue_resumed', job });
  return { job: publicJob(job) };
}

async function assignAutomationJobVm(identity, jobId, input = {}) {
  const agentId = cleanText(input.agentId, 120);
  if (!agentId) throw Object.assign(new Error('agentId 不能为空'), { statusCode: 400 });
  const job = await updateBusinessState((store) => {
    const item = requireQueueJob(store, identity, jobId);
    const agent = (store.vmAgents || []).find((entry) => entry.id === agentId);
    if (!agent || !isLiveAgent(agent) || agent.status !== 'idle' || agent.currentJobId) {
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
  });
  publish('automation-job', { action: 'queue_assigned_vm', job });
  return { job: publicJob(job) };
}

async function switchAutomationJobVm(identity, jobId, input = {}) {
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
      if (!preferred || !isLiveAgent(preferred) || preferred.status !== 'idle' || preferred.currentJobId) {
        const error = new Error('只能切换到在线且空闲的 VM Agent');
        error.statusCode = 409;
        error.code = 'AGENT_NOT_IDLE';
        throw error;
      }
    }
    const oldAgentId = item.agentId;
    const oldVmId = item.vmId;
    const agent = (store.vmAgents || []).find((entry) => entry.id === item.agentId);
    if (agent) {
      agent.status = 'idle';
      agent.currentJobId = '';
      agent.lastIdleAt = nowIso();
      agent.updatedAt = nowIso();
    }
    const vm = (store.vmPool || []).find((entry) => entry.id === item.vmId || entry.name === item.vmId);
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
  });
  publish('automation-job', { action: 'vm_switched', job });
  return { job: publicJob(job) };
}


module.exports = {
  assignAutomationJobVm,
  listAutomationQueue,
  moveAutomationQueueJob,
  pauseAutomationJob,
  resumeAutomationJob,
  switchAutomationJobVm
};
