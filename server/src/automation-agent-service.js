const crypto = require('node:crypto');
const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { getAutomationPayload } = require('./automation-request-port');
const { sendAutomationNotice } = require('./wecom-service');
const { publish } = require('./issuance-events');
const { decryptPassword } = require('./tax-portal-secret-service');
const {
  assertIssuerComplianceAgentFresh,
  assertRequestCanIssueInStore
} = require('./compliance-service');
const {
  assertAgentTransition,
  assertCanConfirmSubmit,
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
const {
  lockTerminalForJob,
  markJobsWaitingForDevice,
  releaseTerminalRuntime,
  terminalMatchesRequest,
  upsertAgentTerminalInStore
} = require('./tax-terminal-service');
const {
  assertAutomationRuntimeAvailable,
  assertRealSubmitEnabled,
  markAgentOnline,
  releaseAutomationRuntime
} = require('./automation-runtime-service');
const { uploadInvoiceFile } = require('./attachment-service');
const { evaluateStandingAutomationPolicyInStore } = require('./automation-policy-service');
const { freezeInvoiceRequestSnapshot } = require('./invoice-request-contract-service');
const {
  authorizeExecutionPermitInStore,
  markExecutionPermitResultInStore
} = require('./execution-permit-service');
const { assertRealIssuanceAllowed } = require('./product-mode');
const {
  transitionInvoiceRequestInStore
} = require('./invoice-request-transition-service');

function agentTokenHash(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function activeCredential(agent = {}) {
  return Boolean(agent.credentialHash
    && cleanText(agent.tenantId, 120)
    && !agent.credentialRevokedAt
    && Date.parse(agent.credentialExpiresAt || '') > Date.now());
}

function agentDirectOptions(tenantId, requestId, client) {
  return {
    directScope: {
      client,
      tenantId,
      requestId,
      readCollections: [
        'automationJobs', 'invoiceRequests', 'invoiceFiles',
        'invoiceLifecycleActions', 'executionPermits',
        'vmAgents', 'vmPool', 'taxTerminals'
      ],
      writeCollections: [
        'automationJobs', 'invoiceRequests', 'invoiceFiles',
        'invoiceLifecycleActions', 'executionPermits',
        'vmAgents', 'vmPool', 'taxTerminals',
        'invoiceRequestEvents', 'auditEvents'
      ]
    }
  };
}

async function requireAgent(request, claimedAgentId = '') {
  assertRealIssuanceAllowed();
  const supplied = String(request.headers['x-agent-token'] || '');
  const store = await readBusinessState();
  const hash = agentTokenHash(supplied);
  const agent = (store.vmAgents || []).find((item) => activeCredential(item) && item.credentialHash === hash);
  if (agent && (!claimedAgentId || agent.id === cleanText(claimedAgentId, 120))) {
    return { agentId: agent.id, tenantId: agent.tenantId || '', terminalId: agent.terminalId || '' };
  }
  const legacyAllowed = !['production', 'staging'].includes(config.nodeEnv)
    && supplied
    && supplied === config.automationAgentToken
    && !(store.vmAgents || []).some((item) => item.id === claimedAgentId && item.credentialHash);
  if (legacyAllowed) return { agentId: cleanText(claimedAgentId, 120), tenantId: '', terminalId: '', legacy: true };
  const error = new Error('VM Agent 认证失败');
  error.statusCode = 401;
  error.code = 'AGENT_UNAUTHORIZED';
  throw error;
}

async function rotateAgentCredential(identity, agentId, input = {}) {
  assertRealIssuanceAllowed();
  const id = cleanText(agentId, 120);
  const tenantId = identity.allTenants ? cleanText(input.tenantId, 120) : identity.tenantId;
  if (!id || !tenantId) throw Object.assign(new Error('agentId 和 tenantId 不能为空'), { statusCode: 400 });
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + Math.max(1, Math.min(Number(input.expiresInDays) || 90, 365)) * 86400000).toISOString();
  const agent = await updateBusinessState((store) => {
    store.vmAgents = store.vmAgents || [];
    let item = store.vmAgents.find((entry) => entry.id === id);
    if (item && !identity.allTenants && item.tenantId && item.tenantId !== identity.tenantId) {
      throw Object.assign(new Error('VM Agent 不存在'), { statusCode: 404 });
    }
    if (!item) {
      item = { id, vmId: cleanText(input.vmId || id, 120), status: 'offline', capabilities: [], createdAt: nowIso() };
      store.vmAgents.push(item);
    }
    Object.assign(item, {
      tenantId,
      terminalId: cleanText(input.terminalId || item.terminalId, 120),
      credentialHash: agentTokenHash(token),
      credentialVersion: Number(item.credentialVersion || 0) + 1,
      credentialExpiresAt: expiresAt,
      credentialRevokedAt: '',
      credentialUpdatedBy: cleanText(identity.displayName || identity.accountId, 120),
      updatedAt: nowIso()
    });
    return { ...item };
  });
  return { agentId: agent.id, credentialVersion: agent.credentialVersion, token, expiresAt };
}

async function revokeAgentCredential(identity, agentId) {
  assertRealIssuanceAllowed();
  const id = cleanText(agentId, 120);
  return updateBusinessState((store) => {
    const agent = (store.vmAgents || []).find((item) => item.id === id
      && (identity.allTenants || item.tenantId === identity.tenantId));
    if (!agent) throw Object.assign(new Error('VM Agent 不存在'), { statusCode: 404 });
    agent.credentialRevokedAt = nowIso();
    agent.credentialUpdatedBy = cleanText(identity.displayName || identity.accountId, 120);
    agent.updatedAt = nowIso();
    return { agentId: agent.id, revokedAt: agent.credentialRevokedAt };
  });
}

async function registerAgent(input = {}) {
  assertRealIssuanceAllowed();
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
    if (input.tenantId && item.tenantId && item.tenantId !== input.tenantId) {
      throw Object.assign(new Error('VM Agent 租户绑定不匹配'), { statusCode: 403, code: 'AGENT_TENANT_FORBIDDEN' });
    }
    item.vmId = cleanText(input.vmId || item.vmId || agentId, 120);
    if (input.tenantId) item.tenantId = cleanText(input.tenantId, 120);
    item.region = cleanText(input.region || item.region || config.automationDefaultRegion, 80);
    item.status = item.vmPaused ? 'paused' : (item.currentJobId ? 'busy' : cleanText(input.status || item.status || 'idle', 40));
    item.capabilities = Array.isArray(input.capabilities) ? input.capabilities.map(String).slice(0, 20) : item.capabilities;
    item.ecsInstanceId = cleanText(input.ecsInstanceId || item.ecsInstanceId, 160);
    item.agentBuildVersion = cleanText(input.agentBuildVersion || item.agentBuildVersion, 120);
    item.browserVersion = cleanText(input.browserVersion || item.browserVersion, 120);
    item.adapterVersion = cleanText(input.adapterVersion || item.adapterVersion, 120);
    item.lastSeenAt = nowIso();
    if (item.status === 'idle' && !item.lastIdleAt) item.lastIdleAt = nowIso();
    item.updatedAt = nowIso();
    const heartbeatJobId = cleanText(input.jobId, 120);
    if (heartbeatJobId) {
      const job = (store.automationJobs || []).find((entry) => entry.id === heartbeatJobId
        && entry.agentId === item.id
        && (!item.tenantId || entry.tenantId === item.tenantId));
      if (!job) throw Object.assign(new Error('当前 Agent 无权续租该任务'), { statusCode: 403, code: 'AGENT_JOB_FORBIDDEN' });
      job.leaseExpiresAt = new Date(Date.now() + Number(input.leaseMs || 15 * 60 * 1000)).toISOString();
      job.updatedAt = nowIso();
    }
    store.vmPool = store.vmPool || [];
    let vm = store.vmPool.find((entry) => entry.id === item.vmId || entry.name === item.vmId);
    if (vm && item.tenantId && vm.tenantId && vm.tenantId !== item.tenantId) {
      throw Object.assign(new Error('VM 已绑定其他租户'), { statusCode: 403, code: 'VM_TENANT_FORBIDDEN' });
    }
    if (!vm) {
      vm = {
        id: item.vmId,
        name: item.vmId,
        provider: 'agent',
        agentId: item.id,
        tenantId: item.tenantId || '',
        status: item.currentJobId ? 'busy' : 'idle',
        createdAt: nowIso(),
        updatedAt: nowIso()
      };
      store.vmPool.push(vm);
    }
    vm.agentId = item.id;
    if (item.tenantId) vm.tenantId = item.tenantId;
    vm.status = item.vmPaused || vm.vmPaused ? 'paused' : (item.currentJobId ? 'busy' : 'idle');
    vm.updatedAt = nowIso();
    upsertAgentTerminalInStore(store, input, item);
    return item;
  });
  await markAgentOnline(agent);
  return { agent };
}

async function claimAgentJob(input = {}) {
  assertRealIssuanceAllowed();
  const agentId = cleanText(input.agentId, 120);
  if (!agentId) throw Object.assign(new Error('AGENT_ID 不能为空'), { statusCode: 400 });
  const region = cleanText(input.region || config.automationDefaultRegion, 80);
  await assertAutomationRuntimeAvailable(input.agentTenantId || '');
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
    if (input.agentTenantId && agent.tenantId && agent.tenantId !== input.agentTenantId) {
      throw Object.assign(new Error('VM Agent 租户绑定不匹配'), { statusCode: 403, code: 'AGENT_TENANT_FORBIDDEN' });
    }
    const agentTenantId = cleanText(input.agentTenantId || agent.tenantId, 120);
    if (agentTenantId) agent.tenantId = agentTenantId;
    agent.lastSeenAt = nowIso();
    if (agent.vmPaused || agent.status === 'paused') {
      agent.status = 'paused';
      agent.currentJobId = '';
      agent.updatedAt = nowIso();
      return { agent, job: null };
    }
    if (agent.currentJobId) {
      agent.status = 'busy';
      agent.updatedAt = nowIso();
      return { agent, job: null };
    }
    agent.status = 'idle';
    if (!agent.lastIdleAt) agent.lastIdleAt = nowIso();
    const terminalId = cleanText(input.terminalId, 120);
    const existingTerminal = terminalId && (store.taxTerminals || []).find((item) => item.id === terminalId);
    if (terminalId && !existingTerminal) {
      throw Object.assign(new Error('终端不存在，请先注册或在中控台创建终端'), { statusCode: 404, code: 'TERMINAL_NOT_FOUND' });
    }
    if (existingTerminal && existingTerminal.agentId && existingTerminal.agentId !== agentId) {
      throw Object.assign(new Error('终端已绑定其他 Agent'), { statusCode: 403, code: 'TERMINAL_AGENT_FORBIDDEN' });
    }
    if (existingTerminal && agentTenantId && existingTerminal.tenantId !== agentTenantId) {
      throw Object.assign(new Error('终端不属于当前 Agent 租户'), { statusCode: 403, code: 'TERMINAL_TENANT_FORBIDDEN' });
    }
    const terminal = upsertAgentTerminalInStore(store, input, agent);
    markJobsWaitingForDevice(store);
    if (terminal && terminal.status !== 'idle') {
      agent.updatedAt = nowIso();
      return { agent, job: null };
    }
    const requests = new Map((store.invoiceRequests || []).map((request) => [request.id, request]));
    const legacyDevelopmentAgent = !agentTenantId && !['production', 'staging'].includes(config.nodeEnv);
    const firstIdleAgent = terminal ? null : liveIdleAgents(store, region)
      .filter((candidate) => legacyDevelopmentAgent ? !candidate.tenantId : candidate.tenantId === agentTenantId)[0];
    const job = (store.automationJobs || [])
      .filter((item) => (item.status === 'approved'
          || (item.status === 'waiting_counterparty' && (!item.nextCheckAt || Date.parse(item.nextCheckAt) <= Date.now())))
        && (agentTenantId ? item.tenantId === agentTenantId : legacyDevelopmentAgent)
        && item.queuePaused !== true
        && (!region || item.region === region)
        && (!item.preferredAgentId || item.preferredAgentId === agentId)
        && (!terminal || terminalMatchesRequest(terminal, requests.get(item.invoiceRequestId), item))
        && (terminal || !item.preferredTerminalId))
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
    if (request) {
      const gate = assertRequestCanIssueInStore(store, request, { allowRedConfirmationPending: request.sourceChannel === 'red_letter' });
      if (job.complianceAgentSnapshotHash && gate.agentVerdict.snapshotHash !== job.complianceAgentSnapshotHash) {
        job.status = 'manual_required';
        job.lastErrorCode = 'AUTOMATION_SNAPSHOT_CHANGED';
        job.lastErrorMessage = '老板授权后开票关键字段已变化，必须重新创建任务并重新授权';
        job.updatedAt = nowIso();
        appendStep(job, { status: job.status, step: 'snapshot_changed', message: job.lastErrorMessage });
        agent.status = 'idle';
        agent.currentJobId = '';
        agent.updatedAt = nowIso();
        return { agent, job: null };
      }
      job.complianceAgentVerdict = gate.agentVerdict;
      job.complianceAgentSnapshotHash = gate.agentVerdict.snapshotHash;
    }
    job.resumeAction = job.status === 'waiting_counterparty' ? 'check_counterparty' : '';
    job.status = 'vm_assigned';
    ensureQueueOrder(store, job);
    job.agentId = agentId;
    job.vmId = agent.vmId || agentId;
    job.leaseExpiresAt = new Date(Date.now() + Number(input.leaseMs || 15 * 60 * 1000)).toISOString();
    job.taxLoginSecretIssuedAt = '';
    job.taxLoginSecretIssuedTo = '';
    job.taxLoginSecretExpiresAt = '';
    job.dispatchState = terminal ? 'assigned' : (job.dispatchState || 'assigned');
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
    if (terminal && request) lockTerminalForJob(store, terminal, job, request, agent, job.leaseExpiresAt);
    return { agent, job };
  }, {
    directScope: {
      tenantId: input.agentTenantId,
      claimAutomationJobs: true,
      readCollections: [
        'automationJobs', 'invoiceRequests', 'vmAgents', 'vmPool',
        'taxTerminals', 'executionPermits', 'invoiceLifecycleActions'
      ],
      writeCollections: [
        'automationJobs', 'invoiceRequests', 'vmAgents', 'vmPool',
        'taxTerminals', 'invoiceRequestEvents', 'auditEvents'
      ]
    }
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
  }, {
    directScope: {
      tenantId: input.agentTenantId,
      readCollections: ['automationJobs'],
      writeCollections: ['automationJobs']
    }
  });
  return { agent: claimed.agent, job: publicJob(claimed.job), payload: payload.payload };
}

async function recordAgentEvent(jobId, input = {}) {
  assertRealIssuanceAllowed();
  const agentId = cleanText(input.agentId, 120);
  const requestedStatus = cleanText(input.status, 80);
  if (requestedStatus === 'precheck_waiting_confirm') {
    const snapshotStore = await readBusinessState();
    const snapshotJob = (snapshotStore.automationJobs || []).find((item) => item.id === jobId);
    if (snapshotJob && snapshotJob.standingAuthorizationId) {
      await assertAutomationRuntimeAvailable(snapshotJob.tenantId || '');
      await assertRealSubmitEnabled(snapshotJob.tenantId || '');
    }
  }
  const updated = await updateBusinessState((store) => {
    const job = (store.automationJobs || []).find((item) => item.id === jobId);
    if (!job || (input.agentTenantId && job.tenantId !== input.agentTenantId)) {
      throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
    }
    if (job.agentId && job.agentId !== agentId) {
      const error = new Error('该任务不属于当前 VM Agent');
      error.statusCode = 403;
      error.code = 'AGENT_JOB_FORBIDDEN';
      throw error;
    }
    const request = (store.invoiceRequests || []).find((item) => (
      item.id === job.invoiceRequestId && item.tenantId === job.tenantId
    ));
    assertRealIssuanceAllowed(request);
    const nextStatus = cleanText(input.status || job.status, 80);
    if (nextStatus === 'filling') assertCanFill(job, input);
    assertAgentTransition(job, nextStatus);
    if (['precheck_waiting_confirm', 'precheck_completed'].includes(nextStatus) && input.fieldComparisonPassed === false) {
      job.status = 'manual_required';
      job.lastErrorCode = 'FIELD_COMPARISON_FAILED';
      job.lastErrorMessage = cleanText(input.message || '提交前字段比对失败', 500);
    } else {
      if (input.taxAuthPassed === true) job.taxAuthPassed = true;
      let resolvedStatus = nextStatus;
      if (['precheck_waiting_confirm', 'precheck_completed'].includes(nextStatus)) {
        if (request) {
          freezeInvoiceRequestSnapshot(store, request);
          const gate = assertRequestCanIssueInStore(store, request);
          assertIssuerComplianceAgentFresh(job, gate.agentVerdict);
          job.complianceAgentVerdict = gate.agentVerdict;
        }
        assertCanPrecheck(input);
        job.fieldComparisonPassed = true;
        job.fieldComparisonAt = nowIso();
        job.precheckScreenshotPath = cleanText(input.screenshotPath, 500);
        job.precheckEvidenceFileId = cleanText(input.evidenceFileId, 120);
        job.fieldComparison = {
          passed: true,
          comparedAt: job.fieldComparisonAt,
          screenshotPath: job.precheckScreenshotPath,
          evidenceFileId: job.precheckEvidenceFileId,
          differences: Array.isArray(input.differences) ? input.differences.slice(0, 50) : []
        };
        if (request && job.standingAuthorizationId && nextStatus === 'precheck_waiting_confirm') {
          assertCanConfirmSubmit(job);
          const policyEvaluation = evaluateStandingAutomationPolicyInStore(store, request);
          if (!policyEvaluation.allowed) {
            resolvedStatus = 'manual_required';
            job.lastErrorCode = 'AUTOMATION_STANDING_AUTHORIZATION_DENIED';
            job.lastErrorMessage = '提交前复核发现长期授权、能力或凭证版本已失效，已转租户人工处理';
            job.policyReasonCodes = policyEvaluation.reasonCodes;
            const executionPermit = (store.executionPermits || []).find((item) => item.id === job.executionPermitId);
            if (executionPermit && executionPermit.status === 'reserved') {
              markExecutionPermitResultInStore(store, request, executionPermit.id, 'cancelled', {
                reason: job.lastErrorMessage
              });
            }
            appendRequestEvent(
              store,
              request,
              'automation_downgraded_to_manual',
              'standing-authorization',
              `${job.lastErrorMessage}：${policyEvaluation.reasonCodes.join(',')}`
            );
          } else {
            const permit = authorizeExecutionPermitInStore(store, request, job.executionPermitId);
            if (request.status !== 'issuing') {
              transitionInvoiceRequestInStore(store, {
                tenantId: request.tenantId,
                requestId: request.id,
                toStatus: 'issuing',
                actor: job.finalSubmitConfirmedBy || agentId,
                reason: '长期自动授权通过提交前复核',
                action: 'automation_final_submit_authorized'
              });
            }
            job.finalSubmitConfirmedBy = `standing-authorization:${policyEvaluation.authorizationId}`;
            job.finalSubmitConfirmedAt = nowIso();
            job.submitPermitId = permit.permitToken;
            job.submitPermitExpiresAt = permit.permitTokenExpiresAt;
            job.submitPermitSnapshotHash = permit.snapshotHash;
            job.submitPermitUsedAt = '';
            resolvedStatus = 'submitting';
            appendRequestEvent(
              store,
              request,
              'automation_final_submit_authorized',
              job.finalSubmitConfirmedBy,
              '后端已同步复核长期授权、订阅额度、能力白名单、凭证版本和样票快照，并生成原子执行许可'
            );
          }
        }
      }
      if (input.pageUrl) job.portalPageUrl = cleanText(input.pageUrl, 500);
      if (input.adapterVersion) job.adapterVersion = cleanText(input.adapterVersion, 120);
      job.status = resolvedStatus;
    }
    job.updatedAt = nowIso();
    appendStep(job, job.status === 'submitting'
      ? { ...input, status: job.status, step: 'standing_authorization_submit_permit', message: '长期自动授权已同步复核并生成最终提交许可' }
      : { ...input, status: job.status });
    if (input.screenshotPath || input.evidenceFileId || input.evidenceType) {
      job.evidence = job.evidence || [];
      const evidenceFileId = cleanText(input.evidenceFileId, 120);
      const existing = evidenceFileId && job.evidence.find((item) => item.evidenceFileId === evidenceFileId);
      if (existing) Object.assign(existing, { step: cleanText(input.step, 120), message: cleanText(input.message, 800) });
      else job.evidence.push({
          id: createId('evidence'),
          type: cleanText(input.evidenceType || input.step || 'event', 80),
          step: cleanText(input.step || '', 120),
          screenshotPath: cleanText(input.screenshotPath, 500),
          evidenceFileId,
          message: cleanText(input.message || '', 800),
          createdAt: nowIso()
        });
      job.evidence = job.evidence.slice(-200);
    }
    if (['manual_required', 'precheck_completed'].includes(job.status)) {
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
      releaseTerminalRuntime(store, job);
      job.leaseExpiresAt = '';
    }
    return job;
  }, {
    directScope: {
      tenantId: input.agentTenantId,
      readCollections: [
        'automationJobs', 'invoiceRequests', 'executionPermits',
        'vmAgents', 'vmPool', 'taxTerminals', 'invoiceLifecycleActions'
      ],
      writeCollections: [
        'automationJobs', 'invoiceRequests', 'executionPermits',
        'vmAgents', 'vmPool', 'taxTerminals', 'invoiceRequestEvents', 'auditEvents'
      ]
    }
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
  assertRealIssuanceAllowed();
  const agentId = cleanText(input.agentId, 120);
  const store = await readBusinessState();
  const job = (store.automationJobs || []).find((item) => item.id === jobId);
  if (!job || (input.agentTenantId && job.tenantId !== input.agentTenantId)) {
    throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
  }
  if (job.agentId && job.agentId !== agentId) {
    const error = new Error('该任务不属于当前 VM Agent');
    error.statusCode = 403;
    error.code = 'AGENT_JOB_FORBIDDEN';
    throw error;
  }
  const request = (store.invoiceRequests || []).find((item) => (
    item.id === job.invoiceRequestId && item.tenantId === job.tenantId
  ));
  assertRealIssuanceAllowed(request);
  const submitAuthorization = job.status === 'submitting' && job.submitPermitId && !job.submitPermitUsedAt
    ? {
        submitPermitId: job.submitPermitId,
        expiresAt: job.submitPermitExpiresAt,
        snapshotHash: job.submitPermitSnapshotHash
      }
    : undefined;
  return { job: publicJob(job), ...(submitAuthorization ? { submitAuthorization } : {}) };
}

async function getAgentTaxLoginSecret(jobId, input = {}) {
  assertRealIssuanceAllowed();
  const agentId = cleanText(input.agentId, 120);
  return updateBusinessState((store) => {
    const job = (store.automationJobs || []).find((item) => item.id === jobId);
    if (!job || (input.agentTenantId && job.tenantId !== input.agentTenantId)) {
      throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
    }
    if (!agentId || job.agentId !== agentId) {
      throw Object.assign(new Error('该任务不属于当前 VM Agent'), {
        statusCode: 403,
        code: 'AGENT_JOB_FORBIDDEN'
      });
    }
    const agent = (store.vmAgents || []).find((item) => item.id === agentId
      && (!input.agentTenantId || item.tenantId === input.agentTenantId));
    if (!agent || agent.currentJobId !== job.id) {
      throw Object.assign(new Error('当前 Agent 未持有该任务租约'), {
        statusCode: 409,
        code: 'AGENT_JOB_LEASE_REQUIRED'
      });
    }
    const leaseExpiresAt = Date.parse(job.leaseExpiresAt || '');
    if (!leaseExpiresAt || leaseExpiresAt <= Date.now()) {
      throw Object.assign(new Error('任务租约已失效，禁止读取税局凭证'), {
        statusCode: 409,
        code: 'AGENT_JOB_LEASE_EXPIRED'
      });
    }
    if (!['vm_assigned', 'waiting_tax_auth'].includes(job.status)) {
      throw Object.assign(new Error('当前任务状态不允许读取税局凭证'), {
        statusCode: 409,
        code: 'AUTOMATION_TAX_LOGIN_SECRET_STATUS_INVALID'
      });
    }
    if (job.taxLoginSecretIssuedAt) {
      throw Object.assign(new Error('本次任务租约的税局凭证已经下发'), {
        statusCode: 409,
        code: 'AUTOMATION_TAX_LOGIN_SECRET_ALREADY_ISSUED'
      });
    }
    const request = (store.invoiceRequests || []).find((item) => (
      item.id === job.invoiceRequestId && item.tenantId === job.tenantId
    ));
    assertRealIssuanceAllowed(request);
    const profile = request && (store.sellerProfiles || {})[job.tenantId];
    const login = profile && profile.taxPortalLogin || {};
    if (!login.account || !login.portalUrl || !login.passwordCipher) {
      const error = new Error('企业身份证缺少税局账号、入口 URL 或登录密码');
      error.statusCode = 409;
      error.code = 'AUTOMATION_TAX_LOGIN_CONFIG_MISSING';
      throw error;
    }
    const issuedAt = nowIso();
    const expiresAt = new Date(Math.min(leaseExpiresAt, Date.now() + 60 * 1000)).toISOString();
    job.taxLoginSecretIssuedAt = issuedAt;
    job.taxLoginSecretIssuedTo = agentId;
    job.taxLoginSecretExpiresAt = expiresAt;
    job.updatedAt = issuedAt;
    appendStep(job, {
      status: job.status,
      step: 'tax_login_secret_issued',
      message: `税局登录凭证已一次性下发给 ${agentId}，有效至 ${expiresAt}`
    });
    appendRequestEvent(store, request, 'automation_tax_login_secret_issued', agentId, `任务 ${job.id} 在有效租约内读取税局登录凭证`);
    return {
      expiresAt,
      taxPortalLogin: {
        account: login.account,
        portalUrl: login.portalUrl,
        region: login.region || '',
        loginMode: login.loginMode || 'password_sms',
        password: decryptPassword(login.passwordCipher)
      }
    };
  });
}

async function uploadAgentJobFile(jobId, input = {}) {
  assertRealIssuanceAllowed();
  const agentId = cleanText(input.agentId, 120);
  const store = await readBusinessState({
    directScope: {
      tenantId: input.agentTenantId,
      readCollections: ['automationJobs', 'invoiceRequests']
    }
  });
  const job = (store.automationJobs || []).find((item) => item.id === jobId);
  if (!job || (input.agentTenantId && job.tenantId !== input.agentTenantId)) {
    throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
  }
  if (job.agentId !== agentId) {
    throw Object.assign(new Error('该任务不属于当前 VM Agent'), { statusCode: 403, code: 'AGENT_JOB_FORBIDDEN' });
  }
  const request = (store.invoiceRequests || []).find((item) => (
    item.id === job.invoiceRequestId && item.tenantId === job.tenantId
  ));
  assertRealIssuanceAllowed(request);
  const roles = {
    login_evidence: 'automation_login_evidence',
    precheck_evidence: 'automation_precheck_evidence',
    result_evidence: 'automation_result_evidence',
    red_confirmation_evidence: 'automation_red_confirmation_evidence',
    formal_invoice_pdf: 'formal_invoice_pdf',
    formal_invoice_ofd: 'formal_invoice_ofd',
    formal_invoice_xml: 'formal_invoice_xml'
  };
  const role = roles[cleanText(input.role, 80)];
  if (!role) throw Object.assign(new Error('自动化文件角色不支持'), { statusCode: 400, code: 'AUTOMATION_FILE_ROLE_INVALID' });
  const file = await uploadInvoiceFile({ tenantId: job.tenantId, accountId: agentId }, job.invoiceRequestId, {
    ...input,
    role
  });
  await updateBusinessState((draft) => {
    const current = (draft.automationJobs || []).find((item) => item.id === jobId);
    const storedFile = (draft.invoiceFiles || []).find((item) => item.id === file.id);
    if (storedFile && role.startsWith('formal_invoice_')) storedFile.automationPending = true;
    current.evidence = current.evidence || [];
    current.evidence.push({
      id: createId('evidence'),
      type: role,
      evidenceFileId: file.id,
      message: cleanText(input.message || input.fileName, 800),
      createdAt: nowIso()
    });
    current.evidence = current.evidence.slice(-200);
    current.updatedAt = nowIso();
    return true;
  }, agentDirectOptions(job.tenantId, job.invoiceRequestId));
  return { file };
}

function requireRedAutomation(store, jobId, input = {}) {
  const job = (store.automationJobs || []).find((item) => item.id === jobId);
  if (!job || (input.agentTenantId && job.tenantId !== input.agentTenantId)) {
    throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
  }
  if (job.agentId !== cleanText(input.agentId, 120)) {
    throw Object.assign(new Error('该任务不属于当前 VM Agent'), { statusCode: 403, code: 'AGENT_JOB_FORBIDDEN' });
  }
  const request = (store.invoiceRequests || []).find((item) => item.id === job.invoiceRequestId && item.sourceChannel === 'red_letter');
  const action = request && (store.invoiceLifecycleActions || []).find((item) => item.invoiceRequestId === request.id && item.actionType === 'red_letter');
  if (!request || !action) throw Object.assign(new Error('红字申请或生命周期记录不存在'), { statusCode: 409, code: 'RED_AUTOMATION_CONTEXT_MISSING' });
  assertRealIssuanceAllowed(request);
  return { job, request, action };
}

function requireRedEvidence(store, context, fileId) {
  const file = (store.invoiceFiles || []).find((item) => item.id === cleanText(fileId, 120)
    && item.tenantId === context.job.tenantId
    && item.invoiceRequestId === context.job.invoiceRequestId
    && item.role === 'automation_red_confirmation_evidence');
  if (!file) throw Object.assign(new Error('红字确认单证据不存在或归属不符'), { statusCode: 409, code: 'RED_CONFIRMATION_EVIDENCE_INVALID' });
  return file;
}

async function recordRedConfirmationResult(jobId, input = {}, repositoryOptions = {}) {
  assertRealIssuanceAllowed();
  const updated = await updateBusinessState((store) => {
    const context = requireRedAutomation(store, jobId, input);
    const evidence = requireRedEvidence(store, context, input.evidenceFileId);
    const number = cleanText(input.redConfirmationNo, 120);
    if (!number) throw Object.assign(new Error('税局未返回红字确认单编号'), { statusCode: 400, code: 'RED_CONFIRMATION_NUMBER_REQUIRED' });
    if (context.action.redConfirmationNo && context.action.redConfirmationNo !== number) {
      throw Object.assign(new Error('同一红字任务返回了不同确认单编号，禁止覆盖'), { statusCode: 409, code: 'RED_CONFIRMATION_IDEMPOTENCY_CONFLICT' });
    }
    const needsCounterparty = ['usage_confirmed', 'booked'].includes(context.request.special && context.request.special.buyerConfirmationStatus);
    Object.assign(context.action, {
      redConfirmationNo: number,
      confirmationSheetEvidenceReference: evidence.id,
      confirmationSheetCreatedAt: context.action.confirmationSheetCreatedAt || nowIso(),
      confirmationStatus: needsCounterparty ? 'waiting_counterparty' : 'not_required',
      status: needsCounterparty ? 'waiting_counterparty' : 'confirmed',
      updatedAt: nowIso()
    });
    context.request.redLetterStatus = context.action.status;
    context.request.updatedAt = nowIso();
    context.job.redConfirmationNo = number;
    context.job.redConfirmationEvidenceFileId = evidence.id;
    context.job.status = context.action.status;
    context.job.resumeAction = '';
    context.job.nextCheckAt = needsCounterparty ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : '';
    context.job.updatedAt = nowIso();
    appendStep(context.job, { status: context.job.status, step: 'red_confirmation_created', message: `税局确认单已创建：${number}` });
    if (needsCounterparty) {
      releaseAutomationRuntime(store, context.job, input.agentId);
      context.job.leaseExpiresAt = '';
    }
    return { job: { ...context.job }, lifecycleAction: { ...context.action }, canContinue: !needsCounterparty };
  }, agentDirectOptions(input.agentTenantId, '', repositoryOptions.client));
  publish('automation-job', { action: 'red_confirmation_created', job: updated.job });
  return { ...updated, job: publicJob(updated.job) };
}

async function recordRedConfirmationCheck(jobId, input = {}) {
  assertRealIssuanceAllowed();
  const updated = await updateBusinessState((store) => {
    const context = requireRedAutomation(store, jobId, input);
    const evidence = requireRedEvidence(store, context, input.evidenceFileId);
    if (!context.action.redConfirmationNo) throw Object.assign(new Error('红字确认单尚未创建'), { statusCode: 409, code: 'RED_CONFIRMATION_MISSING' });
    const confirmed = input.confirmed === true;
    context.action.confirmationStatus = confirmed ? 'confirmed' : 'waiting_counterparty';
    context.action.confirmationEvidenceReference = evidence.id;
    context.action.status = confirmed ? 'confirmed' : 'waiting_counterparty';
    context.action.updatedAt = nowIso();
    context.request.redLetterStatus = context.action.status;
    context.request.updatedAt = nowIso();
    context.job.status = context.action.status;
    context.job.resumeAction = '';
    context.job.nextCheckAt = confirmed ? '' : new Date(Date.now() + 15 * 60 * 1000).toISOString();
    context.job.updatedAt = nowIso();
    appendStep(context.job, { status: context.job.status, step: 'red_counterparty_checked', message: confirmed ? '税局显示对方已确认' : '税局仍等待对方确认' });
    if (!confirmed) {
      releaseAutomationRuntime(store, context.job, input.agentId);
      context.job.leaseExpiresAt = '';
    }
    return { job: { ...context.job }, lifecycleAction: { ...context.action }, canContinue: confirmed };
  }, agentDirectOptions(input.agentTenantId));
  publish('automation-job', { action: 'red_counterparty_checked', job: updated.job });
  return { ...updated, job: publicJob(updated.job) };
}


module.exports = {
  claimAgentJob,
  getAgentJob,
  getAgentTaxLoginSecret,
  recordAgentEvent,
  recordRedConfirmationCheck,
  recordRedConfirmationResult,
  registerAgent,
  requireAgent,
  revokeAgentCredential,
  rotateAgentCredential,
  uploadAgentJobFile
};
