const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { assertRealIssuanceAllowed } = require('./product-mode');

const DEVICE_KINDS = new Set(['tax_disk', 'ukey', 'digital_tax_account', 'software']);
const EXECUTION_MODES = new Set(['vm_agent', 'local_agent', 'remote_desktop']);
const TERMINAL_STATUSES = new Set(['offline', 'idle', 'busy', 'paused', 'maintenance', 'error']);
const LOGIN_STATES = new Set(['unknown', 'logged_in', 'needs_auth', 'expired']);
const QUOTA_STATES = new Set(['unknown', 'ok', 'low', 'empty']);

function terminalDirectOptions(tenantId) {
  return {
    directScope: {
      tenantId,
      readCollections: ['taxTerminals', 'automationJobs', 'vmAgents', 'vmPool'],
      writeCollections: [
        'taxTerminals', 'automationJobs', 'vmAgents', 'vmPool',
        'invoiceRequestEvents', 'auditEvents'
      ]
    }
  };
}

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxLength = 200) {
  return String(value || '').trim().slice(0, maxLength);
}

function cleanList(value, max = 30) {
  return (Array.isArray(value) ? value : String(value || '').split(/[,，、\s]+/))
    .map((item) => cleanText(item, 120))
    .filter(Boolean)
    .slice(0, max);
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function ensureTaxTerminals(store) {
  store.taxTerminals = Array.isArray(store.taxTerminals) ? store.taxTerminals : [];
  return store.taxTerminals;
}

function enumValue(set, value, fallback) {
  const text = cleanText(value, 80);
  return set.has(text) ? text : fallback;
}

function normalizeTerminal(input = {}, current = {}, identity = {}) {
  const id = cleanText(input.id || current.id || createId('terminal'), 120);
  const tenantId = cleanText(identity.allTenants
    ? input.tenantId || current.tenantId || identity.tenantId || 'default'
    : identity.tenantId, 80);
  const now = nowIso();
  return {
    id,
    tenantId,
    sellerTaxNumber: cleanText(input.sellerTaxNumber || current.sellerTaxNumber, 80),
    sellerCompanyName: cleanText(input.sellerCompanyName || current.sellerCompanyName, 160),
    deviceKind: enumValue(DEVICE_KINDS, input.deviceKind || current.deviceKind, 'digital_tax_account'),
    executionMode: enumValue(EXECUTION_MODES, input.executionMode || current.executionMode, 'vm_agent'),
    vmId: cleanText(input.vmId || current.vmId, 120),
    agentId: cleanText(input.agentId || current.agentId, 120),
    region: cleanText(input.region || current.region || 'jiangsu-suzhou', 80),
    supportedInvoiceTypes: cleanList(input.supportedInvoiceTypes !== undefined ? input.supportedInvoiceTypes : current.supportedInvoiceTypes),
    supportedInvoiceMediums: cleanList(input.supportedInvoiceMediums !== undefined ? input.supportedInvoiceMediums : current.supportedInvoiceMediums),
    supportedInvoiceKinds: cleanList(input.supportedInvoiceKinds !== undefined ? input.supportedInvoiceKinds : current.supportedInvoiceKinds),
    status: enumValue(TERMINAL_STATUSES, input.status || current.status, 'offline'),
    loginState: enumValue(LOGIN_STATES, input.loginState || current.loginState, 'unknown'),
    quotaState: enumValue(QUOTA_STATES, input.quotaState || current.quotaState, 'unknown'),
    remainingCount: Number(input.remainingCount ?? current.remainingCount ?? 0),
    remainingAmount: cleanText(input.remainingAmount ?? current.remainingAmount, 40),
    currentJobId: cleanText(input.currentJobId || current.currentJobId, 120),
    lockExpiresAt: cleanText(input.lockExpiresAt || current.lockExpiresAt, 40),
    lastHeartbeatAt: cleanText(input.lastHeartbeatAt || current.lastHeartbeatAt, 40),
    lastErrorCode: cleanText(input.lastErrorCode || current.lastErrorCode, 120),
    lastErrorMessage: cleanText(input.lastErrorMessage || current.lastErrorMessage, 500),
    priority: Number(input.priority ?? current.priority ?? 0),
    tags: cleanList(input.tags !== undefined ? input.tags : current.tags),
    controlCommands: Array.isArray(current.controlCommands) ? current.controlCommands.slice(-100) : [],
    createdAt: current.createdAt || now,
    updatedAt: now
  };
}

function publicTerminal(terminal = {}) {
  return { ...terminal };
}

function terminalVisible(identity = {}, terminal = {}) {
  return identity.allTenants || Boolean(terminal.tenantId && terminal.tenantId === identity.tenantId);
}

function terminalOwnsJob(terminal = {}, job = {}) {
  return Boolean(terminal.tenantId && job.tenantId === terminal.tenantId);
}

function requireTerminal(store, identity = {}, terminalId) {
  const id = cleanText(terminalId, 120);
  const terminal = ensureTaxTerminals(store).find((item) => item.id === id && terminalVisible(identity, item));
  if (!terminal) throw Object.assign(new Error('终端不存在'), { statusCode: 404 });
  return terminal;
}

async function listTaxTerminals(identity = {}, filter = {}) {
  const store = await readBusinessState();
  const sellerTaxNumber = cleanText(filter.sellerTaxNumber, 80);
  const status = cleanText(filter.status, 40);
  return {
    terminals: ensureTaxTerminals(store)
      .filter((terminal) => terminalVisible(identity, terminal))
      .filter((terminal) => !sellerTaxNumber || terminal.sellerTaxNumber === sellerTaxNumber)
      .filter((terminal) => !status || terminal.status === status)
      .map(publicTerminal)
  };
}

async function saveTaxTerminal(identity = {}, input = {}) {
  assertRealIssuanceAllowed();
  return updateBusinessState((store) => {
    const terminals = ensureTaxTerminals(store);
    const id = cleanText(input.id, 120);
    const index = id ? terminals.findIndex((item) => item.id === id) : -1;
    if (index >= 0 && !terminalVisible(identity, terminals[index])) {
      throw Object.assign(new Error('终端不存在'), { statusCode: 404 });
    }
    const current = index >= 0 ? terminals[index] : {};
    const terminal = normalizeTerminal(input, current, identity);
    if (index >= 0) terminals[index] = terminal;
    else terminals.push(terminal);
    return { terminal: publicTerminal(terminal) };
  }, terminalDirectOptions(identity.tenantId || input.tenantId));
}

async function listTaxTerminalJobs(identity = {}, terminalId) {
  const store = await readBusinessState();
  const terminal = requireTerminal(store, identity, terminalId);
  return {
    terminal: publicTerminal(terminal),
    jobs: (store.automationJobs || [])
      .filter((job) => job.terminalId === terminal.id || job.preferredTerminalId === terminal.id)
      .filter((job) => terminalOwnsJob(terminal, job))
      .map((job) => ({ ...job }))
  };
}

async function listTaxTerminalAudit(identity = {}, terminalId) {
  const store = await readBusinessState();
  const terminal = requireTerminal(store, identity, terminalId);
  return { items: (terminal.controlCommands || []).slice().reverse() };
}

function terminalMatchesRequest(terminal = {}, request = {}, job = {}) {
  if (!terminal.tenantId || terminal.tenantId !== request.tenantId) return false;
  const sellerTaxNumber = cleanText(request.seller && request.seller.taxNumber, 80);
  if (terminal.sellerTaxNumber && sellerTaxNumber && terminal.sellerTaxNumber !== sellerTaxNumber) return false;
  if (job.preferredTerminalId && terminal.id !== job.preferredTerminalId) return false;
  if (terminal.status !== 'idle') return false;
  if (terminal.currentJobId) return false;
  if (!['logged_in', 'needs_auth'].includes(terminal.loginState)) return false;
  if (!['ok', 'unknown'].includes(terminal.quotaState)) return false;
  if (terminal.supportedInvoiceTypes.length && !terminal.supportedInvoiceTypes.includes(request.invoiceType)) return false;
  if (terminal.supportedInvoiceMediums.length && !terminal.supportedInvoiceMediums.includes(request.invoiceMedium || 'digital')) return false;
  if (terminal.supportedInvoiceKinds.length && !terminal.supportedInvoiceKinds.includes(request.invoiceKind || 'normal')) return false;
  return true;
}

function terminalQueueShardKey(terminal = {}, request = {}) {
  return [
    request.tenantId || terminal.tenantId || '',
    terminal.sellerTaxNumber || request.seller && request.seller.taxNumber || '',
    terminal.id || ''
  ].join(':');
}

function markJobsWaitingForDevice(store) {
  const requests = new Map((store.invoiceRequests || []).map((item) => [item.id, item]));
  (store.automationJobs || []).forEach((job) => {
    if (job.status !== 'approved' || job.terminalId) return;
    const request = requests.get(job.invoiceRequestId);
    if (!request) return;
    const hasEligible = ensureTaxTerminals(store).some((terminal) => terminalMatchesRequest(terminal, request, job));
    job.dispatchState = hasEligible ? (job.dispatchState || 'queued') : 'waiting_device';
    job.dispatchReason = hasEligible ? '' : '没有在线、空闲、登录态和额度正常的匹配终端';
  });
}

function releaseAgentAndVm(store, job) {
  const agent = (store.vmAgents || []).find((item) => item.id === job.agentId);
  if (agent) {
    agent.status = agent.vmPaused ? 'paused' : 'idle';
    agent.currentJobId = '';
    agent.lastIdleAt = nowIso();
    agent.updatedAt = nowIso();
  }
  const vm = (store.vmPool || []).find((item) => item.id === job.vmId || item.name === job.vmId);
  if (vm) {
    vm.status = vm.vmPaused ? 'paused' : 'idle';
    vm.updatedAt = nowIso();
  }
}

async function pauseTaxTerminal(identity = {}, terminalId, input = {}) {
  assertRealIssuanceAllowed();
  const reason = cleanText(input.reason || input.message, 500);
  if (!reason) throw Object.assign(new Error('reason is required'), { statusCode: 400, code: 'MANUAL_REASON_REQUIRED' });
  return updateBusinessState((store) => {
    const terminal = requireTerminal(store, identity, terminalId);
    const job = terminal.currentJobId && (store.automationJobs || [])
      .find((item) => item.id === terminal.currentJobId && terminalOwnsJob(terminal, item));
    if (job) {
      job.status = 'manual_required';
      job.lastErrorCode = 'TERMINAL_PAUSED';
      job.lastErrorMessage = reason;
      job.dispatchState = 'blocked';
      job.dispatchReason = reason;
      job.updatedAt = nowIso();
      releaseAgentAndVm(store, job);
    }
    terminal.status = 'paused';
    terminal.currentJobId = '';
    terminal.lockExpiresAt = '';
    terminal.lastErrorCode = 'TERMINAL_PAUSED';
    terminal.lastErrorMessage = reason;
    terminal.pausedBy = cleanText(input.operator || identity.displayName || identity.accountId, 120);
    terminal.pausedAt = nowIso();
    terminal.updatedAt = nowIso();
    return { terminal: publicTerminal(terminal), job: job ? { ...job } : undefined };
  }, terminalDirectOptions(identity.tenantId || input.tenantId));
}

async function resumeTaxTerminal(identity = {}, terminalId, input = {}) {
  assertRealIssuanceAllowed();
  return updateBusinessState((store) => {
    const terminal = requireTerminal(store, identity, terminalId);
    terminal.status = terminal.currentJobId ? 'busy' : 'idle';
    terminal.lastErrorCode = '';
    terminal.lastErrorMessage = '';
    terminal.resumedBy = cleanText(input.operator || identity.displayName || identity.accountId, 120);
    terminal.resumedAt = nowIso();
    terminal.updatedAt = nowIso();
    markJobsWaitingForDevice(store);
    return { terminal: publicTerminal(terminal) };
  }, terminalDirectOptions(identity.tenantId || input.tenantId));
}

async function clearTaxTerminalLock(identity = {}, terminalId, input = {}) {
  assertRealIssuanceAllowed();
  return updateBusinessState((store) => {
    const terminal = requireTerminal(store, identity, terminalId);
    const job = terminal.currentJobId && (store.automationJobs || [])
      .find((item) => item.id === terminal.currentJobId && terminalOwnsJob(terminal, item));
    if (job && ['vm_assigned', 'waiting_tax_auth', 'filling', 'precheck_waiting_confirm'].includes(job.status)) {
      releaseAgentAndVm(store, job);
      job.status = 'approved';
      job.agentId = '';
      job.vmId = '';
      job.terminalId = '';
      job.leaseExpiresAt = '';
      job.dispatchState = 'queued';
      job.dispatchReason = cleanText(input.reason || input.message || '终端锁已清理', 500);
      job.updatedAt = nowIso();
    }
    terminal.currentJobId = '';
    terminal.lockExpiresAt = '';
    terminal.status = terminal.status === 'paused' ? 'paused' : 'idle';
    terminal.updatedAt = nowIso();
    return { terminal: publicTerminal(terminal), job: job ? { ...job } : undefined };
  }, terminalDirectOptions(identity.tenantId || input.tenantId));
}

function upsertAgentTerminalInStore(store, input = {}, agent = {}) {
  assertRealIssuanceAllowed();
  const terminalId = cleanText(input.terminalId, 120);
  if (!terminalId) return null;
  const terminals = ensureTaxTerminals(store);
  const current = terminals.find((item) => item.id === terminalId) || {};
  const profile = Object.values(store.sellerProfiles || {}).find((item) => (
    item.tenantId === input.tenantId || item.taxNumber === input.sellerTaxNumber
  )) || {};
  const terminal = normalizeTerminal({
    ...current,
    ...input,
    id: terminalId,
    tenantId: input.tenantId || current.tenantId || profile.tenantId || 'default',
    sellerTaxNumber: input.sellerTaxNumber || current.sellerTaxNumber || profile.taxNumber,
    sellerCompanyName: input.sellerCompanyName || current.sellerCompanyName || profile.companyName,
    agentId: agent.id || input.agentId || current.agentId,
    vmId: agent.vmId || input.vmId || current.vmId,
    status: input.status || (agent.currentJobId ? 'busy' : 'idle'),
    loginState: input.loginState || current.loginState || 'logged_in',
    quotaState: input.quotaState || current.quotaState || 'ok',
    lastHeartbeatAt: nowIso()
  }, current, { tenantId: input.tenantId || current.tenantId || profile.tenantId });
  const index = terminals.findIndex((item) => item.id === terminal.id);
  if (index >= 0) terminals[index] = terminal;
  else terminals.push(terminal);
  return terminal;
}

function lockTerminalForJob(store, terminal, job, request, agent, leaseExpiresAt) {
  assertRealIssuanceAllowed(request);
  if (!terminal) return;
  terminal.status = 'busy';
  terminal.agentId = agent.id;
  terminal.vmId = agent.vmId || terminal.vmId;
  terminal.currentJobId = job.id;
  terminal.lockExpiresAt = leaseExpiresAt;
  terminal.lastHeartbeatAt = nowIso();
  terminal.updatedAt = nowIso();
  job.terminalId = terminal.id;
  job.dispatchState = 'assigned';
  job.dispatchReason = '';
  job.queueShardKey = terminalQueueShardKey(terminal, request);
}

function releaseTerminalRuntime(store, job, input = {}) {
  const terminalId = cleanText(input.terminalId || job.terminalId, 120);
  if (!terminalId) return;
  const terminal = ensureTaxTerminals(store).find((item) => item.id === terminalId);
  if (!terminal) return;
  terminal.currentJobId = '';
  terminal.lockExpiresAt = '';
  terminal.status = terminal.status === 'paused' ? 'paused' : 'idle';
  terminal.lastHeartbeatAt = nowIso();
  terminal.updatedAt = nowIso();
}

function pauseTerminalRuntime(store, job, reason, operator = 'automation') {
  const terminal = ensureTaxTerminals(store).find((item) => item.id === job.terminalId);
  if (!terminal) return;
  terminal.status = 'paused';
  terminal.currentJobId = '';
  terminal.lockExpiresAt = '';
  terminal.lastErrorCode = 'AUTH_OR_VM';
  terminal.lastErrorMessage = cleanText(reason, 500);
  terminal.updatedAt = nowIso();
  terminal.pausedBy = cleanText(operator, 120);
  terminal.pausedAt = nowIso();
}

module.exports = {
  listTaxTerminalAudit,
  listTaxTerminalJobs,
  listTaxTerminals,
  lockTerminalForJob,
  markJobsWaitingForDevice,
  pauseTerminalRuntime,
  pauseTaxTerminal,
  releaseTerminalRuntime,
  resumeTaxTerminal,
  saveTaxTerminal,
  clearTaxTerminalLock,
  terminalMatchesRequest,
  upsertAgentTerminalInStore
};
