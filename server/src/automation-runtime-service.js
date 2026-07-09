const config = require('./config');
const { redisCommand } = require('./redis-health');
const { appendBusinessEvent } = require('./repositories/business-repository');
const { readBusinessState } = require('./repositories/business-repository');
const { appendStep, nowIso } = require('./automation-job-shared');
const { pauseTerminalRuntime, releaseTerminalRuntime } = require('./tax-terminal-service');
const { assertRealIssuanceAllowed, isSampleOnly } = require('./product-mode');

const PREFIX = 'invoice:automation';

function findVm(store, vmId) {
  return (store.vmPool || []).find((item) => item.id === vmId || item.name === vmId);
}

function releaseAutomationRuntime(store, job, agentId = '') {
  const agent = (store.vmAgents || []).find((item) => item.id === (agentId || job.agentId));
  if (agent) Object.assign(agent, { status: agent.vmPaused ? 'paused' : 'idle', currentJobId: '', lastIdleAt: nowIso(), updatedAt: nowIso(), lastSeenAt: nowIso() });
  const vm = findVm(store, job.vmId);
  if (vm) Object.assign(vm, { status: vm.vmPaused ? 'paused' : 'idle', updatedAt: nowIso() });
  releaseTerminalRuntime(store, job);
}

function pauseAutomationRuntimeVm(store, job, reason, operator = 'automation') {
  const agent = (store.vmAgents || []).find((item) => item.id === job.agentId);
  if (agent) Object.assign(agent, { vmPaused: true, vmPausedReason: reason, vmPausedBy: operator, vmPausedAt: nowIso(), status: 'paused', currentJobId: '', updatedAt: nowIso() });
  const vm = findVm(store, job.vmId);
  if (vm) Object.assign(vm, { vmPaused: true, vmPausedReason: reason, vmPausedBy: operator, vmPausedAt: nowIso(), status: 'paused', updatedAt: nowIso() });
  pauseTerminalRuntime(store, job, reason, operator);
}

function moveRunningJobToManual(store, jobId, reason) {
  const job = (store.automationJobs || []).find((item) => item.id === jobId);
  if (!job) return null;
  Object.assign(job, { status: 'manual_required', lastErrorCode: 'VM_MANUALLY_PAUSED', lastErrorMessage: reason, updatedAt: nowIso() });
  appendStep(job, { status: job.status, step: 'vm_manually_paused', message: reason });
  releaseTerminalRuntime(store, job);
  return job;
}

function key(scope, tenantId = '') {
  return scope === 'global' ? `${PREFIX}:pause:global` : `${PREFIX}:pause:tenant:${tenantId}`;
}

async function readPause(scope, tenantId = '') {
  const raw = await redisCommand(['GET', key(scope, tenantId)]);
  return raw ? JSON.parse(raw) : { scope, tenantId, paused: false, realSubmitEnabled: false };
}

async function getAutomationRuntime(identity = {}) {
  if (!config.redisUrl) {
    const productionLike = ['staging', 'production'].includes(config.nodeEnv);
    return {
      available: false,
      failClosed: productionLike,
      global: { paused: false },
      tenant: { paused: false, realSubmitEnabled: !productionLike && config.rpaMode === 'real_submit' && config.realTaxSubmitEnabled }
    };
  }
  try {
    const tenantId = identity.tenantId || '';
    const [global, tenant] = await Promise.all([
      readPause('global'),
      tenantId ? readPause('tenant', tenantId) : Promise.resolve({ scope: 'tenant', tenantId, paused: false })
    ]);
    return { available: true, failClosed: false, global, tenant };
  } catch (error) {
    return { available: false, failClosed: true, error: error.message, global: { paused: true }, tenant: { paused: true } };
  }
}

async function assertAutomationRuntimeAvailable(tenantId) {
  const state = await getAutomationRuntime({ tenantId });
  if (state.failClosed || state.global.paused || state.tenant.paused) {
    const error = new Error(state.failClosed ? 'Redis 不可用，自动化已安全暂停' : '自动化通道已暂停');
    error.statusCode = 503;
    error.code = state.failClosed ? 'AUTOMATION_RUNTIME_UNAVAILABLE' : 'AUTOMATION_RUNTIME_PAUSED';
    throw error;
  }
  return state;
}

async function assertRealSubmitEnabled(tenantId) {
  assertRealIssuanceAllowed();
  if (config.rpaMode !== 'real_submit' || !config.realTaxSubmitEnabled) {
    throw Object.assign(new Error('真实税局提交总开关未开启'), { statusCode: 409, code: 'REAL_TAX_SUBMIT_DISABLED' });
  }
  const state = await assertAutomationRuntimeAvailable(tenantId);
  if (state.tenant.realSubmitEnabled !== true) {
    throw Object.assign(new Error('当前租户未获准真实税局提交'), { statusCode: 409, code: 'TENANT_REAL_SUBMIT_DISABLED' });
  }
  return state;
}

async function setAutomationRuntime(identity, input = {}) {
  if (isSampleOnly() && (input.paused === false || input.realSubmitEnabled === true)) {
    assertRealIssuanceAllowed();
  }
  const scope = String(input.scope || '').trim();
  const tenantId = scope === 'tenant'
    ? String(identity.allTenants ? input.tenantId : identity.tenantId || '').trim()
    : '';
  const reason = String(input.reason || '').trim().slice(0, 1000);
  if (!['global', 'tenant'].includes(scope)) throw Object.assign(new Error('scope 必须是 global 或 tenant'), { statusCode: 400 });
  if (scope === 'tenant' && !tenantId) throw Object.assign(new Error('tenantId 不能为空'), { statusCode: 400 });
  if (!reason) throw Object.assign(new Error('reason is required'), { statusCode: 400, code: 'MANUAL_REASON_REQUIRED' });
  const current = await readPause(scope, tenantId).catch(() => ({ scope, tenantId, paused: false, realSubmitEnabled: false }));
  const state = {
    scope,
    tenantId,
    paused: input.paused === undefined ? Boolean(current.paused) : input.paused !== false,
    realSubmitEnabled: scope === 'tenant'
      ? (input.realSubmitEnabled === undefined ? current.realSubmitEnabled === true : input.realSubmitEnabled === true)
      : false,
    reason,
    operator: identity.displayName || identity.accountId || '',
    updatedAt: new Date().toISOString()
  };
  await redisCommand(['SET', key(scope, tenantId), JSON.stringify(state)]);
  await appendBusinessEvent('opsRunReports', {
    id: `runtime_${Date.now().toString(36)}`,
    type: 'automation_runtime',
    status: 'pass',
    tenantId,
    summary: `${scope} automation ${state.paused ? 'paused' : 'resumed'}`,
    detail: state,
    createdAt: state.updatedAt
  });
  return state;
}

async function markAgentOnline(agent = {}) {
  assertRealIssuanceAllowed();
  if (!config.redisUrl || !agent.id) return;
  await redisCommand(['SET', `${PREFIX}:agent:${agent.id}`, JSON.stringify({
    agentId: agent.id,
    tenantId: agent.tenantId || '',
    terminalId: agent.terminalId || '',
    seenAt: new Date().toISOString()
  }), 'EX', '180']).catch(() => {});
}

async function enforceStaleUnknownResultPauses(now = Date.now()) {
  const store = await readBusinessState();
  const staleTenants = Array.from(new Set((store.automationJobs || [])
    .filter((job) => job.status === 'result_unknown'
      && now - Date.parse(job.updatedAt || job.lastFailureAt || job.createdAt || '') > 30 * 60 * 1000)
    .map((job) => job.tenantId)
    .filter(Boolean)));
  const pausedTenants = [];
  for (const tenantId of staleTenants) {
    const current = await getAutomationRuntime({ tenantId });
    if (current.tenant && current.tenant.paused) continue;
    await setAutomationRuntime({ allTenants: true, accountId: 'safety-monitor', displayName: '安全监控' }, {
      scope: 'tenant',
      tenantId,
      paused: true,
      reason: 'result_unknown 超过 30 分钟未核对，按安全策略自动暂停该租户真实提交'
    });
    pausedTenants.push(tenantId);
  }
  return { staleTenants, pausedTenants };
}

async function enforceCriticalReadinessPause(readiness = {}) {
  const criticalNames = new Set([
    'tax_policy_conflicts',
    'official_sample_coordinates',
    'tax_classification_catalog',
    'real_blue_evidence',
    'real_red_evidence',
    'agent_credentials',
    'tax_portal_binding',
    'tax_terminal_binding',
    'tax_secret_kms',
    'launch_approvals'
  ]);
  const failures = (readiness.checks || []).filter((check) => check.status === 'fail' && criticalNames.has(check.name));
  if (!failures.length) return { paused: false, failures: [] };
  const current = await getAutomationRuntime({});
  if (!(current.global && current.global.paused)) {
    await setAutomationRuntime({ allTenants: true, accountId: 'safety-monitor', displayName: '安全监控' }, {
      scope: 'global',
      paused: true,
      reason: `生产关键门禁失败，自动关闭全局真实提交：${failures.map((item) => item.name).join(',')}`
    });
  }
  return { paused: true, failures: failures.map((item) => item.name) };
}

module.exports = {
  assertAutomationRuntimeAvailable,
  assertRealSubmitEnabled,
  enforceCriticalReadinessPause,
  enforceStaleUnknownResultPauses,
  getAutomationRuntime,
  markAgentOnline,
  moveRunningJobToManual,
  pauseAutomationRuntimeVm,
  releaseAutomationRuntime,
  setAutomationRuntime
};
