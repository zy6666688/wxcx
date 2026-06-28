const crypto = require('node:crypto');
const config = require('./config');
const { validateRequestForAutomation } = require('./automation-rules');

const ACTIVE_STATUSES = [
  'waiting_owner_approval',
  'approved',
  'vm_assigned',
  'waiting_tax_auth',
  'filling',
  'precheck_waiting_confirm',
  'submitting'
];

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxLength = 500) {
  return String(value || '').trim().slice(0, maxLength);
}

function createToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function publicJob(job) {
  return { ...job };
}

function queueOrderOf(job = {}) {
  const value = Number(job.queueOrder);
  if (Number.isFinite(value) && value > 0) return value;
  return Date.parse(job.ownerApprovedAt || job.createdAt || '') || 0;
}

function nextQueueOrder(store) {
  const max = Math.max(0, ...(store.automationJobs || []).map(queueOrderOf));
  return Math.max(Date.now(), max + 1);
}

function ensureQueueOrder(store, job) {
  if (Number.isFinite(Number(job.queueOrder)) && Number(job.queueOrder) > 0) return;
  job.queueOrder = nextQueueOrder(store);
}

function queueSort(left, right) {
  return queueOrderOf(left) - queueOrderOf(right)
    || String(left.ownerApprovedAt || left.createdAt).localeCompare(String(right.ownerApprovedAt || right.createdAt))
    || String(left.id).localeCompare(String(right.id));
}

function isLiveAgent(agent = {}) {
  const lastSeen = Date.parse(agent.lastSeenAt || '');
  return Boolean(lastSeen && Date.now() - lastSeen < 2 * 60 * 1000);
}

function idleSince(agent = {}) {
  return Date.parse(agent.lastIdleAt || agent.lastSeenAt || agent.createdAt || '') || 0;
}

function liveIdleAgents(store, region = '') {
  return (store.vmAgents || [])
    .filter((agent) => isLiveAgent(agent)
      && agent.status === 'idle'
      && !agent.currentJobId
      && (!region || agent.region === region))
    .sort((left, right) => idleSince(left) - idleSince(right) || String(left.id).localeCompare(String(right.id)));
}

function requireAgent(request) {
  const supplied = request.headers['x-agent-token'];
  if (!supplied || supplied !== config.automationAgentToken) {
    const error = new Error('VM Agent 认证失败');
    error.statusCode = 401;
    error.code = 'AGENT_UNAUTHORIZED';
    throw error;
  }
}

function appendStep(job, input = {}) {
  job.steps = job.steps || [];
  job.steps.push({
    id: createId('automation_step'),
    status: cleanText(input.status || job.status, 80),
    step: cleanText(input.step || input.status || 'event', 120),
    message: cleanText(input.message || input.log || '', 1000),
    screenshotPath: cleanText(input.screenshotPath, 500),
    createdAt: nowIso()
  });
  job.steps = job.steps.slice(-200);
}

function appendRequestEvent(store, request, type, operator, detail) {
  store.invoiceRequestEvents = store.invoiceRequestEvents || [];
  store.invoiceRequestEvents.unshift({
    id: createId('event'),
    tenantId: request.tenantId,
    invoiceRequestId: request.id,
    eventType: type,
    operator: cleanText(operator, 120) || 'automation',
    detail: cleanText(detail, 800),
    createdAt: nowIso()
  });
  store.invoiceRequestEvents = store.invoiceRequestEvents.slice(0, 10000);
}

function isSimulationRequest(request = {}) {
  return Boolean(request.special && request.special.simulation === true);
}

function assertOwnerBypassAllowed(request) {
  if (!config.automationTestBypassOwnerApproval) return false;
  if (!isSimulationRequest(request)) return false;
  if (config.rpaMode === 'real_submit') {
    const error = new Error('测试授权旁路不能用于 real_submit 模式');
    error.statusCode = 409;
    error.code = 'AUTOMATION_BYPASS_FORBIDDEN';
    throw error;
  }
  return true;
}

function releaseExpiredLeases(store) {
  const now = Date.now();
  (store.automationJobs || []).forEach((job) => {
    if (!job.leaseExpiresAt || Date.parse(job.leaseExpiresAt) > now) return;
    if (!['vm_assigned', 'waiting_tax_auth', 'filling'].includes(job.status)) return;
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
    job.status = 'approved';
    ensureQueueOrder(store, job);
    job.agentId = '';
    job.vmId = '';
    job.leaseExpiresAt = '';
    job.updatedAt = nowIso();
    appendStep(job, {
      status: job.status,
      step: 'lease_expired',
      message: 'VM Agent lease 超时，任务已回收等待重新分配'
    });
  });
}

function ensureCanStart(store, request, identity) {
  if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  }
  if (request.status !== 'ready_to_issue' && request.status !== 'issue_failed') {
    const error = new Error('只有待开票或失败待处理的申请可以进入自动化开票');
    error.statusCode = 409;
    error.code = 'AUTOMATION_STATUS_NOT_READY';
    throw error;
  }
  const active = (store.automationJobs || []).find((job) => (
    job.invoiceRequestId === request.id && ACTIVE_STATUSES.includes(job.status)
  ));
  if (active) {
    const error = new Error('这张申请已有自动化任务正在处理中');
    error.statusCode = 409;
    error.code = 'AUTOMATION_JOB_ALREADY_ACTIVE';
    throw error;
  }
  validateRequestForAutomation(request);
}


module.exports = {
  ACTIVE_STATUSES,
  appendRequestEvent,
  appendStep,
  assertOwnerBypassAllowed,
  cleanText,
  createId,
  createToken,
  ensureCanStart,
  ensureQueueOrder,
  idleSince,
  isLiveAgent,
  liveIdleAgents,
  nowIso,
  publicJob,
  queueOrderOf,
  queueSort,
  releaseExpiredLeases,
  requireAgent
};