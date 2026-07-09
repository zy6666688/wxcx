const crypto = require('node:crypto');
const config = require('./config');
const {
  reserveInvoiceQuotaInStore,
  settleInvoiceQuotaInStore
} = require('./subscription-billing-service');
const { assertRealIssuanceAllowed } = require('./product-mode');

const ACTIVE_PERMIT_STATUSES = ['reserved', 'submitting', 'result_unknown'];
const TERMINAL_PERMIT_STATUSES = ['consumed', 'released', 'invalidated'];

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxLength = 200) {
  return String(value || '').trim().slice(0, maxLength);
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

function sha256(value) {
  return crypto.createHash('sha256').update(JSON.stringify(stableValue(value))).digest('hex');
}

function requestSnapshotHash(request = {}) {
  return cleanText(
    request.sampleSnapshot && (
      request.sampleSnapshot.fieldHash
      || request.sampleSnapshot.fieldSnapshotHash
      || request.sampleSnapshot.snapshotHash
    )
      || request.sampleContractState && request.sampleContractState.fieldHash
      || request.executionDecision && request.executionDecision.sampleSnapshotHash,
    128
  ) || sha256(request.sampleSnapshot || {
    buyer: request.buyer || {},
    seller: request.seller || {},
    items: request.items || [],
    totalAmount: request.totalAmount || '0',
    taxPolicyVersion: request.taxPolicyVersion || ''
  });
}

function requestRevisionKey(request = {}) {
  return [
    cleanText(request.id, 160),
    Number(request.sampleRevision || request.sampleSnapshot && request.sampleSnapshot.revision || 1),
    requestSnapshotHash(request)
  ].join(':');
}

function moneyToCents(value) {
  const text = String(value === undefined || value === null ? '0' : value).trim();
  const match = text.match(/^(-?)(\d+)(?:\.(\d{0,2}))?$/);
  if (!match) {
    throw Object.assign(new Error('执行金额格式不正确'), { statusCode: 400, code: 'EXECUTION_AMOUNT_INVALID' });
  }
  const cents = (BigInt(match[2]) * 100n) + BigInt((match[3] || '').padEnd(2, '0') || '0');
  const signed = match[1] ? -cents : cents;
  const absolute = signed < 0n ? -signed : signed;
  if (absolute > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw Object.assign(new Error('执行金额超出安全范围'), { statusCode: 400, code: 'EXECUTION_AMOUNT_OUT_OF_RANGE' });
  }
  return Number(absolute);
}

function shanghaiDayKey(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(value);
  const item = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${item.year}-${item.month}-${item.day}`;
}

function requestDirection(request = {}) {
  return request.entryMode === 'red_letter' || request.sourceChannel === 'red_letter' || Number(request.totalAmount || 0) < 0
    ? 'red'
    : 'blue';
}

function appendPermitAudit(request, action, permit, detail = '') {
  if (!request) return;
  request.auditTrail = Array.isArray(request.auditTrail) ? request.auditTrail : [];
  request.auditTrail.push({
    id: createId('audit'),
    action,
    operator: cleanText(permit && permit.channel || 'execution-permit', 120),
    detail: cleanText(detail || permit && permit.id, 800),
    createdAt: nowIso()
  });
}

function assertDecisionAllowsChannel(request, channel) {
  const decision = request.executionDecision || {};
  const mode = cleanText(decision.mode || decision.realIssueMode, 40);
  if (['unavailable', 'capture_only'].includes(mode)) {
    throw Object.assign(new Error('当前能力只允许采集或查看样票，不能真实提交'), {
      statusCode: 409,
      code: 'REAL_ISSUE_CAPABILITY_UNAVAILABLE'
    });
  }
  const automaticChannel = ['vm', 'provider'].includes(channel);
  const capabilityNotOpen = ['production', 'staging'].includes(config.nodeEnv)
    && cleanText(decision.validationState, 40) !== 'auto_open';
  if (automaticChannel && (mode !== 'auto' || capabilityNotOpen)) {
    throw Object.assign(new Error('当前申请不在自动化白名单内，请由租户开票员人工处理'), {
      statusCode: 409,
      code: 'AUTOMATION_CAPABILITY_MANUAL_ONLY'
    });
  }
}

function activePermitForRequest(store, requestId) {
  return (store.executionPermits || []).find((permit) => (
    permit.invoiceRequestId === requestId && ACTIVE_PERMIT_STATUSES.includes(permit.status)
  ));
}

function assertRequestSnapshotMutableInStore(store, request) {
  const permit = activePermitForRequest(store, request.id);
  if (permit && ['submitting', 'result_unknown'].includes(permit.status)) {
    throw Object.assign(new Error(permit.status === 'result_unknown'
      ? '税局结果仍在核对中，禁止修改票面字段或样票快照'
      : '正式提交已经开始，禁止修改票面字段或样票快照'), {
      statusCode: 409,
      code: permit.status === 'result_unknown'
        ? 'RESULT_UNKNOWN_SNAPSHOT_LOCKED'
        : 'SUBMITTING_SNAPSHOT_LOCKED'
    });
  }
  return permit;
}

function invalidateStaleReservedPermitsInStore(store, request) {
  const revisionKey = requestRevisionKey(request);
  (store.executionPermits || []).forEach((permit) => {
    if (permit.invoiceRequestId !== request.id || permit.revisionKey === revisionKey || permit.status !== 'reserved') return;
    if (permit.direction === 'blue' && permit.billingReservationId) {
      settleInvoiceQuotaInStore(store, {
        tenantId: request.tenantId,
        invoiceRequestId: request.id,
        outcome: 'cancelled',
        billingPeriod: permit.billingReservationId.split(':')[0]
      });
    }
    permit.status = 'invalidated';
    permit.releaseReason = 'sample_revision_changed';
    permit.updatedAt = nowIso();
    permit.completedAt = permit.updatedAt;
    appendPermitAudit(request, 'execution_permit_invalidated', permit, permit.releaseReason);
  });
}

function assertBillingReservationActiveInStore(store, request, permit) {
  const billingRequired = permit.direction === 'blue' && ['production', 'staging'].includes(config.nodeEnv);
  if (!permit.billingReservationId) {
    if (billingRequired) {
      throw Object.assign(new Error('蓝票最终提交缺少有效的订阅额度预留'), {
        statusCode: 402,
        code: 'INVOICE_QUOTA_RESERVATION_REQUIRED'
      });
    }
    return;
  }
  const billingPeriod = permit.billingReservationId.split(':')[0];
  const reservation = store.billingAccounts
    && store.billingAccounts[request.tenantId]
    && store.billingAccounts[request.tenantId].periods
    && store.billingAccounts[request.tenantId].periods[billingPeriod]
    && store.billingAccounts[request.tenantId].periods[billingPeriod].reservations
    && store.billingAccounts[request.tenantId].periods[billingPeriod].reservations[request.id];
  if (!reservation || reservation.status !== 'reserved') {
    throw Object.assign(new Error('订阅额度预留已失效、已冻结或已核销，禁止最终提交'), {
      statusCode: 409,
      code: 'INVOICE_QUOTA_RESERVATION_INACTIVE'
    });
  }
}

function reserveExecutionPermitInStore(store, request, input = {}) {
  assertRealIssuanceAllowed(request);
  if (!request) throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  if (request.status === 'issued') {
    throw Object.assign(new Error('申请已开具正式发票，不能再次提交'), { statusCode: 409, code: 'INVOICE_ALREADY_ISSUED' });
  }
  const channel = cleanText(input.channel || input.mode || 'manual', 40) || 'manual';
  assertDecisionAllowsChannel(request, channel);
  store.executionPermits = Array.isArray(store.executionPermits) ? store.executionPermits : [];
  invalidateStaleReservedPermitsInStore(store, request);
  const revisionKey = requestRevisionKey(request);
  const attemptRef = cleanText(input.attemptRef, 200);
  const existing = activePermitForRequest(store, request.id);
  if (existing) {
    if (existing.revisionKey === revisionKey && attemptRef && existing.attemptRef === attemptRef) return existing;
    const code = existing.status === 'result_unknown'
      ? 'EXECUTION_RESULT_UNKNOWN_BLOCKS_RETRY'
      : 'EXECUTION_ATTEMPT_ALREADY_ACTIVE';
    throw Object.assign(new Error(existing.status === 'result_unknown'
      ? '税局结果仍在核对中，禁止重新提交'
      : '同一申请版本已有活动执行尝试'), { statusCode: 409, code });
  }

  const amountCents = moneyToCents(request.totalAmount || '0');
  const direction = requestDirection(request);
  const dayKey = shanghaiDayKey();
  const countsTowardAutoLimit = input.countsTowardAutoLimit !== false && channel !== 'manual';
  const dailyLimitCents = Number(input.dailyLimitCents || 0);
  if (countsTowardAutoLimit && dailyLimitCents > 0) {
    const occupied = store.executionPermits
      .filter((permit) => permit.tenantId === request.tenantId
        && permit.dayKey === dayKey
        && permit.countsTowardAutoLimit === true
        && !['released', 'invalidated'].includes(permit.status))
      .reduce((sum, permit) => sum + Number(permit.amountCents || 0), 0);
    if (occupied + amountCents > dailyLimitCents) {
      throw Object.assign(new Error('租户当日自动提交金额已达到授权上限'), {
        statusCode: 409,
        code: 'AUTOMATION_DAILY_AMOUNT_LIMIT_EXCEEDED',
        occupiedCents: occupied,
        requestedCents: amountCents,
        limitCents: dailyLimitCents
      });
    }
  }

  let billingReservationId = cleanText(input.billingReservationId, 160);
  const requireBilling = direction === 'blue' && (
    input.requireBilling === true
    || (input.requireBilling !== false && ['production', 'staging'].includes(config.nodeEnv))
  );
  if (requireBilling) {
    const billing = reserveInvoiceQuotaInStore(store, {
      tenantId: request.tenantId,
      invoiceRequestId: request.id,
      operation: 'blue_issue'
    });
    billingReservationId = `${billing.reservation.billingPeriod}:${request.id}`;
  }
  const permit = {
    id: createId('execution_permit'),
    tenantId: request.tenantId,
    accountId: request.accountId || '',
    invoiceRequestId: request.id,
    requestNo: request.requestNo || '',
    revisionKey,
    sampleRevision: Number(request.sampleRevision || 1),
    snapshotHash: requestSnapshotHash(request),
    channel,
    attemptRef,
    direction,
    amountCents,
    dayKey,
    countsTowardAutoLimit,
    dailyLimitCents: dailyLimitCents > 0 ? dailyLimitCents : 0,
    authorizationId: cleanText(input.authorizationId, 160),
    authorizationVersion: cleanText(input.authorizationVersion, 120),
    credentialVersion: cleanText(input.credentialVersion, 120),
    capabilityKey: cleanText(input.capabilityKey, 500),
    billingReservationId,
    status: 'reserved',
    permitToken: '',
    permitTokenExpiresAt: '',
    permitTokenUsedAt: '',
    resultReference: '',
    releaseReason: '',
    createdAt: nowIso(),
    updatedAt: nowIso(),
    completedAt: ''
  };
  store.executionPermits.unshift(permit);
  request.executionPermitId = permit.id;
  if (permit.billingReservationId) request.billingReservationId = permit.billingReservationId;
  appendPermitAudit(request, 'execution_permit_reserved', permit, `${channel}:${permit.id}`);
  return permit;
}

function authorizeExecutionPermitInStore(store, request, permitId, input = {}) {
  assertRealIssuanceAllowed(request);
  const permit = (store.executionPermits || []).find((item) => item.id === permitId && item.invoiceRequestId === request.id);
  if (!permit || !ACTIVE_PERMIT_STATUSES.includes(permit.status) || permit.status === 'result_unknown') {
    throw Object.assign(new Error('执行许可不存在或当前不可提交'), { statusCode: 409, code: 'EXECUTION_PERMIT_INVALID' });
  }
  if (permit.revisionKey !== requestRevisionKey(request)) {
    if (permit.status === 'reserved') {
      permit.status = 'invalidated';
      permit.releaseReason = 'sample_revision_changed';
      permit.updatedAt = nowIso();
      permit.completedAt = permit.updatedAt;
    }
    throw Object.assign(new Error('样票或字段版本已变化，必须重新审核并生成执行许可'), {
      statusCode: 409,
      code: 'EXECUTION_SNAPSHOT_CHANGED'
    });
  }
  assertBillingReservationActiveInStore(store, request, permit);
  if (permit.status === 'submitting' && permit.permitToken && Date.parse(permit.permitTokenExpiresAt || '') > Date.now()) {
    return permit;
  }
  permit.status = 'submitting';
  permit.permitToken = crypto.randomBytes(32).toString('base64url');
  permit.permitTokenExpiresAt = new Date(Date.now() + Number(input.ttlMs || 5 * 60 * 1000)).toISOString();
  permit.updatedAt = nowIso();
  appendPermitAudit(request, 'execution_permit_authorized', permit, permit.id);
  return permit;
}

function assertExecutionPermitTokenInStore(store, request, permitId, token) {
  const permit = (store.executionPermits || []).find((item) => item.id === permitId && item.invoiceRequestId === request.id);
  if (!permit || permit.status !== 'submitting'
    || !permit.permitToken
    || permit.permitToken !== cleanText(token, 300)
    || permit.permitTokenUsedAt
    || Date.parse(permit.permitTokenExpiresAt || '') <= Date.now()
    || permit.revisionKey !== requestRevisionKey(request)) {
    throw Object.assign(new Error('执行许可无效、已使用、已过期或申请快照已变化'), {
      statusCode: 409,
      code: 'EXECUTION_PERMIT_INVALID'
    });
  }
  return permit;
}

function markExecutionPermitResultInStore(store, request, permitId, outcome, input = {}) {
  if (outcome === 'issued') assertRealIssuanceAllowed(request);
  const permit = (store.executionPermits || []).find((item) => item.id === permitId && item.invoiceRequestId === request.id);
  if (!permit) throw Object.assign(new Error('执行许可不存在'), { statusCode: 404, code: 'EXECUTION_PERMIT_NOT_FOUND' });
  const statusByOutcome = {
    issued: 'consumed',
    failed: 'released',
    cancelled: 'released',
    not_issued: 'released',
    result_unknown: 'result_unknown'
  };
  const nextStatus = statusByOutcome[outcome];
  if (!nextStatus) throw Object.assign(new Error('执行结果不支持'), { statusCode: 400, code: 'EXECUTION_OUTCOME_INVALID' });
  if (permit.status === 'consumed' && nextStatus === 'consumed') return permit;
  if (TERMINAL_PERMIT_STATUSES.includes(permit.status) && permit.status !== nextStatus) {
    throw Object.assign(new Error('执行许可已经结束，不能覆盖结果'), { statusCode: 409, code: 'EXECUTION_PERMIT_TERMINAL' });
  }
  permit.status = nextStatus;
  permit.resultReference = cleanText(input.resultReference || input.formalInvoiceNumber || input.evidenceReference, 500);
  permit.releaseReason = nextStatus === 'released' ? cleanText(input.reason || outcome, 500) : '';
  permit.permitTokenUsedAt = permit.permitTokenUsedAt || (nextStatus === 'consumed' || nextStatus === 'result_unknown' ? nowIso() : '');
  permit.updatedAt = nowIso();
  permit.completedAt = nextStatus === 'result_unknown' ? '' : permit.updatedAt;
  if (permit.direction === 'blue' && permit.billingReservationId) {
    settleInvoiceQuotaInStore(store, {
      tenantId: request.tenantId,
      invoiceRequestId: request.id,
      outcome: outcome === 'not_issued' ? 'failed' : outcome,
      billingPeriod: permit.billingReservationId.split(':')[0]
    });
  }
  appendPermitAudit(request, `execution_permit_${nextStatus}`, permit, permit.resultReference || permit.releaseReason);
  return permit;
}

function publicExecutionPermit(permit = {}) {
  const result = { ...permit };
  delete result.permitToken;
  return result;
}

module.exports = {
  ACTIVE_PERMIT_STATUSES,
  activePermitForRequest,
  assertRequestSnapshotMutableInStore,
  assertExecutionPermitTokenInStore,
  authorizeExecutionPermitInStore,
  invalidateStaleReservedPermitsInStore,
  markExecutionPermitResultInStore,
  moneyToCents,
  publicExecutionPermit,
  requestDirection,
  requestRevisionKey,
  requestSnapshotHash,
  reserveExecutionPermitInStore,
  shanghaiDayKey
};
