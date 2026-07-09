const crypto = require('node:crypto');
const { ALLOWED_STATUSES, STATUS_LABELS } = require('./invoice-request-decorator-runtime');
const { updateBusinessState } = require('./repositories/business-repository');
const {
  appendAuditEvent,
  appendRequestEvent,
  directModeEnabled,
  enqueueOutbox,
  readInvoiceRequest,
  saveInvoiceRequest,
  withPostgresTransaction
} = require('./repositories/postgres-hot-repository');

function transitionError(code, message, statusCode = 409, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

function actorName(actor) {
  if (typeof actor === 'string') return actor.trim();
  return String(actor?.displayName || actor?.name || actor?.account || actor?.accountId || '').trim();
}

function actorRole(actor) {
  return typeof actor === 'object' ? String(actor.role || actor.roleCode || '').trim() : '';
}

function createTransitionRecords(request, fromStatus, input) {
  const createdAt = new Date().toISOString();
  const operator = actorName(input.actor) || 'system';
  const reason = String(input.reason || '').trim();
  return {
    event: {
      id: `request_event_${crypto.randomUUID()}`,
      tenantId: request.tenantId,
      accountId: request.accountId || '',
      invoiceRequestId: request.id,
      requestNo: request.requestNo || '',
      eventType: input.action || 'status_changed',
      operator,
      status: request.status,
      detail: reason || STATUS_LABELS[request.status] || request.status,
      metadata: {
        fromStatus,
        toStatus: request.status,
        version: request.version,
        ...(input.metadata || {})
      },
      createdAt
    },
    audit: {
      id: `audit_${crypto.randomUUID()}`,
      tenantId: request.tenantId,
      accountId: request.accountId || '',
      actorRole: actorRole(input.actor),
      action: input.action || 'invoice_request_status_transition',
      targetType: 'invoice_request',
      targetId: request.id,
      result: 'success',
      reason,
      requestId: String(input.correlationRequestId || ''),
      metadata: {
        fromStatus,
        toStatus: request.status,
        version: request.version,
        ...(input.metadata || {})
      },
      createdAt
    }
  };
}

function applyInvoiceRequestTransition(request, input = {}) {
  const toStatus = String(input.toStatus || '').trim();
  if (!ALLOWED_STATUSES.includes(toStatus)) {
    throw transitionError('INVOICE_REQUEST_STATUS_INVALID', '不支持的申请状态', 400);
  }
  if (request.status === 'issued' && toStatus !== 'issued') {
    throw transitionError('ISSUED_POST_ACTION_REQUIRED', '已开具申请不能直接回退状态');
  }
  const expectedVersion = input.expectedVersion == null ? null : Number(input.expectedVersion);
  if (expectedVersion != null && expectedVersion !== Number(request.version || 1)) {
    throw transitionError(
      'INVOICE_REQUEST_VERSION_CONFLICT',
      '申请已被其他操作更新，请刷新后重试',
      409,
      { currentVersion: Number(request.version || 1) }
    );
  }
  const fromStatus = request.status;
  request.status = toStatus;
  request.statusLabel = STATUS_LABELS[toStatus] || toStatus;
  request.updatedAt = new Date().toISOString();
  if (typeof input.mutate === 'function') input.mutate(request);
  return { request, fromStatus };
}

function transitionInvoiceRequestInStore(store, input = {}) {
  const request = (store.invoiceRequests || []).find((item) => (
    item.id === input.requestId
    && (!input.tenantId || item.tenantId === input.tenantId)
  ));
  if (!request) throw transitionError('INVOICE_REQUEST_NOT_FOUND', '开票申请不存在', 404);
  const { fromStatus } = applyInvoiceRequestTransition(request, input);
  request.version = Number(request.version || 1) + 1;
  const records = createTransitionRecords(request, fromStatus, input);
  store.invoiceRequestEvents = Array.isArray(store.invoiceRequestEvents) ? store.invoiceRequestEvents : [];
  store.auditEvents = Array.isArray(store.auditEvents) ? store.auditEvents : [];
  store.invoiceRequestEvents.unshift(records.event);
  store.auditEvents.push(records.audit);
  return { request, ...records };
}

async function transitionInvoiceRequest(input = {}) {
  if (!directModeEnabled()) {
    return updateBusinessState((store) => transitionInvoiceRequestInStore(store, input));
  }
  return withPostgresTransaction(async (client) => {
    const request = await readInvoiceRequest(client, {
      requestId: input.requestId,
      tenantId: input.tenantId || '',
      forUpdate: true
    });
    if (!request) throw transitionError('INVOICE_REQUEST_NOT_FOUND', '开票申请不存在', 404);
    const { fromStatus } = applyInvoiceRequestTransition(request, input);
    await saveInvoiceRequest(client, request, {
      expectedVersion: input.expectedVersion == null ? request.version : input.expectedVersion
    });
    const records = createTransitionRecords(request, fromStatus, input);
    await appendRequestEvent(client, records.event);
    await appendAuditEvent(client, records.audit);
    await enqueueOutbox(client, {
      tenantId: request.tenantId,
      topic: 'invoice-request.changed.v1',
      aggregateType: 'invoice_request',
      aggregateId: request.id,
      payload: { action: input.action || 'status_changed' }
    });
    return { request, ...records };
  });
}

module.exports = {
  applyInvoiceRequestTransition,
  transitionInvoiceRequest,
  transitionInvoiceRequestInStore
};
