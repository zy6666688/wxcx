const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const {
  transitionInvoiceRequestInStore
} = require('./invoice-request-transition-service');
const {
  directModeEnabled,
  findInvoiceRequestReference
} = require('./repositories/postgres-hot-repository');
const { publish } = require('./issuance-events');
const {
  buildStatusMessage,
  createMessageInStore
} = require('./client-message-service');
const { createExceptionTaskInStore } = require('./exception-task-service');
const { assertRequestCanIssueInStore } = require('./compliance-service');
const { markExecutionPermitResultInStore } = require('./execution-permit-service');
const { assertRealIssuanceAllowed } = require('./product-mode');

function providerDirectOptions(tenantId, requestId, client) {
  return {
    directScope: {
      client,
      tenantId,
      requestId,
      readCollections: [
        'invoiceRequests', 'executionPermits', 'invoiceProviderLogs',
        'exceptionTasks', 'clientMessages'
      ],
      writeCollections: [
        'invoiceRequests', 'executionPermits', 'invoiceProviderLogs',
        'exceptionTasks', 'clientMessages', 'invoiceRequestEvents', 'auditEvents'
      ]
    }
  };
}

const PROVIDER_STATUS_LABELS = {
  not_submitted: '未提交服务商',
  submitted: '已提交服务商',
  processing: '服务商处理中',
  issued: '服务商已开票',
  failed: '服务商开票失败'
};

const PROVIDER_STATUS_ALIASES = {
  not_submitted: 'not_submitted',
  none: 'not_submitted',
  created: 'submitted',
  accepted: 'submitted',
  submitted: 'submitted',
  pending: 'processing',
  processing: 'processing',
  running: 'processing',
  issuing: 'processing',
  success: 'issued',
  succeeded: 'issued',
  complete: 'issued',
  completed: 'issued',
  issued: 'issued',
  done: 'issued',
  fail: 'failed',
  failed: 'failed',
  error: 'failed',
  rejected: 'failed'
};

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function appendAudit(request, action, operator, detail = '') {
  request.auditTrail.push({
    id: createId('audit'),
    action,
    operator: String(operator || 'system'),
    detail: String(detail || ''),
    createdAt: nowIso()
  });
}

function cleanText(value, maxLength = 200) {
  return String(value || '').trim().slice(0, maxLength);
}

function requireOperator(input = {}) {
  const operator = cleanText(input.operator, 40);
  if (!operator) {
    throw Object.assign(new Error('请输入开票员姓名'), { statusCode: 400 });
  }
  return operator;
}

function ensureProviderReady() {
  if (['production', 'staging'].includes(config.nodeEnv) && config.issuerMode === 'mock') {
    const error = new Error('生产和准生产环境禁止使用 Mock 开票服务商');
    error.statusCode = 409;
    error.code = 'ISSUER_MOCK_FORBIDDEN';
    throw error;
  }
  if (config.issuerMode === 'manual') {
    const error = new Error('当前是人工开票模式');
    error.statusCode = 409;
    error.code = 'ISSUER_MANUAL_MODE';
    throw error;
  }
  if (config.issuerMode === 'provider'
    && (!config.issuerProviderEndpoint || !config.issuerProviderToken)) {
    const error = new Error('开票服务商接口尚未配置');
    error.statusCode = 500;
    error.code = 'ISSUER_PROVIDER_NOT_CONFIGURED';
    throw error;
  }
}

function buildProviderPayload(request) {
  return {
    requestNo: request.requestNo,
    invoiceType: request.invoiceType,
    entryCode: request.entryCode || '',
    customerId: request.customerId || '',
    invoiceMedium: request.invoiceMedium || '',
    invoiceKind: request.invoiceKind || '',
    businessScenario: request.businessScenario || '',
    scenarioFields: request.scenarioFields || {},
    sellerTaxpayerType: request.sellerTaxpayerType || '',
    taxMethod: request.taxMethod || '',
    taxPolicyVersion: request.taxPolicyVersion || '',
    taxPolicySource: request.taxPolicySource || '',
    taxRateLocked: request.taxRateLocked === true,
    taxRateOverrideReason: request.taxRateOverrideReason || '',
    includeTax: request.includeTax !== false,
    priceMode: request.priceMode || (request.includeTax === false ? 'tax_excluded' : 'tax_included'),
    businessTag: request.businessTag || '',
    buyer: request.buyer,
    seller: request.seller,
    items: request.items,
    totals: {
      amountWithoutTax: request.totalWithoutTax,
      taxAmount: request.totalTax,
      amount: request.totalAmount,
      uppercase: request.totalUppercase
    },
    remark: request.remark,
    special: request.special || {},
    transport: request.transport || {},
    source: {
      requestId: request.id,
      tenantId: request.tenantId,
      accountId: request.accountId
    }
  };
}

function normalizeProviderResult(data = {}, fallbackStatus = 'submitted') {
  const rawStatus = cleanText(
    data.status || data.providerStatus || data.state || fallbackStatus,
    30
  ).toLowerCase();
  const status = PROVIDER_STATUS_ALIASES[rawStatus] || fallbackStatus;
  return {
    providerStatus: PROVIDER_STATUS_LABELS[status] ? status : fallbackStatus,
    externalTaskId: cleanText(data.externalTaskId || data.taskId || data.id, 80),
    formalInvoiceNumber: cleanText(data.formalInvoiceNumber || data.invoiceNumber, 80),
    formalInvoiceUrl: cleanText(data.formalInvoiceUrl || data.invoiceUrl || data.fileUrl, 500),
    failureCode: cleanText(data.failureCode || data.errorCode, 80),
    failureMessage: cleanText(data.failureMessage || data.errorMessage || data.message, 500)
  };
}

function assertValidProviderResult(result, phase) {
  if (['submitted', 'processing'].includes(result.providerStatus) && !result.externalTaskId) {
    const error = new Error('开票服务商返回处理中状态，但缺少 externalTaskId');
    error.statusCode = 502;
    error.code = 'ISSUER_PROVIDER_INVALID_RESPONSE';
    error.providerPhase = phase;
    throw error;
  }
  if (result.providerStatus === 'issued'
    && (!result.formalInvoiceNumber || !result.formalInvoiceUrl)) {
    const error = new Error('开票服务商返回已开票，但缺少正式票号或发票文件地址');
    error.statusCode = 502;
    error.code = 'ISSUER_PROVIDER_INVALID_RESPONSE';
    error.providerPhase = phase;
    throw error;
  }
}

function createMockSubmitResult(request) {
  const suffix = request.requestNo.replace(/\D/g, '').slice(-10).padStart(10, '0');
  return {
    providerStatus: 'issued',
    externalTaskId: `mock-${request.id}`,
    formalInvoiceNumber: `MOCK${suffix}`,
    formalInvoiceUrl: `https://example.test/mock-invoices/${encodeURIComponent(request.requestNo)}.pdf`,
    failureCode: '',
    failureMessage: ''
  };
}

async function callProvider(pathname, options = {}) {
  const baseUrl = config.issuerProviderEndpoint.endsWith('/')
    ? config.issuerProviderEndpoint
    : `${config.issuerProviderEndpoint}/`;
  const endpoint = new URL(String(pathname).replace(/^\/+/, ''), baseUrl);
  const response = await fetch(endpoint, {
    method: options.method || 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.issuerProviderToken}`
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(config.issuerProviderTimeoutMs)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || `开票服务商请求失败（${response.status}）`);
    error.statusCode = response.status >= 500 ? 503 : 502;
    error.code = 'ISSUER_PROVIDER_FAILED';
    throw error;
  }
  return data;
}

async function submitToProvider(request) {
  assertRealIssuanceAllowed(request);
  if (config.issuerMode === 'mock') return createMockSubmitResult(request);
  try {
    const data = await callProvider('/invoices', {
      method: 'POST',
      body: buildProviderPayload(request)
    });
    const result = normalizeProviderResult(data, 'submitted');
    assertValidProviderResult(result, 'submit');
    return result;
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      const timeout = new Error('开票服务商响应超时');
      timeout.statusCode = 503;
      timeout.code = 'ISSUER_PROVIDER_TIMEOUT';
      throw timeout;
    }
    if (!error.code) error.code = 'ISSUER_PROVIDER_UNAVAILABLE';
    if (!error.statusCode) error.statusCode = 503;
    throw error;
  }
}

async function queryProviderStatus(request) {
  assertRealIssuanceAllowed(request);
  const externalTaskId = request.issuerProvider && request.issuerProvider.externalTaskId;
  if (!externalTaskId) {
    const error = new Error('还没有服务商任务号');
    error.statusCode = 409;
    error.code = 'ISSUER_PROVIDER_TASK_MISSING';
    throw error;
  }
  if (config.issuerMode === 'mock') {
    return normalizeProviderResult({
      status: request.issuerProvider.status || 'issued',
      externalTaskId,
      formalInvoiceNumber: request.formalInvoiceNumber,
      formalInvoiceUrl: request.formalInvoiceUrl
    }, 'issued');
  }
  try {
    const data = await callProvider(`/invoices/${encodeURIComponent(externalTaskId)}`, {
      method: 'GET'
    });
    const result = normalizeProviderResult(data, 'processing');
    assertValidProviderResult(result, 'query');
    return result;
  } catch (error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      const timeout = new Error('开票服务商响应超时');
      timeout.statusCode = 503;
      timeout.code = 'ISSUER_PROVIDER_TIMEOUT';
      throw timeout;
    }
    if (!error.code) error.code = 'ISSUER_PROVIDER_UNAVAILABLE';
    if (!error.statusCode) error.statusCode = 503;
    throw error;
  }
}

function ensureCanSubmit(request, store) {
  if (request.status === 'issued') {
    const error = new Error('这张申请已经标记为已开票');
    error.statusCode = 409;
    error.code = 'ISSUER_ALREADY_ISSUED';
    throw error;
  }
  const providerStatus = request.issuerProvider && request.issuerProvider.status;
  const externalTaskId = request.issuerProvider && request.issuerProvider.externalTaskId;
  if (externalTaskId && ['submitted', 'processing'].includes(providerStatus)) {
    const error = new Error('这张申请已经提交过开票服务商');
    error.statusCode = 409;
    error.code = 'ISSUER_PROVIDER_ALREADY_SUBMITTED';
    throw error;
  }
  if (request.status !== 'ready_to_issue' && request.status !== 'issue_failed') {
    const error = new Error('当前申请还没有审核通过');
    error.statusCode = 409;
    error.code = 'ISSUER_STATUS_NOT_READY';
    throw error;
  }
  if (store) assertRequestCanIssueInStore(store, request);
}

function applyProviderResult(store, request, result, operator, action) {
  assertRealIssuanceAllowed(request);
  const previousStatus = request.status;
  const providerStatus = result.providerStatus;
  const now = nowIso();
  request.issuerProvider = {
    mode: config.issuerMode,
    providerName: config.issuerMode === 'mock'
      ? 'Mock 开票服务商'
      : cleanText(config.issuerProviderName || '未命名服务商', 80),
    status: providerStatus,
    statusLabel: PROVIDER_STATUS_LABELS[providerStatus] || providerStatus,
    externalTaskId: result.externalTaskId
      || (request.issuerProvider && request.issuerProvider.externalTaskId)
      || '',
    submittedAt: (request.issuerProvider && request.issuerProvider.submittedAt) || now,
    updatedAt: now,
    completedAt: ['issued', 'failed'].includes(providerStatus) ? now : '',
    lastErrorCode: result.failureCode || '',
    lastErrorMessage: result.failureMessage || ''
  };

  if (providerStatus === 'issued') {
    assertRequestCanIssueInStore(store, request);
    transitionInvoiceRequestInStore(store, {
      tenantId: request.tenantId,
      requestId: request.id,
      toStatus: 'issued',
      actor: operator,
      reason: result.formalInvoiceNumber || result.externalTaskId,
      action
    });
    request.formalInvoiceNumber = result.formalInvoiceNumber || request.formalInvoiceNumber;
    request.formalInvoiceUrl = result.formalInvoiceUrl || request.formalInvoiceUrl;
    request.issueFailureReason = '';
    request.manualActionRequired = '';
    if (request.executionPermitId) {
      markExecutionPermitResultInStore(store, request, request.executionPermitId, 'issued', {
        formalInvoiceNumber: request.formalInvoiceNumber,
        resultReference: result.externalTaskId
      });
    }
  } else if (providerStatus === 'failed') {
    transitionInvoiceRequestInStore(store, {
      tenantId: request.tenantId,
      requestId: request.id,
      toStatus: 'issue_failed',
      actor: operator,
      reason: result.failureMessage || result.failureCode,
      action
    });
    request.issueFailureReason = result.failureMessage || '开票服务商返回失败';
    request.manualActionRequired = '请开票员核对服务商返回原因，必要时改为人工开票。';
    if (request.executionPermitId) {
      markExecutionPermitResultInStore(store, request, request.executionPermitId, 'failed', {
        reason: result.failureMessage || result.failureCode
      });
    }
  }

  request.updatedAt = now;
  appendAudit(
    request,
    action,
    operator,
    `${request.issuerProvider.providerName}：${request.issuerProvider.statusLabel}`
  );

  const messageInput = buildStatusMessage(request, previousStatus, operator);
  const statusMessage = messageInput
    ? createMessageInStore(store, request, messageInput)
    : null;
  return statusMessage;
}

function updateMatchingJobInStore(store, request, result) {
  const jobs = store.invoiceJobs || [];
  const job = jobs.find((item) => (
    item.invoiceRequestId === request.id
    && (
      (result.externalTaskId && item.providerTaskId === result.externalTaskId)
      || ['submitted', 'processing', 'retry_waiting'].includes(item.status)
    )
  ));
  if (!job) return null;
  job.status = result.providerStatus;
  job.providerTaskId = result.externalTaskId || job.providerTaskId;
  job.lastErrorCode = result.failureCode || '';
  job.lastErrorMessage = result.failureMessage || '';
  job.completedAt = ['issued', 'failed'].includes(result.providerStatus)
    ? nowIso()
    : '';
  job.nextRetryAt = result.providerStatus === 'failed'
    ? new Date(Date.now() + 5 * 60 * 1000).toISOString()
    : '';
  job.updatedAt = nowIso();
  if (result.providerStatus === 'failed') {
    createExceptionTaskInStore(store, {
      tenantId: request.tenantId,
      invoiceRequestId: request.id,
      invoiceJobId: job.id,
      type: 'PROVIDER_REJECTED',
      code: result.failureCode || 'PROVIDER_REJECTED',
      message: result.failureMessage || '服务商拒绝开票'
    });
  }
  return job;
}

async function submitIssuerProviderRequest(identity, requestId, input = {}) {
  assertRealIssuanceAllowed();
  const operator = requireOperator(input);
  ensureProviderReady();
  const store = await readBusinessState({
    directScope: providerDirectOptions(identity.tenantId || input.tenantId, requestId).directScope
  });
  const request = store.invoiceRequests.find((item) => item.id === requestId);
  if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  }
  ensureCanSubmit(request, store);

  const result = await submitToProvider(request);
  let statusMessage = null;
  const updated = await updateBusinessState((draft) => {
    const item = draft.invoiceRequests.find((entry) => entry.id === requestId);
    if (!item || (!identity.allTenants && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    }
    ensureCanSubmit(item, draft);
    statusMessage = applyProviderResult(draft, item, result, operator, 'provider_submit');
    return item;
  }, providerDirectOptions(request.tenantId, requestId));
  publish('invoice-request', { action: 'updated', request: updated });
  if (statusMessage) publish('client-message', { action: 'created', message: statusMessage });
  return { request: updated, providerResult: result };
}

async function syncIssuerProviderRequest(identity, requestId, input = {}) {
  assertRealIssuanceAllowed();
  const operator = requireOperator(input);
  ensureProviderReady();
  const store = await readBusinessState({
    directScope: providerDirectOptions(identity.tenantId || input.tenantId, requestId).directScope
  });
  const request = store.invoiceRequests.find((item) => item.id === requestId);
  if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  }

  const result = await queryProviderStatus(request);
  let statusMessage = null;
  const updated = await updateBusinessState((draft) => {
    const item = draft.invoiceRequests.find((entry) => entry.id === requestId);
    if (!item || (!identity.allTenants && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    }
    statusMessage = applyProviderResult(draft, item, result, operator, 'provider_sync');
    return item;
  }, providerDirectOptions(request.tenantId, requestId));
  publish('invoice-request', { action: 'updated', request: updated });
  if (statusMessage) publish('client-message', { action: 'created', message: statusMessage });
  return { request: updated, providerResult: result };
}

async function reconcileIssuerProviderRequests(identity, input = {}) {
  assertRealIssuanceAllowed();
  const operator = requireOperator(input);
  ensureProviderReady();
  const limit = Math.min(Math.max(Number(input.limit || 20), 1), 50);
  const store = await readBusinessState({
    directScope: providerDirectOptions(identity.tenantId || input.tenantId).directScope
  });
  const candidates = store.invoiceRequests
    .filter((item) => {
      if (!identity.allTenants && item.tenantId !== identity.tenantId) return false;
      const provider = item.issuerProvider || {};
      return provider.externalTaskId
        && ['submitted', 'processing'].includes(provider.status)
        && item.status !== 'issued'
        && item.status !== 'rejected';
    })
    .slice(0, limit);

  const results = [];
  let updatedCount = 0;
  let failedCount = 0;

  for (const candidate of candidates) {
    try {
      const result = await queryProviderStatus(candidate);
      let statusMessage = null;
      const updated = await updateBusinessState((draft) => {
        const item = draft.invoiceRequests.find((entry) => entry.id === candidate.id);
        if (!item || (!identity.allTenants && item.tenantId !== identity.tenantId)) {
          throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
        }
        statusMessage = applyProviderResult(draft, item, result, operator, 'provider_reconcile');
        return item;
      }, providerDirectOptions(candidate.tenantId, candidate.id));
      updatedCount += 1;
      publish('invoice-request', { action: 'updated', request: updated });
      if (statusMessage) publish('client-message', { action: 'created', message: statusMessage });
      results.push({
        requestId: updated.id,
        requestNo: updated.requestNo,
        ok: true,
        status: updated.status,
        providerStatus: updated.issuerProvider.status
      });
    } catch (error) {
      failedCount += 1;
      results.push({
        requestId: candidate.id,
        requestNo: candidate.requestNo,
        ok: false,
        code: error.code || 'ISSUER_PROVIDER_UNAVAILABLE',
        message: error.message
      });
    }
  }

  return {
    checked: candidates.length,
    updated: updatedCount,
    failed: failedCount,
    results
  };
}

async function applyIssuerProviderCallback(input = {}, repositoryOptions = {}) {
  assertRealIssuanceAllowed();
  const result = normalizeProviderResult(input, 'processing');
  assertValidProviderResult(result, 'callback');
  let statusMessage = null;
  const reference = directModeEnabled()
    ? await findInvoiceRequestReference(input, repositoryOptions.client)
    : null;
  const updated = await updateBusinessState((store) => {
    const request = store.invoiceRequests.find((item) => (
      item.requestNo === input.requestNo
      || item.id === input.requestId
      || (item.issuerProvider && item.issuerProvider.externalTaskId === result.externalTaskId)
    ));
    if (!request) throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    statusMessage = applyProviderResult(store, request, result, '开票服务商回调', 'provider_callback');
    updateMatchingJobInStore(store, request, result);
    return request;
  }, reference ? {
    directScope: {
      client: repositoryOptions.client,
      tenantId: reference.tenantId,
      requestId: reference.requestId,
      readCollections: [
        'invoiceRequests', 'invoiceJobs', 'executionPermits', 'exceptionTasks', 'clientMessages'
      ],
      writeCollections: [
        'invoiceRequests', 'invoiceJobs', 'executionPermits', 'exceptionTasks',
        'clientMessages', 'invoiceRequestEvents', 'auditEvents'
      ]
    }
  } : {});
  publish('invoice-request', { action: 'updated', request: updated });
  if (statusMessage) publish('client-message', { action: 'created', message: statusMessage });
  return { request: updated, providerResult: result };
}

function verifyIssuerProviderCallback(request) {
  if (!config.issuerProviderToken) {
    const error = new Error('开票服务商回调令牌未配置');
    error.statusCode = 500;
    error.code = 'ISSUER_PROVIDER_NOT_CONFIGURED';
    throw error;
  }
  const supplied = request.headers['x-issuer-provider-token'];
  if (supplied !== config.issuerProviderToken) {
    const error = new Error('服务商回调认证失败');
    error.statusCode = 401;
    error.code = 'ISSUER_CALLBACK_UNAUTHORIZED';
    throw error;
  }
}

module.exports = {
  applyIssuerProviderCallback,
  applyProviderResult,
  buildProviderPayload,
  ensureCanSubmit,
  ensureProviderReady,
  queryProviderStatus,
  reconcileIssuerProviderRequests,
  submitIssuerProviderRequest,
  submitToProvider,
  syncIssuerProviderRequest,
  verifyIssuerProviderCallback
};
