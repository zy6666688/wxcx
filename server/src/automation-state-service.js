const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { createExceptionTaskInStore } = require('./exception-task-service');
const { applyAutomationResult } = require('./automation-request-port');
const { sendAutomationApproval } = require('./wecom-service');
const { publish } = require('./issuance-events');
const { validateAutomationFlowByRegion } = require('./automation-flow-service');
const {
  assertCanCompleteSuccess,
  assertCanConfirmSubmit
} = require('./automation-rules');
const { assertRequestCanIssueInStore } = require('./compliance-service');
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

async function createAutomationJob(identity, requestId, input = {}) {
  let approval;
  const flowResult = await validateAutomationFlowByRegion(input.region || config.automationDefaultRegion);
  const snapshot = await updateBusinessState((store) => {
    store.automationJobs = store.automationJobs || [];
    store.automationApprovals = store.automationApprovals || [];
    const request = store.invoiceRequests.find((item) => item.id === requestId);
    ensureCanStart(store, request, identity);
    const ownerBypass = assertOwnerBypassAllowed(request);
    const operator = cleanText(input.operator || identity.displayName || identity.accountId, 120) || '开票员';
    const job = {
      id: createId('automation_job'),
      tenantId: request.tenantId,
      invoiceRequestId: request.id,
      requestNo: request.requestNo,
      status: 'waiting_owner_approval',
      region: cleanText(input.region || config.automationDefaultRegion, 80) || 'jiangsu-suzhou',
      rpaMode: config.rpaMode,
      flowFile: flowResult.file,
      flowVersion: flowResult.flow && flowResult.flow.version || '',
      flowValidation: flowResult.validation,
      fieldSnapshot: [],
      evidence: [],
      agentId: '',
      vmId: '',
      ownerApprovalId: '',
      ownerApprovedBy: '',
      ownerApprovedAt: '',
      taxAuthPassed: false,
      finalSubmitConfirmedBy: '',
      finalSubmitConfirmedAt: '',
      lastErrorCode: '',
      lastErrorMessage: '',
      result: null,
      steps: [],
      createdBy: operator,
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    approval = {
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
    job.ownerApprovalId = approval.id;
    if (ownerBypass) {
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
    store.automationApprovals.unshift(approval);
    appendRequestEvent(
      store,
      request,
      'automation_job_created',
      operator,
      ownerBypass ? '已创建自动化开票任务，PDF 样本本地预检已走测试旁路授权' : '已创建自动化开票任务，等待老板授权'
    );
    return { request: { ...request }, job: { ...job }, approval: { ...approval }, ownerBypass };
  });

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
    });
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
  });
  return { job: publicJob(updated.job), approval: updated.approval };
}

async function listAutomationJobs(identity, requestId) {
  const store = await readBusinessState();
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
  });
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

async function markAutomationManualRequired(identity, jobId, input = {}) {
  const job = await updateBusinessState((store) => {
    const item = (store.automationJobs || []).find((entry) => entry.id === jobId);
    if (!item || (!identity.allTenants && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
    }
    item.lastErrorCode = cleanText(input.code || 'MANUAL_REQUIRED', 120);
    item.lastErrorMessage = cleanText(input.message || '开票员已转人工处理', 500);
    transitionJobStatus(item, 'manual_required', {
      step: 'manual_required',
      message: item.lastErrorMessage
    });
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
    return item;
  });
  publish('automation-job', { action: 'manual_required', job });
  return { job: publicJob(job) };
}


async function confirmAutomationSubmit(identity, jobId, input = {}) {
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
    if (invoiceRequest) assertRequestCanIssueInStore(store, invoiceRequest);
    item.finalSubmitConfirmedBy = cleanText(input.operator || identity.displayName || identity.accountId, 120);
    item.finalSubmitConfirmedAt = nowIso();
    transitionJobStatus(item, 'submitting', {
      step: 'final_submit_confirmed',
      message: `开票员已二次确认：${item.finalSubmitConfirmedBy}`
    });
    return item;
  });
  publish('automation-job', { action: 'confirmed', job });
  return { job: publicJob(job) };
}

async function completeAgentJob(jobId, input = {}) {
  const agentId = cleanText(input.agentId, 120);
  let requestId = '';
  const snapshot = await updateBusinessState((store) => {
    const job = (store.automationJobs || []).find((item) => item.id === jobId);
    if (!job) throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
    if (job.agentId && job.agentId !== agentId) {
      const error = new Error('该任务不属于当前 VM Agent');
      error.statusCode = 403;
      error.code = 'AGENT_JOB_FORBIDDEN';
      throw error;
    }
    if (input.success !== false) assertCanCompleteSuccess(job);
    requestId = job.invoiceRequestId;
    const request = (store.invoiceRequests || []).find((item) => item.id === requestId);
    if (input.success !== false && request) assertRequestCanIssueInStore(store, request);
    const originalInvoiceNumber = cleanText(request && request.special && request.special.originalInvoiceNumber, 120);
    const formalInvoiceNumber = cleanText(input.formalInvoiceNumber, 120);
    if (input.success !== false && originalInvoiceNumber && formalInvoiceNumber === originalInvoiceNumber) {
      const error = new Error('PDF 原发票号码只能用于来源审计，不能作为新开票结果回写');
      error.statusCode = 409;
      error.code = 'ORIGINAL_INVOICE_NUMBER_REUSE_FORBIDDEN';
      throw error;
    }
    const nextStatus = input.success === false ? 'failed' : 'issued';
    job.result = {
      formalInvoiceNumber,
      formalInvoiceUrl: cleanText(input.formalInvoiceUrl, 500),
      errorMessage: cleanText(input.errorMessage || input.issueFailureReason, 800)
    };
    job.lastErrorCode = input.success === false ? cleanText(input.errorCode || 'AUTOMATION_FAILED', 120) : '';
    job.lastErrorMessage = input.success === false ? job.result.errorMessage : '';
    transitionJobStatus(job, nextStatus, {
      step: input.success === false ? 'automation_failed' : 'automation_issued',
      message: input.success === false ? job.lastErrorMessage : '自动化开票已回写成功',
      screenshotPath: input.screenshotPath
    });
    const agent = (store.vmAgents || []).find((item) => item.id === agentId);
    if (agent) {
      agent.status = 'idle';
      agent.currentJobId = '';
      agent.lastIdleAt = nowIso();
      agent.updatedAt = nowIso();
      agent.lastSeenAt = nowIso();
    }
    const vm = (store.vmPool || []).find((item) => item.id === job.vmId || item.name === job.vmId);
    if (vm) {
      vm.status = 'idle';
      vm.updatedAt = nowIso();
    }
    return { job: { ...job } };
  });
  await applyAutomationResult(requestId, {
    success: input.success !== false,
    status: input.success === false ? 'failed' : 'issued',
    formalInvoiceNumber: input.formalInvoiceNumber,
    formalInvoiceUrl: input.formalInvoiceUrl,
    issueFailureReason: input.issueFailureReason,
    errorMessage: input.errorMessage,
    manualActionRequired: input.manualActionRequired,
    operator: agentId || 'VM Agent'
  }, { allTenants: true, accountId: agentId || 'vm-agent', displayName: agentId || 'VM Agent' });
  publish('automation-job', { action: 'completed', job: snapshot.job });
  return { job: publicJob(snapshot.job) };
}


module.exports = {
  approveAutomationByToken,
  completeAgentJob,
  confirmAutomationSubmit,
  createAutomationJob,
  listAutomationJobs,
  markAutomationManualRequired
};
