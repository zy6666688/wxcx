const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const {
  transitionInvoiceRequestInStore
} = require('./invoice-request-transition-service');
const { publish } = require('./issuance-events');
const {
  applyProviderResult,
  ensureCanSubmit,
  ensureProviderReady,
  queryProviderStatus,
  submitToProvider
} = require('./invoice-issuer-adapter');
const { buildStatusMessage, createMessageInStore } = require('./client-message-service');
const { createExceptionTaskInStore, classifyError } = require('./exception-task-service');
const { assertRequestCanIssueInStore } = require('./compliance-service');
const {
  assertStandingAutomationAuthorizedInStore,
  evaluateStandingAutomationPolicyInStore
} = require('./automation-policy-service');
const { assertAutomationRuntimeAvailable } = require('./automation-runtime-service');
const { freezeInvoiceRequestSnapshot } = require('./invoice-request-contract-service');
const { assertRealIssuanceAllowed } = require('./product-mode');
const {
  activePermitForRequest,
  authorizeExecutionPermitInStore,
  markExecutionPermitResultInStore,
  reserveExecutionPermitInStore
} = require('./execution-permit-service');

const ACTIVE_JOB_STATUSES = ['submitted', 'processing'];

function issueJobDirectOptions(tenantId, requestId) {
  return {
    directScope: {
      tenantId,
      requestId,
      globalCollections: ['automationCapabilities', 'tenantSettings'],
      readCollections: [
        'invoiceJobs', 'invoiceRequests', 'invoiceFiles',
        'executionPermits', 'invoiceProviderLogs', 'exceptionTasks',
        'clientMessages', 'automationPolicyEvents',
        'automationCapabilities', 'tenantSettings'
      ],
      writeCollections: [
        'invoiceJobs', 'invoiceRequests', 'executionPermits',
        'invoiceProviderLogs', 'exceptionTasks', 'clientMessages',
        'invoiceRequestEvents', 'auditEvents'
      ]
    }
  };
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxLength = 500) {
  return String(value || '').trim().slice(0, maxLength);
}

function requireOperator(identity, input = {}) {
  return cleanText(input.operator || identity.displayName || identity.accountId, 120) || '系统';
}

function providerName() {
  if (config.issuerMode === 'mock') return 'Mock 开票服务商';
  if (config.issuerMode === 'provider') return config.issuerProviderName || '未命名服务商';
  return '人工开票';
}

function requestIdempotencyKey(request, suffix = '') {
  const duplicateKey = request.riskControl && request.riskControl.duplicateKey
    ? request.riskControl.duplicateKey
    : request.requestNo;
  return [
    'issue',
    request.tenantId,
    request.id,
    config.issuerMode,
    duplicateKey,
    suffix
  ].filter(Boolean).join(':');
}

function appendProviderLog(store, request, job, input = {}) {
  store.invoiceProviderLogs = store.invoiceProviderLogs || [];
  store.invoiceProviderLogs.unshift({
    id: createId('provider_log'),
    tenantId: request.tenantId,
    invoiceRequestId: request.id,
    invoiceJobId: job && job.id,
    direction: cleanText(input.direction, 20),
    provider: providerName(),
    status: cleanText(input.status, 40),
    payloadExcerpt: cleanText(input.payloadExcerpt, 1200),
    createdAt: nowIso()
  });
  store.invoiceProviderLogs = store.invoiceProviderLogs.slice(0, 5000);
}

function appendRequestEvent(store, request, type, operator, detail) {
  store.invoiceRequestEvents = store.invoiceRequestEvents || [];
  store.invoiceRequestEvents.unshift({
    id: createId('event'),
    tenantId: request.tenantId,
    invoiceRequestId: request.id,
    eventType: type,
    operator,
    detail: cleanText(detail, 800),
    createdAt: nowIso()
  });
  store.invoiceRequestEvents = store.invoiceRequestEvents.slice(0, 10000);
}

function publicJob(job) {
  return { ...job };
}

async function listIssueJobs(identity, requestId) {
  const store = await readBusinessState();
  const request = store.invoiceRequests.find((item) => item.id === requestId);
  if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  }
  return {
    jobs: (store.invoiceJobs || [])
      .filter((job) => job.invoiceRequestId === requestId)
      .map(publicJob)
  };
}

async function createIssueJob(identity, requestId, input = {}) {
  assertRealIssuanceAllowed();
  const operator = requireOperator(identity, input);
  ensureProviderReady();
  const strict = ['production', 'staging'].includes(config.nodeEnv);
  if (strict) {
    const current = await readBusinessState();
    const request = (current.invoiceRequests || []).find((item) => item.id === requestId);
    if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    }
    if (!config.realTaxSubmitEnabled) {
      throw Object.assign(new Error('真实税局提交总开关未开启'), { statusCode: 409, code: 'REAL_TAX_SUBMIT_DISABLED' });
    }
    const runtime = await assertAutomationRuntimeAvailable(request.tenantId);
    if (runtime.tenant.realSubmitEnabled !== true) {
      throw Object.assign(new Error('当前租户未获准真实税局提交'), { statusCode: 409, code: 'TENANT_REAL_SUBMIT_DISABLED' });
    }
  }

  const snapshot = await updateBusinessState((store) => {
    store.invoiceJobs = store.invoiceJobs || [];
    const request = store.invoiceRequests.find((item) => item.id === requestId);
    if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    }
    freezeInvoiceRequestSnapshot(store, request);
    ensureCanSubmit(request, store);
    const activeJob = store.invoiceJobs.find((job) => (
      job.invoiceRequestId === request.id && ACTIVE_JOB_STATUSES.includes(job.status)
    ));
    if (activeJob) {
      const error = new Error('这张申请已有开票任务正在处理中');
      error.statusCode = 409;
      error.code = 'ISSUE_JOB_ALREADY_ACTIVE';
      throw error;
    }
    const jobId = createId('issue_job');
    const policyEvaluation = strict
      ? assertStandingAutomationAuthorizedInStore(store, request)
      : evaluateStandingAutomationPolicyInStore(store, request);
    const permit = reserveExecutionPermitInStore(store, request, {
      channel: 'provider',
      attemptRef: `provider:${jobId}`,
      dailyLimitCents: policyEvaluation.allowed ? policyEvaluation.dailyAutoLimitCents : 0,
      authorizationId: policyEvaluation.authorizationId,
      authorizationVersion: policyEvaluation.authorizationVersion,
      credentialVersion: policyEvaluation.credentialVersion,
      capabilityKey: policyEvaluation.capabilityKey
    });
    authorizeExecutionPermitInStore(store, request, permit.id);
    const job = {
      id: jobId,
      tenantId: request.tenantId,
      invoiceRequestId: request.id,
      provider: providerName(),
      providerTaskId: '',
      status: 'submitted',
      attemptCount: 1,
      idempotencyKey: requestIdempotencyKey(request, input.retryOf ? createId('retry') : ''),
      executionPermitId: permit.id,
      lastErrorCode: '',
      lastErrorMessage: '',
      nextRetryAt: '',
      submittedAt: nowIso(),
      completedAt: '',
      createdBy: operator,
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    store.invoiceJobs.unshift(job);
    transitionInvoiceRequestInStore(store, {
      tenantId: request.tenantId,
      requestId: request.id,
      toStatus: 'issuing',
      actor: operator,
      reason: '正式开票任务已提交',
      action: 'issue_job_submitted'
    });
    appendProviderLog(store, request, job, {
      direction: 'request',
      status: 'submitted',
      payloadExcerpt: JSON.stringify({ requestNo: request.requestNo, operator }).slice(0, 1200)
    });
    appendRequestEvent(store, request, 'issue_job_submitted', operator, '已创建正式开票任务');
    return { request: { ...request }, job: { ...job } };
  }, issueJobDirectOptions(identity.tenantId || input.tenantId, requestId));

  try {
    const providerResult = await submitToProvider(snapshot.request);
    let statusMessage = null;
    const updated = await updateBusinessState((store) => {
      const request = store.invoiceRequests.find((item) => item.id === requestId);
      const job = store.invoiceJobs.find((item) => item.id === snapshot.job.id);
      if (!request || !job) throw Object.assign(new Error('开票任务不存在'), { statusCode: 404 });
      statusMessage = applyProviderResult(store, request, providerResult, operator, 'issue_job_submit');
      job.status = providerResult.providerStatus;
      job.providerTaskId = providerResult.externalTaskId || job.providerTaskId;
      job.lastErrorCode = providerResult.failureCode || '';
      job.lastErrorMessage = providerResult.failureMessage || '';
      job.completedAt = ['issued', 'failed'].includes(providerResult.providerStatus) ? nowIso() : '';
      job.nextRetryAt = providerResult.providerStatus === 'failed'
        ? new Date(Date.now() + 5 * 60 * 1000).toISOString()
        : '';
      job.updatedAt = nowIso();
      appendProviderLog(store, request, job, {
        direction: 'response',
        status: providerResult.providerStatus,
        payloadExcerpt: JSON.stringify(providerResult)
      });
      if (providerResult.providerStatus === 'failed') {
        markExecutionPermitResultInStore(store, request, job.executionPermitId, 'failed', {
          reason: providerResult.failureMessage || providerResult.failureCode
        });
        createExceptionTaskInStore(store, {
          tenantId: request.tenantId,
          invoiceRequestId: request.id,
          invoiceJobId: job.id,
          type: 'PROVIDER_REJECTED',
          code: providerResult.failureCode || 'PROVIDER_REJECTED',
          message: providerResult.failureMessage || '服务商拒绝开票'
        });
      } else if (providerResult.providerStatus === 'issued') {
        markExecutionPermitResultInStore(store, request, job.executionPermitId, 'issued', {
          formalInvoiceNumber: providerResult.formalInvoiceNumber,
          resultReference: providerResult.externalTaskId
        });
      }
      return { request, job };
    }, issueJobDirectOptions(snapshot.request.tenantId, requestId));
    publish('invoice-request', { action: 'updated', request: updated.request });
    if (statusMessage) publish('client-message', { action: 'created', message: statusMessage });
    return { request: updated.request, job: publicJob(updated.job), providerResult };
  } catch (error) {
    const failed = await updateBusinessState((store) => {
      const request = store.invoiceRequests.find((item) => item.id === requestId);
      const job = store.invoiceJobs.find((item) => item.id === snapshot.job.id);
      if (job && request) {
        const resultUnknown = error.code === 'ISSUER_PROVIDER_TIMEOUT' || Number(error.statusCode || 500) >= 500;
        job.status = resultUnknown ? 'result_unknown' : 'failed';
        job.lastErrorCode = error.code || 'SYSTEM_ERROR';
        job.lastErrorMessage = error.message;
        job.nextRetryAt = '';
        job.updatedAt = nowIso();
        if (resultUnknown) {
          if (request.status !== 'issuing') {
            transitionInvoiceRequestInStore(store, {
              tenantId: request.tenantId,
              requestId: request.id,
              toStatus: 'issuing',
              actor: operator,
              reason: error.message,
              action: 'provider_result_unknown'
            });
          }
          request.statusLabel = '结果核对中';
          request.manualActionRequired = '服务商提交结果未知，禁止自动重提；请先查询服务商或税局结果。';
          request.updatedAt = job.updatedAt;
          markExecutionPermitResultInStore(store, request, job.executionPermitId, 'result_unknown', {
            reason: error.message
          });
        } else {
          markExecutionPermitResultInStore(store, request, job.executionPermitId, 'failed', {
            reason: error.message
          });
        }
        appendProviderLog(store, request, job, {
          direction: 'response',
          status: job.status,
          payloadExcerpt: JSON.stringify({ code: job.lastErrorCode, message: job.lastErrorMessage })
        });
        createExceptionTaskInStore(store, {
          tenantId: request.tenantId,
          invoiceRequestId: request.id,
          invoiceJobId: job.id,
          type: classifyError(error),
          error
        });
      }
      return job;
    }, issueJobDirectOptions(snapshot.request.tenantId, requestId));
    error.issueJob = failed;
    throw error;
  }
}

async function syncIssueJob(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const operator = requireOperator(identity, input);
  ensureProviderReady();
  const store = await readBusinessState({
    directScope: issueJobDirectOptions(identity.tenantId || input.tenantId).directScope
  });
  const job = (store.invoiceJobs || []).find((item) => item.id === jobId);
  if (!job || (!identity.allTenants && job.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票任务不存在'), { statusCode: 404 });
  }
  const request = store.invoiceRequests.find((item) => item.id === job.invoiceRequestId);
  if (!request) throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  const providerResult = await queryProviderStatus(request);

  let statusMessage = null;
  const updated = await updateBusinessState((draft) => {
    const requestItem = draft.invoiceRequests.find((item) => item.id === request.id);
    const jobItem = draft.invoiceJobs.find((item) => item.id === job.id);
    statusMessage = applyProviderResult(draft, requestItem, providerResult, operator, 'issue_job_sync');
    jobItem.status = providerResult.providerStatus;
    jobItem.providerTaskId = providerResult.externalTaskId || jobItem.providerTaskId;
    jobItem.lastErrorCode = providerResult.failureCode || '';
    jobItem.lastErrorMessage = providerResult.failureMessage || '';
    jobItem.completedAt = ['issued', 'failed'].includes(providerResult.providerStatus) ? nowIso() : '';
    jobItem.updatedAt = nowIso();
    appendProviderLog(draft, requestItem, jobItem, {
      direction: 'response',
      status: providerResult.providerStatus,
      payloadExcerpt: JSON.stringify(providerResult)
    });
    return { request: requestItem, job: jobItem };
  }, issueJobDirectOptions(job.tenantId, request.id));
  publish('invoice-request', { action: 'updated', request: updated.request });
  if (statusMessage) publish('client-message', { action: 'created', message: statusMessage });
  return { request: updated.request, job: publicJob(updated.job), providerResult };
}

async function retryIssueJob(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const store = await readBusinessState({
    directScope: issueJobDirectOptions(identity.tenantId || input.tenantId).directScope
  });
  const job = (store.invoiceJobs || []).find((item) => item.id === jobId);
  if (!job || (!identity.allTenants && job.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票任务不存在'), { statusCode: 404 });
  }
  return createIssueJob(identity, job.invoiceRequestId, { ...input, retryOf: job.id });
}

async function manualCompleteIssueJob(identity, jobId, input = {}) {
  assertRealIssuanceAllowed();
  const operator = requireOperator(identity, input);
  const formalInvoiceNumber = cleanText(input.formalInvoiceNumber, 120);
  const formalInvoiceUrl = cleanText(input.formalInvoiceUrl, 500);
  const formalInvoiceFileId = cleanText(input.formalInvoiceFileId, 120);
  const reason = cleanText(input.reason || input.message || input.manualReason, 500);
  if (!reason) {
    throw Object.assign(new Error('reason is required'), { statusCode: 400, code: 'MANUAL_REASON_REQUIRED' });
  }
  if (!formalInvoiceNumber) {
    throw Object.assign(new Error('人工完成必须填写正式发票号码'), { statusCode: 400 });
  }
  if (!formalInvoiceUrl && !formalInvoiceFileId) {
    throw Object.assign(new Error('人工完成必须填写正式发票文件地址或上传正式发票文件'), { statusCode: 400 });
  }
  let statusMessage = null;
  const updated = await updateBusinessState((store) => {
    const job = (store.invoiceJobs || []).find((item) => item.id === jobId);
    if (!job || (!identity.allTenants && job.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('开票任务不存在'), { statusCode: 404 });
    }
    const request = store.invoiceRequests.find((item) => item.id === job.invoiceRequestId);
    if (!request) throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    assertRequestCanIssueInStore(store, request);
    if (formalInvoiceFileId) {
      const file = (store.invoiceFiles || []).find((item) => (
        item.id === formalInvoiceFileId && item.invoiceRequestId === request.id
      ));
      if (!file) throw Object.assign(new Error('正式发票文件不存在'), { statusCode: 404 });
    }
    let executionPermit = activePermitForRequest(store, request.id);
    if (!executionPermit) {
      executionPermit = reserveExecutionPermitInStore(store, request, {
        channel: 'manual',
        attemptRef: `manual-complete:${job.id}:${request.sampleRevision || 1}`,
        countsTowardAutoLimit: false
      });
    }
    if (executionPermit.status === 'reserved') authorizeExecutionPermitInStore(store, request, executionPermit.id);
    request.executionPermitId = executionPermit.id;
    const previousStatus = request.status;
    transitionInvoiceRequestInStore(store, {
      tenantId: request.tenantId,
      requestId: request.id,
      toStatus: 'issued',
      actor: operator,
      reason,
      action: 'manual_issue_completed'
    });
    request.formalInvoiceNumber = formalInvoiceNumber;
    request.formalInvoiceUrl = formalInvoiceUrl || `/v1/invoice-files/${encodeURIComponent(formalInvoiceFileId)}/download`;
    if (formalInvoiceFileId) {
      request.formalInvoiceFileIds = Array.from(new Set([
        ...(request.formalInvoiceFileIds || []),
        formalInvoiceFileId
      ]));
    }
    request.issueFailureReason = '';
    request.manualActionRequired = '';
    request.updatedAt = nowIso();
    markExecutionPermitResultInStore(store, request, executionPermit.id, 'issued', {
      formalInvoiceNumber,
      resultReference: formalInvoiceFileId || formalInvoiceUrl
    });
    job.status = 'manual_completed';
    job.completedAt = nowIso();
    job.updatedAt = nowIso();
    request.auditTrail = request.auditTrail || [];
    request.auditTrail.push({
      action: 'manual_issue_completed',
      operator,
      detail: reason,
      createdAt: nowIso()
    });
    appendRequestEvent(store, request, 'manual_issue_completed', operator, '人工开票完成');
    const messageInput = buildStatusMessage(request, previousStatus, operator);
    statusMessage = messageInput ? createMessageInStore(store, request, messageInput) : null;
    return { request, job };
  }, issueJobDirectOptions(identity.tenantId || input.tenantId));
  publish('invoice-request', { action: 'updated', request: updated.request });
  if (statusMessage) publish('client-message', { action: 'created', message: statusMessage });
  return { request: updated.request, job: publicJob(updated.job) };
}

module.exports = {
  createIssueJob,
  listIssueJobs,
  manualCompleteIssueJob,
  retryIssueJob,
  syncIssueJob
};
