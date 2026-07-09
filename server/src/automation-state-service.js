const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const {
  transitionInvoiceRequestInStore
} = require('./invoice-request-transition-service');
const { createExceptionTaskInStore } = require('./exception-task-service');
const { sendAutomationApproval } = require('./wecom-service');
const { publish } = require('./issuance-events');
const { decideTenantAutomationPolicyByToken } = require('./automation-policy-approval-service');
const { validateAutomationFlowByRegion } = require('./automation-flow-service');
const { freezeInvoiceRequestSnapshot } = require('./invoice-request-contract-service');
const {
  assertStandingAutomationAuthorizedInStore,
  evaluateStandingAutomationPolicyInStore
} = require('./automation-policy-service');
const {
  assertExecutionPermitTokenInStore,
  authorizeExecutionPermitInStore,
  markExecutionPermitResultInStore,
  reserveExecutionPermitInStore
} = require('./execution-permit-service');
const {
  assertCanCompleteSuccess,
  assertCanConfirmSubmit,
  assertValidIssueResult
} = require('./automation-rules');
const {
  assertIssuerComplianceAgentFresh,
  assertRequestCanIssueInStore
} = require('./compliance-service');
const {
  assertAutomationRuntimeAvailable,
  assertRealSubmitEnabled,
  pauseAutomationRuntimeVm,
  releaseAutomationRuntime
} = require('./automation-runtime-service');
const { assertRealIssuanceAllowed } = require('./product-mode');
const {
  appendRequestEvent,
  appendStep,
  assertOwnerBypassAllowed,
  cleanText,
  createId,
  createToken,
  ensureCanStart,
  ensureQueueOrder,
  nowIso,
  publicJob
} = require('./automation-job-shared');

function transitionJobStatus(job, status, step = {}) {
  job.status = status;
  job.updatedAt = nowIso();
  appendStep(job, {
    status,
    step: step.step || status,
    message: step.message || '',
    screenshotPath: step.screenshotPath
  });
}

const ERROR_TYPES = new Set(['temporary', 'data_invalid', 'auth_or_vm', 'provider_rule', 'unknown']);

function classifyAutomationError(input = {}) {
  const value = cleanText(input.errorType || input.errorClassification || '', 40);
  return ERROR_TYPES.has(value) ? value : 'unknown';
}

function retryPolicyType(errorType) {
  return errorType;
}

function classifyAgentResultArrival(job = {}, request = {}, input = {}) {
  const currentAttempt = Math.max(1, Number(job.attemptCount || Number(job.retryCount || 0) + 1));
  const callbackAttempt = Math.max(1, Number(input.attempt || input.attemptCount || 1));
  const success = input.success !== false;
  const currentInvoiceNumber = cleanText(request.formalInvoiceNumber, 120);
  const callbackInvoiceNumber = cleanText(input.formalInvoiceNumber, 120);
  if (!success && (
    callbackAttempt !== currentAttempt
    || ['issued', 'result_unknown'].includes(job.status)
    || request.status === 'issued'
  )) {
    return { disposition: 'late_failure', currentAttempt, callbackAttempt };
  }
  if (success && request.status === 'issued') {
    if (currentInvoiceNumber && currentInvoiceNumber === callbackInvoiceNumber) {
      return { disposition: 'duplicate_success', currentAttempt, callbackAttempt };
    }
    return { disposition: 'conflict', currentAttempt, callbackAttempt };
  }
  if (success && callbackAttempt !== currentAttempt) {
    return { disposition: 'conflict', currentAttempt, callbackAttempt };
  }
  return { disposition: 'current', currentAttempt, callbackAttempt };
}

function automationDirectOptions(tenantId, options = {}) {
  return {
    directScope: {
      client: options.client,
      tenantId,
      requestId: options.requestId,
      globalCollections: ['automationCapabilities', 'tenantSettings'],
      readCollections: [
        'automationJobs', 'automationApprovals', 'invoiceRequests',
        'executionPermits', 'invoiceLifecycleActions', 'vmAgents', 'vmPool',
        'taxTerminals', 'exceptionTasks', 'invoiceFiles',
        'automationPolicyEvents', 'automationCapabilities', 'tenantSettings'
      ],
      writeCollections: [
        'automationJobs', 'automationApprovals', 'invoiceRequests',
        'executionPermits', 'invoiceLifecycleActions', 'vmAgents', 'vmPool',
        'taxTerminals', 'exceptionTasks', 'invoiceFiles',
        'automationPolicyEvents', 'invoiceRequestEvents', 'auditEvents'
      ]
    }
  };
}

async function createAutomationJob(identity, requestId, input = {}) {
  assertRealIssuanceAllowed();
  let approval;
  const initialStore = await readBusinessState({
    directScope: {
      tenantId: identity.tenantId,
      requestId,
      readCollections: ['invoiceRequests']
    }
  });
  const initialRequest = (initialStore.invoiceRequests || []).find((item) => item.id === requestId);
  const automationTenantId = initialRequest?.tenantId || identity.tenantId;
  const executionRegion = cleanText(input.region || config.automationDefaultRegion, 80) || 'jiangsu-suzhou';
  const flowRegion = initialRequest && initialRequest.sourceChannel === 'red_letter'
    ? `${executionRegion.replace(/-red-letter$/, '')}-red-letter`
    : executionRegion;
  const flowResult = await validateAutomationFlowByRegion(flowRegion);
  const snapshot = await updateBusinessState((store) => {
    store.automationJobs = store.automationJobs || [];
    store.automationApprovals = store.automationApprovals || [];
    const request = store.invoiceRequests.find((item) => item.id === requestId);
    if (request) freezeInvoiceRequestSnapshot(store, request);
    const startGate = ensureCanStart(store, request, identity);
    const ownerBypass = assertOwnerBypassAllowed(request);
    const policyEvaluation = evaluateStandingAutomationPolicyInStore(store, request);
    const standingAuthorization = policyEvaluation.allowed;
    if (['production', 'staging'].includes(config.nodeEnv) && !standingAuthorization && !ownerBypass) {
      throw Object.assign(new Error('当前申请不满足长期自动授权或首批低风险白名单，请转租户人工处理'), {
        statusCode: 409,
        code: 'AUTOMATION_STANDING_AUTHORIZATION_DENIED',
        reasonCodes: policyEvaluation.reasonCodes,
        executionDecision: policyEvaluation
      });
    }
    const operator = cleanText(input.operator || identity.displayName || identity.accountId, 120) || '开票员';
    const executionPermit = reserveExecutionPermitInStore(store, request, {
      channel: 'vm',
      attemptRef: `automation:${request.id}:${request.sampleRevision || 1}`,
      dailyLimitCents: standingAuthorization ? policyEvaluation.dailyAutoLimitCents : 0,
      authorizationId: policyEvaluation.authorizationId,
      authorizationVersion: policyEvaluation.authorizationVersion,
      credentialVersion: policyEvaluation.credentialVersion,
      capabilityKey: policyEvaluation.capabilityKey
    });
    const job = {
      id: createId('automation_job'),
      tenantId: request.tenantId,
      invoiceRequestId: request.id,
      requestNo: request.requestNo,
      status: standingAuthorization ? 'approved' : 'waiting_owner_approval',
       region: executionRegion,
       flowRegion,
      rpaMode: config.rpaMode,
      flowFile: flowResult.file,
      flowVersion: flowResult.flow && flowResult.flow.version || '',
      flowValidation: flowResult.validation,
      complianceAgentVerdict: startGate.complianceGate.agentVerdict,
      complianceAgentSnapshotHash: startGate.complianceGate.agentVerdict.snapshotHash,
      fieldSnapshot: [],
      evidence: [],
      agentId: '',
      vmId: '',
      terminalId: '',
      preferredTerminalId: cleanText(input.preferredTerminalId || input.terminalId, 120),
      dispatchState: 'queued',
      dispatchReason: '',
      queueShardKey: '',
      ownerApprovalId: '',
      ownerApprovedBy: '',
      ownerApprovedAt: '',
      standingAuthorizationId: standingAuthorization ? policyEvaluation.authorizationId : '',
      standingAuthorizationVersion: standingAuthorization ? policyEvaluation.authorizationVersion : '',
      executionPermitId: executionPermit.id,
      taxAuthPassed: false,
      finalSubmitConfirmedBy: '',
      finalSubmitConfirmedAt: '',
      submitPermitId: '',
      submitPermitExpiresAt: '',
      submitPermitSnapshotHash: '',
      submitPermitUsedAt: '',
      lastErrorCode: '',
      lastErrorMessage: '',
      result: null,
      attemptCount: 1,
      retryCount: 0,
      maxRetries: 3,
      nextRetryAt: '',
      controlCommands: [],
      controlInstruction: '',
      assignedOperator: operator,
      priority: 0,
      errorType: '',
      errorClassificationReason: '',
      lastFailureAt: '',
      claimedBy: '',
      claimedAt: '',
      releasedAt: '',
      bulkActionId: '',
      steps: [],
      createdBy: operator,
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    approval = standingAuthorization ? null : {
      id: createId('approval'),
      tenantId: request.tenantId,
      invoiceRequestId: request.id,
      automationJobId: job.id,
      token: createToken(),
      channel: 'pending',
      status: 'pending',
      approvalUrl: '',
      messageId: '',
      expiresAt: new Date(Date.now() + config.automationApprovalTtlMs).toISOString(),
      approvedBy: '',
      approvedAt: '',
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    job.ownerApprovalId = approval && approval.id || '';
    if (standingAuthorization) {
      ensureQueueOrder(store, job);
      job.ownerApprovedBy = `standing-authorization:${policyEvaluation.authorizationId}`;
      job.ownerApprovedAt = nowIso();
      appendStep(job, {
        status: job.status,
        step: 'standing_authorization_applied',
        message: `已应用租户长期自动授权 ${policyEvaluation.authorizationVersion}`
      });
    } else if (ownerBypass) {
      approval.channel = 'test_bypass';
      approval.status = 'approved';
      approval.approvedBy = 'automation-test-bypass';
      approval.approvedAt = nowIso();
      approval.note = 'PDF 样本本地预检测试旁路授权';
      approval.updatedAt = nowIso();
      job.status = 'approved';
      ensureQueueOrder(store, job);
      job.ownerApprovedBy = approval.approvedBy;
      job.ownerApprovedAt = approval.approvedAt;
      appendStep(job, {
        status: job.status,
        step: 'owner_approval_bypassed',
        message: 'PDF 反向样本本地预检：已记录测试旁路授权'
      });
    } else {
      appendStep(job, { status: job.status, step: 'owner_approval_requested', message: '已创建老板自动开票授权' });
    }
    store.automationJobs.unshift(job);
    if (approval) store.automationApprovals.unshift(approval);
    appendRequestEvent(
      store,
      request,
      'automation_job_created',
      operator,
      standingAuthorization
        ? '已创建自动化开票任务并应用租户长期授权；单张票不再重复审批'
        : (ownerBypass ? '已创建自动化开票任务，PDF 样本本地预检已走测试旁路授权' : '已创建自动化开票任务，等待老板授权')
    );
    return {
      request: { ...request },
      job: { ...job },
      approval: approval ? { ...approval } : null,
      ownerBypass,
      standingAuthorization
    };
  }, automationDirectOptions(automationTenantId, { requestId }));

  if (snapshot.standingAuthorization) {
    publish('automation-job', { action: 'approved', job: snapshot.job });
    return { job: publicJob(snapshot.job), approval: null, authorizationMode: 'tenant_standing' };
  }

  if (snapshot.ownerBypass) {
    publish('automation-job', { action: 'approved', job: snapshot.job });
    return { job: publicJob(snapshot.job), approval: snapshot.approval };
  }

  let delivery;
  try {
    delivery = await sendAutomationApproval(snapshot.approval, snapshot.request);
  } catch (error) {
    await updateBusinessState((store) => {
      const job = store.automationJobs.find((item) => item.id === snapshot.job.id);
      const approval = store.automationApprovals.find((item) => item.id === snapshot.approval.id);
      if (job) {
        job.lastErrorCode = error.code || 'WECOM_MESSAGE_FAILED';
        job.lastErrorMessage = error.message;
        transitionJobStatus(job, 'manual_required', { step: 'approval_send_failed', message: error.message });
      }
      if (approval) {
        approval.status = 'failed';
        approval.updatedAt = nowIso();
      }
      createExceptionTaskInStore(store, {
        tenantId: snapshot.request.tenantId,
        invoiceRequestId: snapshot.request.id,
        type: 'SYSTEM_ERROR',
        code: error.code || 'WECOM_MESSAGE_FAILED',
        message: error.message,
        userMessage: '自动开票授权消息发送失败，请等待财务人员处理。',
        operatorSuggestion: '检查企业微信配置或改用本地授权链接后重试。'
      });
      return true;
    }, automationDirectOptions(snapshot.request.tenantId, { requestId: snapshot.request.id }));
    throw error;
  }

  const updated = await updateBusinessState((store) => {
    const job = store.automationJobs.find((item) => item.id === snapshot.job.id);
    const approval = store.automationApprovals.find((item) => item.id === snapshot.approval.id);
    if (approval) Object.assign(approval, {
      channel: delivery.channel,
      status: delivery.status === 'sent' ? 'pending' : delivery.status,
      approvalUrl: delivery.approvalUrl,
      messageId: delivery.messageId,
      note: delivery.note,
      updatedAt: nowIso()
    });
    if (job) appendStep(job, {
      status: job.status,
      step: 'owner_approval_sent',
      message: delivery.note || '授权消息已发送'
    });
    return { job, approval };
  }, automationDirectOptions(snapshot.request.tenantId, { requestId: snapshot.request.id }));
  return { job: publicJob(updated.job), approval: updated.approval };
}

async function listAutomationJobs(identity, requestId) {
  const store = await readBusinessState({
    directScope: {
      tenantId: identity.tenantId,
      requestId,
      readCollections: ['invoiceRequests', 'automationJobs']
    }
  });
  const request = store.invoiceRequests.find((item) => item.id === requestId);
  if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  }
  return {
    jobs: (store.automationJobs || [])
      .filter((job) => job.invoiceRequestId === requestId)
      .map(publicJob)
  };
}

async function approveAutomationByToken(token, input = {}) {
  assertRealIssuanceAllowed();
  const approvalLookup = await readBusinessState();
  const approvalSnapshot = (approvalLookup.automationApprovals || []).find((item) => item.token === token);
  const approvalJobSnapshot = approvalSnapshot && (approvalLookup.automationJobs || [])
    .find((item) => item.id === approvalSnapshot.automationJobId);
  const result = await updateBusinessState((store) => {
    const approval = (store.automationApprovals || []).find((item) => item.token === token);
    if (!approval) throw Object.assign(new Error('授权链接不存在'), { statusCode: 404 });
    const job = (store.automationJobs || []).find((item) => item.id === approval.automationJobId);
    if (!job) throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
    if (approval.status === 'approved') return { approval, job };
    if (Date.parse(approval.expiresAt) <= Date.now()) {
      approval.status = 'expired';
      approval.updatedAt = nowIso();
      job.lastErrorCode = 'AUTOMATION_APPROVAL_EXPIRED';
      job.lastErrorMessage = '老板授权已过期';
      transitionJobStatus(job, 'manual_required', { step: 'owner_approval_expired', message: '老板授权已过期' });
      return { approval, job, expired: true };
    }
    approval.status = 'approved';
    approval.approvedBy = cleanText(input.approvedBy || config.wecomOwnerUserId || 'owner', 120);
    approval.approvedAt = nowIso();
    approval.updatedAt = nowIso();
    job.status = 'approved';
    ensureQueueOrder(store, job);
    job.ownerApprovedBy = approval.approvedBy;
    job.ownerApprovedAt = approval.approvedAt;
    job.updatedAt = nowIso();
    appendStep(job, { status: job.status, step: 'owner_approved', message: `老板已授权：${approval.approvedBy}` });
    return { approval, job };
  }, automationDirectOptions(
    approvalSnapshot?.tenantId || approvalJobSnapshot?.tenantId,
    { requestId: approvalSnapshot?.invoiceRequestId || approvalJobSnapshot?.invoiceRequestId }
  ));
  if (result.expired) {
    publish('automation-job', { action: 'manual_required', job: result.job });
    const error = new Error('授权已过期，请联系开票员重新发起');
    error.statusCode = 409;
    error.code = 'AUTOMATION_APPROVAL_EXPIRED';
    throw error;
  }
  publish('automation-job', { action: 'approved', job: result.job });
  return result;
}

async function decideAutomationByToken(token, input = {}) {
  assertRealIssuanceAllowed();
  const decision = cleanText(input.decision, 20);
  if (!['approve', 'reject'].includes(decision)) {
    throw Object.assign(new Error('decision 必须是 approve 或 reject'), { statusCode: 400, code: 'AUTOMATION_APPROVAL_DECISION_INVALID' });
  }
  const store = await readBusinessState();
  const tenantPolicyApproval = (store.automationApprovals || []).find((item) => item.token === token
    && item.scope === 'tenant_automation_policy');
  if (tenantPolicyApproval) {
    return decideTenantAutomationPolicyByToken(
      token,
      decision,
      cleanText(input.approvedBy || config.wecomOwnerUserId || 'owner', 120)
    );
  }
  if (decision === 'approve') return approveAutomationByToken(token, {
    approvedBy: config.wecomOwnerUserId || 'owner'
  });
  const approvalSnapshot = (store.automationApprovals || []).find((item) => item.token === token);
  const approvalJobSnapshot = approvalSnapshot && (store.automationJobs || [])
    .find((item) => item.id === approvalSnapshot.automationJobId);
  const result = await updateBusinessState((store) => {
    const approval = (store.automationApprovals || []).find((item) => item.token === token);
    if (!approval) throw Object.assign(new Error('授权链接不存在'), { statusCode: 404 });
    const job = (store.automationJobs || []).find((item) => item.id === approval.automationJobId);
    if (!job) throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
    if (approval.status === 'rejected') return { approval, job };
    if (!['pending', 'created', 'local', 'sent'].includes(approval.status)) {
      throw Object.assign(new Error('当前授权不能拒绝'), { statusCode: 409, code: 'AUTOMATION_APPROVAL_STATUS_INVALID' });
    }
    approval.status = 'rejected';
    approval.rejectedBy = config.wecomOwnerUserId || 'owner';
    approval.rejectedAt = nowIso();
    approval.updatedAt = approval.rejectedAt;
    transitionJobStatus(job, 'owner_rejected', { step: 'owner_rejected', message: '老板已拒绝本次自动开票授权' });
    return { approval, job };
  }, automationDirectOptions(
    approvalSnapshot?.tenantId || approvalJobSnapshot?.tenantId,
    { requestId: approvalSnapshot?.invoiceRequestId || approvalJobSnapshot?.invoiceRequestId }
  ));
  publish('automation-job', { action: 'owner_rejected', job: result.job });
  return result;
}

async function markAutomationManualRequired(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const scopeTenantId = identity.tenantId || input.tenantId;
  const job = await updateBusinessState((store) => {
    const item = (store.automationJobs || []).find((entry) => entry.id === jobId);
    if (!item || (!identity.allTenants && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
    }
    item.lastErrorCode = cleanText(input.code || 'MANUAL_REQUIRED', 120);
    item.lastErrorMessage = cleanText(input.message || '开票员已转人工处理', 500);
    const request = (store.invoiceRequests || []).find((entry) => entry.id === item.invoiceRequestId);
    const wasSubmitting = item.status === 'submitting';
    transitionJobStatus(item, wasSubmitting ? 'result_unknown' : 'manual_required', {
      step: wasSubmitting ? 'manual_interrupt_result_unknown' : 'manual_required',
      message: wasSubmitting ? '税局提交阶段被中断，结果未知，禁止重新提交。' : item.lastErrorMessage
    });
    if (wasSubmitting && request && item.executionPermitId) {
      markExecutionPermitResultInStore(store, request, item.executionPermitId, 'result_unknown', {
        reason: item.lastErrorMessage
      });
    }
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
    releaseAutomationRuntime(store, item);
    return item;
  }, automationDirectOptions(scopeTenantId));
  publish('automation-job', { action: 'manual_required', job });
  return { job: publicJob(job) };
}

async function controlAutomationJob(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const action = cleanText(input.action || 'instruction', 40);
  if (!['instruction', 'interrupt'].includes(action)) {
    throw Object.assign(new Error('action 必须是 instruction 或 interrupt'), {
      statusCode: 400,
      code: 'AUTOMATION_CONTROL_ACTION_INVALID'
    });
  }
  const scopeTenantId = identity.tenantId || input.tenantId;
  const job = await updateBusinessState((store) => {
    const item = (store.automationJobs || []).find((entry) => entry.id === jobId);
    if (!item || (!identity.allTenants && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
    }
    const operator = cleanText(input.operator || identity.displayName || identity.accountId, 120);
    const message = cleanText(input.message || input.instruction, 1000);
    if (!message) {
      throw Object.assign(new Error('中控指令不能为空'), { statusCode: 400, code: 'AUTOMATION_CONTROL_MESSAGE_REQUIRED' });
    }
    item.controlCommands = item.controlCommands || [];
    item.controlCommands.push({
      id: createId('automation_control'),
      action,
      operator,
      message,
      createdAt: nowIso()
    });
    item.controlCommands = item.controlCommands.slice(-50);
    item.controlInstruction = action === 'instruction' ? message : '';
    item.controlUpdatedAt = nowIso();
    item.controlUpdatedBy = operator;
    if (action === 'interrupt') {
      item.lastErrorCode = cleanText(input.code || 'MANUAL_INTERRUPTED', 120);
      item.lastErrorMessage = message;
      const request = (store.invoiceRequests || []).find((entry) => entry.id === item.invoiceRequestId);
      const wasSubmitting = item.status === 'submitting';
      transitionJobStatus(item, wasSubmitting ? 'result_unknown' : 'manual_required', {
        step: wasSubmitting ? 'manual_interrupt_result_unknown' : 'manual_interrupt',
        message: wasSubmitting ? '税局提交阶段被中断，结果未知，禁止重新提交。' : message
      });
      if (wasSubmitting && request && item.executionPermitId) {
        markExecutionPermitResultInStore(store, request, item.executionPermitId, 'result_unknown', { reason: message });
      }
      releaseAutomationRuntime(store, item);
    } else {
      item.updatedAt = nowIso();
      appendStep(item, {
        status: item.status,
        step: 'manual_instruction',
        message
      });
    }
    return item;
  }, automationDirectOptions(scopeTenantId));
  publish('automation-job', { action: `control_${action}`, job });
  return { job: publicJob(job) };
}

async function classifyAutomationJobError(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const operator = cleanText(input.operator || identity.displayName || identity.accountId, 120);
  const reason = cleanText(input.reason || input.message, 500);
  if (!reason) throw Object.assign(new Error('reason is required'), { statusCode: 400, code: 'MANUAL_REASON_REQUIRED' });
  const scopeTenantId = identity.tenantId || input.tenantId;
  const job = await updateBusinessState((store) => {
    const item = (store.automationJobs || []).find((entry) => entry.id === jobId);
    if (!item || (!identity.allTenants && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('Automation job not found'), { statusCode: 404 });
    }
    item.errorType = classifyAutomationError(input);
    item.errorClassificationReason = reason;
    item.errorClassifiedBy = operator;
    item.errorClassifiedAt = nowIso();
    if (item.errorType === 'auth_or_vm') pauseAutomationRuntimeVm(store, item, reason, operator);
    item.updatedAt = nowIso();
    appendStep(item, {
      status: item.status,
      step: 'error_classified',
      message: `${item.errorType}: ${reason}`
    });
    return item;
  }, automationDirectOptions(scopeTenantId));
  publish('automation-job', { action: 'error_classified', job });
  return { job: publicJob(job) };
}

async function retryAutomationJob(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const scopeTenantId = identity.tenantId || input.tenantId;
  const job = await updateBusinessState((store) => {
    const item = (store.automationJobs || []).find((entry) => entry.id === jobId);
    if (!item || (!identity.allTenants && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
    }
    if (!['auto_retry_waiting', 'manual_required', 'failed'].includes(item.status)) {
      throw Object.assign(new Error('当前自动化任务不需要重试'), {
        statusCode: 409,
        code: 'AUTOMATION_RETRY_STATUS_INVALID'
      });
    }
    const request = (store.invoiceRequests || []).find((entry) => entry.id === item.invoiceRequestId);
    if (!request) throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    const policyEvaluation = evaluateStandingAutomationPolicyInStore(store, request);
    if (item.standingAuthorizationId || ['production', 'staging'].includes(config.nodeEnv)) {
      assertStandingAutomationAuthorizedInStore(store, request);
    }
    const currentPermit = (store.executionPermits || []).find((entry) => entry.id === item.executionPermitId);
    if (!currentPermit || !['reserved', 'submitting'].includes(currentPermit.status)) {
      const permit = reserveExecutionPermitInStore(store, request, {
        channel: 'vm',
        attemptRef: `automation:${item.id}:retry:${Number(item.retryCount || 0) + 1}`,
        dailyLimitCents: policyEvaluation.allowed ? policyEvaluation.dailyAutoLimitCents : 0,
        authorizationId: policyEvaluation.authorizationId,
        authorizationVersion: policyEvaluation.authorizationVersion,
        credentialVersion: policyEvaluation.credentialVersion,
        capabilityKey: policyEvaluation.capabilityKey
      });
      item.executionPermitId = permit.id;
    }
    item.status = 'approved';
    item.attemptCount = Math.max(
      Number(item.attemptCount || 1) + 1,
      Number(item.retryCount || 0) + 1
    );
    item.nextRetryAt = '';
    item.agentId = '';
    item.vmId = '';
    item.leaseExpiresAt = '';
    item.controlInstruction = cleanText(input.instruction || item.controlInstruction, 1000);
    ensureQueueOrder(store, item);
    item.updatedAt = nowIso();
    appendStep(item, {
      status: item.status,
      step: 'manual_retry',
      message: cleanText(input.message || 'Manual retry requested.', 1000)
    });
    return item;
  }, automationDirectOptions(scopeTenantId));
  publish('automation-job', { action: 'manual_retry', job });
  return { job: publicJob(job) };
}


async function confirmAutomationSubmit(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const scopeTenantId = identity.tenantId || input.tenantId;
  const current = await readBusinessState({
    directScope: {
      tenantId: scopeTenantId,
      readCollections: ['automationJobs']
    }
  });
  const snapshot = (current.automationJobs || []).find((item) => item.id === jobId);
  if (!snapshot || (!identity.allTenants && snapshot.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
  }
  await assertAutomationRuntimeAvailable(snapshot && snapshot.tenantId || identity.tenantId || '');
  await assertRealSubmitEnabled(snapshot && snapshot.tenantId || identity.tenantId || '');
  const job = await updateBusinessState((store) => {
    const item = (store.automationJobs || []).find((entry) => entry.id === jobId);
    if (!item || (!identity.allTenants && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
    }
    if (item.status !== 'precheck_waiting_confirm') {
      const error = new Error('只有提交前等待确认的任务才能放行');
      error.statusCode = 409;
      error.code = 'AUTOMATION_NOT_WAITING_CONFIRM';
      throw error;
    }
    assertCanConfirmSubmit(item);
    const invoiceRequest = (store.invoiceRequests || []).find((request) => request.id === item.invoiceRequestId);
    if (invoiceRequest) {
      freezeInvoiceRequestSnapshot(store, invoiceRequest);
      const gate = assertRequestCanIssueInStore(store, invoiceRequest);
      assertIssuerComplianceAgentFresh(item, gate.agentVerdict);
      item.complianceAgentVerdict = gate.agentVerdict;
      const policyEvaluation = evaluateStandingAutomationPolicyInStore(store, invoiceRequest);
      if (item.standingAuthorizationId || ['production', 'staging'].includes(config.nodeEnv)) {
        assertStandingAutomationAuthorizedInStore(store, invoiceRequest);
      }
      const permit = authorizeExecutionPermitInStore(store, invoiceRequest, item.executionPermitId);
      if (invoiceRequest.status !== 'issuing') {
        transitionInvoiceRequestInStore(store, {
          tenantId: invoiceRequest.tenantId,
          requestId: invoiceRequest.id,
          toStatus: 'issuing',
          actor: identity,
          reason: '自动化提交已确认',
          action: 'automation_submit_confirmed'
        });
      }
      item.finalSubmitConfirmedBy = policyEvaluation.allowed
        ? `standing-authorization:${policyEvaluation.authorizationId}`
        : cleanText(input.operator || identity.displayName || identity.accountId, 120);
      item.finalSubmitConfirmedAt = nowIso();
      item.submitPermitId = permit.permitToken;
      item.submitPermitExpiresAt = permit.permitTokenExpiresAt;
      item.submitPermitSnapshotHash = permit.snapshotHash;
      item.submitPermitUsedAt = '';
      appendRequestEvent(
        store,
        invoiceRequest,
        'automation_final_submit_authorized',
        item.finalSubmitConfirmedBy,
        policyEvaluation.allowed ? '后端已同步复核租户长期授权、能力和申请快照并生成原子执行许可' : '开票员已核对中央证据并最终放行'
      );
    }
    transitionJobStatus(item, 'submitting', {
      step: 'final_submit_confirmed',
      message: item.standingAuthorizationId
        ? `长期自动授权已在提交前同步复核：${item.standingAuthorizationVersion}`
        : `开票员已二次确认：${item.finalSubmitConfirmedBy}`
    });
    return item;
  }, automationDirectOptions(snapshot.tenantId, { requestId: snapshot.invoiceRequestId }));
  publish('automation-job', { action: 'confirmed', job });
  return { job: publicJob(job) };
}

async function completeAgentJob(jobId, input = {}, repositoryOptions = {}) {
  assertRealIssuanceAllowed();
  const agentId = cleanText(input.agentId, 120);
  let requestId = '';
  const snapshot = await updateBusinessState((store) => {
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
    let executionPermit = null;
    if (input.success !== false) {
      assertCanCompleteSuccess(job);
      assertValidIssueResult(input);
    }
    requestId = job.invoiceRequestId;
    const request = (store.invoiceRequests || []).find((item) => item.id === requestId);
    const arrival = classifyAgentResultArrival(job, request, input);
    const callbackNumber = cleanText(input.formalInvoiceNumber, 120);
    if (arrival.disposition === 'late_failure') {
      job.updatedAt = nowIso();
      appendStep(job, {
        status: job.status,
        step: 'late_failure_ignored',
        message: `Ignored late failure from attempt ${arrival.callbackAttempt}; current attempt is ${arrival.currentAttempt}.`
      });
      if (request) {
        appendRequestEvent(
          store,
          request,
          'automation_late_failure_ignored',
          agentId || 'VM Agent',
          cleanText(input.errorMessage || input.issueFailureReason || 'Late failure ignored.', 800)
        );
      }
      return {
        job: { ...job },
        request: request ? { ...request } : null,
        lateFailure: true
      };
    }
    if (arrival.disposition === 'duplicate_success') {
      job.updatedAt = nowIso();
      appendStep(job, {
        status: job.status,
        step: 'late_success_duplicate',
        message: `Duplicate formal invoice result archived: ${callbackNumber}.`
      });
      if (request) {
        appendRequestEvent(
          store,
          request,
          'automation_late_success_duplicate',
          agentId || 'VM Agent',
          callbackNumber
        );
      }
      return {
        job: { ...job },
        request: request ? { ...request } : null,
        duplicateResult: true
      };
    }
    if (arrival.disposition === 'conflict') {
      const exceptionTask = createExceptionTaskInStore(store, {
        tenantId: job.tenantId,
        invoiceRequestId: job.invoiceRequestId,
        type: 'SYSTEM_ERROR',
        code: 'AUTOMATION_LATE_RESULT_CONFLICT',
        message: `Attempt ${arrival.callbackAttempt} returned invoice ${callbackNumber || '(empty)'} while current attempt is ${arrival.currentAttempt}.`,
        operatorSuggestion: '核对税局正式票号和各次尝试证据；禁止自动覆盖现有结果。',
        retryable: false,
        needManualAction: true
      });
      job.updatedAt = nowIso();
      appendStep(job, {
        status: job.status,
        step: 'late_success_conflict',
        message: exceptionTask.message
      });
      if (request) {
        request.manualActionRequired = '检测到迟到或冲突的正式开票结果，请人工核对，系统未覆盖现有票号。';
        request.updatedAt = nowIso();
        appendRequestEvent(
          store,
          request,
          'automation_late_success_conflict',
          agentId || 'VM Agent',
          exceptionTask.message
        );
      }
      return {
        job: { ...job },
        request: request ? { ...request } : null,
        exceptionTask,
        lateConflict: true
      };
    }
    if (input.success !== false && job.executionPermitId && request) {
      executionPermit = assertExecutionPermitTokenInStore(
        store,
        request,
        job.executionPermitId,
        input.submitPermitId
      );
    } else if (input.success !== false && (
      job.submitPermitId !== cleanText(input.submitPermitId, 200)
      || job.submitPermitUsedAt
      || Date.parse(job.submitPermitExpiresAt || '') <= Date.now()
      || job.submitPermitSnapshotHash !== job.complianceAgentSnapshotHash
    )) {
      throw Object.assign(new Error('最终提交许可无效、已使用、已过期或快照已变化'), { statusCode: 409, code: 'SUBMIT_PERMIT_INVALID' });
    }
    if (input.success !== false && request) {
      const gate = assertRequestCanIssueInStore(store, request);
      assertIssuerComplianceAgentFresh(job, gate.agentVerdict);
      job.complianceAgentVerdict = gate.agentVerdict;
    }
    const originalInvoiceNumber = cleanText(request && request.special && request.special.originalInvoiceNumber, 120);
    const formalInvoiceNumber = cleanText(input.formalInvoiceNumber, 120);
    const formalInvoiceFileIds = Array.from(new Set((input.formalInvoiceFileIds || []).map((value) => cleanText(value, 120)).filter(Boolean)));
    const resultEvidenceFileId = cleanText(input.resultEvidenceFileId, 120);
    if (input.success !== false) {
      const files = store.invoiceFiles || [];
      const formalFiles = formalInvoiceFileIds.map((fileId) => files.find((file) => file.id === fileId
        && file.tenantId === job.tenantId
        && file.invoiceRequestId === job.invoiceRequestId
        && String(file.role || '').startsWith('formal_invoice_')));
      const resultEvidence = files.find((file) => file.id === resultEvidenceFileId
        && file.tenantId === job.tenantId
        && file.invoiceRequestId === job.invoiceRequestId
        && file.role === 'automation_result_evidence');
      if (formalFiles.some((file) => !file || ['infected', 'failed'].includes(file.scanStatus)) || !resultEvidence) {
        throw Object.assign(new Error('正式文件或结果证据不存在、归属不符或扫描未通过'), { statusCode: 409, code: 'AUTOMATION_RESULT_FILE_INVALID' });
      }
      job.submitPermitUsedAt = nowIso();
    }
    if (input.success !== false && originalInvoiceNumber && formalInvoiceNumber === originalInvoiceNumber) {
      const error = new Error('PDF 原发票号码只能用于来源审计，不能作为新开票结果回写');
      error.statusCode = 409;
      error.code = 'ORIGINAL_INVOICE_NUMBER_REUSE_FORBIDDEN';
      throw error;
    }
    const failed = input.success === false;
    const submitSideEffectPossible = failed && job.status === 'submitting' && input.notSubmittedEvidence !== true;
    const nextStatus = failed ? 'failed' : 'issued';
    job.result = {
      formalInvoiceNumber,
      formalInvoiceFileIds,
      formalInvoiceFileId: formalInvoiceFileIds[0] || '',
      formalInvoiceUrl: formalInvoiceFileIds[0] ? `/v1/invoice-files/${encodeURIComponent(formalInvoiceFileIds[0])}/download` : '',
      resultEvidenceFileId,
      errorMessage: cleanText(input.errorMessage || input.issueFailureReason, 800)
    };
    job.maxRetries = Number(job.maxRetries || 3);
    job.retryCount = Number(job.retryCount || 0);
    job.lastErrorCode = failed ? cleanText(input.errorCode || 'AUTOMATION_FAILED', 120) : '';
    job.lastErrorMessage = failed ? job.result.errorMessage : '';
    if (failed) {
      job.errorType = classifyAutomationError(input);
      job.errorClassificationReason = cleanText(input.errorClassificationReason || input.errorMessage || input.issueFailureReason, 500);
      job.lastFailureAt = nowIso();
    }
    if (failed && (job.errorType === 'unknown' || submitSideEffectPossible)) {
      job.errorType = 'unknown';
      job.nextRetryAt = '';
      transitionJobStatus(job, 'result_unknown', {
        step: 'automation_result_unknown',
        message: job.lastErrorMessage || '税局提交结果未知，禁止自动重试，等待人工对账。',
        screenshotPath: input.screenshotPath
      });
      const redLifecycle = request && request.sourceChannel === 'red_letter'
        ? (store.invoiceLifecycleActions || []).find((item) => item.invoiceRequestId === request.id && item.actionType === 'red_letter')
        : null;
      if (redLifecycle) {
        redLifecycle.status = 'result_unknown';
        redLifecycle.updatedAt = nowIso();
      }
      if (request) {
        if (request.status !== 'issuing') {
          transitionInvoiceRequestInStore(store, {
            tenantId: request.tenantId,
            requestId: request.id,
            toStatus: 'issuing',
            actor: agentId || 'VM Agent',
            reason: job.lastErrorMessage || '税局提交结果未知',
            action: 'automation_result_unknown'
          });
        }
        request.statusLabel = '结果核对中';
        request.manualActionRequired = '税局提交结果未知，禁止重新提交；请查询税局结果或由授权人员带证据核对。';
        request.updatedAt = nowIso();
        if (job.executionPermitId) {
          markExecutionPermitResultInStore(store, request, job.executionPermitId, 'result_unknown', {
            resultReference: input.resultEvidenceFileId || input.screenshotPath,
            reason: job.lastErrorMessage
          });
        }
      }
      releaseAutomationRuntime(store, job, agentId);
      return { job: { ...job }, resultUnknown: true };
    }
    if (failed && job.status !== 'submitting'
      && retryPolicyType(job.errorType) === 'temporary'
      && job.retryCount < job.maxRetries) {
      job.retryCount += 1;
      job.nextRetryAt = new Date(Date.now() + Number(input.retryDelayMs || 60 * 1000)).toISOString();
      transitionJobStatus(job, 'auto_retry_waiting', {
        step: 'automation_auto_retry_waiting',
        message: job.lastErrorMessage || `Auto retry ${job.retryCount}/${job.maxRetries}`,
        screenshotPath: input.screenshotPath
      });
      releaseAutomationRuntime(store, job, agentId);
      return { job: { ...job }, retryWaiting: true };
    }
    if (failed) {
      if (job.errorType === 'auth_or_vm') pauseAutomationRuntimeVm(store, job, job.lastErrorMessage || 'VM/auth failure', agentId || 'VM Agent');
      transitionJobStatus(job, 'manual_required', {
        step: 'automation_manual_required',
        message: job.lastErrorMessage || 'Automation failed; manual intervention required.',
        screenshotPath: input.screenshotPath
      });
      if (request && job.executionPermitId) {
        markExecutionPermitResultInStore(store, request, job.executionPermitId, 'failed', {
          reason: job.lastErrorMessage || job.lastErrorCode
        });
      }
      releaseAutomationRuntime(store, job, agentId);
      return { job: { ...job }, manualRequired: true };
    }
    if (request) {
      transitionInvoiceRequestInStore(store, {
        tenantId: request.tenantId,
        requestId: request.id,
        toStatus: 'issued',
        actor: agentId || 'VM Agent',
        reason: formalInvoiceNumber,
        action: 'automation_issued'
      });
      request.formalInvoiceNumber = formalInvoiceNumber;
      request.formalInvoiceUrl = job.result.formalInvoiceUrl;
      request.formalInvoiceFileIds = formalInvoiceFileIds;
      request.issueFailureReason = '';
      request.manualActionRequired = '';
      request.updatedAt = nowIso();
      request.auditTrail = Array.isArray(request.auditTrail) ? request.auditTrail : [];
      request.auditTrail.push({
        id: createId('audit'),
        action: 'automation_issued',
        operator: agentId || 'VM Agent',
        detail: formalInvoiceNumber,
        createdAt: request.updatedAt
      });
      if (job.executionPermitId) {
        markExecutionPermitResultInStore(store, request, job.executionPermitId, 'issued', {
          formalInvoiceNumber,
          resultReference: resultEvidenceFileId
        });
      }
      if (request.sourceChannel === 'red_letter') {
        const action = (store.invoiceLifecycleActions || []).find((item) => item.invoiceRequestId === request.id && item.actionType === 'red_letter');
        if (action) Object.assign(action, {
          status: 'issued',
          redInvoiceNumber: formalInvoiceNumber,
          updatedAt: request.updatedAt
        });
        const original = (store.invoiceRequests || []).find((item) => item.id === request.special?.originalInvoiceRequestId
          && item.tenantId === request.tenantId);
        if (original) {
          original.redLetterStatus = 'issued';
          original.redLetterRequestId = request.id;
          original.redLetterRequestNo = request.requestNo;
          original.redLetterInvoiceNumber = formalInvoiceNumber;
          original.updatedAt = request.updatedAt;
        }
      }
      appendRequestEvent(store, request, 'automation_issued', agentId || 'VM Agent', `税局结果与正式文件已在同一事务回写：${formalInvoiceNumber}`);
    }
    transitionJobStatus(job, nextStatus, {
      step: input.success === false ? 'automation_failed' : 'automation_issued',
      message: input.success === false ? job.lastErrorMessage : '自动化开票已回写成功',
      screenshotPath: input.screenshotPath
    });
    releaseAutomationRuntime(store, job, agentId);
    return { job: { ...job }, request: request ? { ...request } : null };
  }, {
    directScope: {
      client: repositoryOptions.client,
      tenantId: input.agentTenantId,
      readCollections: [
        'automationJobs', 'invoiceRequests', 'invoiceFiles', 'executionPermits',
        'invoiceLifecycleActions', 'vmAgents', 'vmPool', 'exceptionTasks'
      ],
      writeCollections: [
        'automationJobs', 'invoiceRequests', 'executionPermits',
        'invoiceLifecycleActions', 'vmAgents', 'vmPool', 'exceptionTasks',
        'invoiceRequestEvents', 'auditEvents'
      ]
    }
  });
  if (snapshot.retryWaiting) {
    publish('automation-job', { action: 'auto_retry_waiting', job: snapshot.job });
    return { job: publicJob(snapshot.job) };
  }
  if (snapshot.resultUnknown) {
    publish('automation-job', { action: 'result_unknown', job: snapshot.job });
    return { job: publicJob(snapshot.job) };
  }
  if (snapshot.manualRequired) {
    publish('automation-job', { action: 'manual_required', job: snapshot.job });
    return { job: publicJob(snapshot.job) };
  }
  if (snapshot.lateFailure) {
    publish('automation-job', { action: 'late_failure_ignored', job: snapshot.job });
    return { job: publicJob(snapshot.job), lateFailureIgnored: true };
  }
  if (snapshot.duplicateResult) {
    publish('automation-job', { action: 'late_success_duplicate', job: snapshot.job });
    return { job: publicJob(snapshot.job), duplicateResult: true };
  }
  if (snapshot.lateConflict) {
    publish('automation-job', { action: 'late_success_conflict', job: snapshot.job });
    return {
      job: publicJob(snapshot.job),
      lateResultConflict: true,
      exceptionTaskId: snapshot.exceptionTask.id,
      code: 'AUTOMATION_LATE_RESULT_CONFLICT',
      message: '迟到结果与当前尝试或正式票号冲突，已进入人工异常队列，未覆盖现有结果。',
      commandStatusCode: 409
    };
  }
  await updateBusinessState((store) => {
    const ids = snapshot.job.result && snapshot.job.result.formalInvoiceFileIds || [];
    (store.invoiceFiles || []).forEach((file) => {
      if (ids.includes(file.id)) file.automationPending = false;
    });
    return true;
  }, {
    directScope: {
      client: repositoryOptions.client,
      tenantId: input.agentTenantId,
      readCollections: ['invoiceFiles'],
      writeCollections: ['invoiceFiles']
    }
  });
  if (snapshot.request) publish('invoice-request', { action: 'updated', request: snapshot.request });
  publish('automation-job', { action: 'completed', job: snapshot.job });
  return { job: publicJob(snapshot.job), request: snapshot.request || undefined };
}

async function resolveUnknownAutomationResult(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const outcome = cleanText(input.outcome, 40);
  const evidenceReference = cleanText(input.evidenceReference, 500);
  if (!['issued', 'not_issued', 'manual_required'].includes(outcome)) {
    throw Object.assign(new Error('outcome 必须是 issued、not_issued 或 manual_required'), { statusCode: 400, code: 'UNKNOWN_RESULT_OUTCOME_INVALID' });
  }
  if (!evidenceReference) {
    throw Object.assign(new Error('evidenceReference is required'), { statusCode: 400, code: 'UNKNOWN_RESULT_EVIDENCE_REQUIRED' });
  }
  const scopeTenantId = identity.tenantId || input.tenantId;
  let requestId = '';
  const job = await updateBusinessState((store) => {
    const item = (store.automationJobs || []).find((entry) => entry.id === jobId);
    if (!item || (!identity.allTenants && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
    }
    if (item.status !== 'result_unknown') {
      throw Object.assign(new Error('只有结果未知任务可以人工对账'), { statusCode: 409, code: 'AUTOMATION_RESULT_NOT_UNKNOWN' });
    }
    requestId = item.invoiceRequestId;
    if (outcome === 'issued') {
      const number = cleanText(input.formalInvoiceNumber, 120);
      const fileId = cleanText(input.formalInvoiceFileId, 120);
      const file = (store.invoiceFiles || []).find((entry) => entry.id === fileId
        && entry.invoiceRequestId === item.invoiceRequestId
        && entry.tenantId === item.tenantId);
      if (!number || !file) {
        throw Object.assign(new Error('确认已开票必须填写正式票号并关联本申请正式文件'), { statusCode: 400, code: 'UNKNOWN_RESULT_ISSUE_PROOF_REQUIRED' });
      }
      item.result = { formalInvoiceNumber: number, formalInvoiceFileId: file.id, formalInvoiceUrl: cleanText(input.formalInvoiceUrl || file.url, 500) };
      transitionJobStatus(item, 'issued', { step: 'unknown_result_confirmed_issued', message: `人工对账确认已开票：${evidenceReference}` });
      const request = (store.invoiceRequests || []).find((entry) => entry.id === item.invoiceRequestId);
      if (request) {
        assertRequestCanIssueInStore(store, request);
        transitionInvoiceRequestInStore(store, {
          tenantId: request.tenantId,
          requestId: request.id,
          toStatus: 'issued',
          actor: identity,
          reason: evidenceReference,
          action: 'unknown_result_confirmed_issued'
        });
        request.formalInvoiceNumber = number;
        request.formalInvoiceUrl = item.result.formalInvoiceUrl;
        request.formalInvoiceFileIds = Array.from(new Set([...(request.formalInvoiceFileIds || []), file.id]));
        request.manualActionRequired = '';
        request.updatedAt = nowIso();
        if (item.executionPermitId) {
          markExecutionPermitResultInStore(store, request, item.executionPermitId, 'issued', {
            formalInvoiceNumber: number,
            evidenceReference
          });
        }
        appendRequestEvent(store, request, 'unknown_result_confirmed_issued', input.operator || identity.accountId, evidenceReference);
      }
    } else if (outcome === 'not_issued') {
      item.agentId = '';
      item.vmId = '';
      item.leaseExpiresAt = '';
      item.nextRetryAt = '';
      const request = (store.invoiceRequests || []).find((entry) => entry.id === item.invoiceRequestId);
      if (request && item.executionPermitId) {
        markExecutionPermitResultInStore(store, request, item.executionPermitId, 'not_issued', { evidenceReference });
      }
      transitionJobStatus(item, 'manual_required', {
        step: 'unknown_result_confirmed_not_issued',
        message: `人工对账确认未开票：${evidenceReference}；如需重试必须由授权人员显式发起新尝试。`
      });
    } else {
      transitionJobStatus(item, 'manual_required', { step: 'unknown_result_manual_required', message: `人工对账仍需处理：${evidenceReference}` });
    }
    const request = (store.invoiceRequests || []).find((entry) => entry.id === item.invoiceRequestId);
    const redLifecycle = request && request.sourceChannel === 'red_letter'
      ? (store.invoiceLifecycleActions || []).find((entry) => entry.invoiceRequestId === request.id && entry.actionType === 'red_letter')
      : null;
    if (redLifecycle) {
      redLifecycle.status = outcome === 'not_issued' ? 'confirmed' : outcome;
      redLifecycle.updatedAt = nowIso();
    }
    item.unknownResultResolution = {
      outcome,
      evidenceReference,
      reason: cleanText(input.reason, 1000),
      resolvedBy: cleanText(input.operator || identity.displayName || identity.accountId, 120),
      resolvedAt: nowIso()
    };
    return { ...item };
  }, automationDirectOptions(scopeTenantId));
  if (outcome === 'issued') {
    const state = await readBusinessState({
      directScope: {
        tenantId: scopeTenantId,
        requestId,
        readCollections: ['invoiceRequests']
      }
    });
    const request = (state.invoiceRequests || []).find((item) => item.id === requestId);
    if (request) publish('invoice-request', { action: 'updated', request });
  }
  publish('automation-job', { action: `unknown_result_${outcome}`, job });
  return { job: publicJob(job) };
}


module.exports = {
  classifyAgentResultArrival,
  approveAutomationByToken,
  decideAutomationByToken,
  classifyAutomationJobError,
  completeAgentJob,
  confirmAutomationSubmit,
  controlAutomationJob,
  createAutomationJob,
  listAutomationJobs,
  markAutomationManualRequired,
  resolveUnknownAutomationResult,
  retryAutomationJob
};
