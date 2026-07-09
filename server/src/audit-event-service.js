const crypto = require('node:crypto');

function clean(value, maxLength = 200) {
  return String(value || '').trim().slice(0, maxLength);
}

function appendAuditEventInStore(store, input = {}) {
  const event = {
    id: `audit_${crypto.randomUUID()}`,
    tenantId: clean(input.tenantId, 120),
    accountId: clean(input.accountId, 120),
    actorRole: clean(input.actorRole, 80),
    action: clean(input.action, 120),
    targetType: clean(input.targetType, 80),
    targetId: clean(input.targetId, 160),
    result: clean(input.result || 'success', 40),
    reason: clean(input.reason, 500),
    requestId: clean(input.requestId, 160),
    metadata: input.metadata && typeof input.metadata === 'object' ? input.metadata : {},
    createdAt: new Date().toISOString()
  };
  if (!event.tenantId || !event.action) {
    throw Object.assign(new Error('审计事件缺少租户或动作'), { statusCode: 500, code: 'AUDIT_EVENT_INVALID' });
  }
  store.auditEvents = Array.isArray(store.auditEvents) ? store.auditEvents : [];
  store.auditEvents.push(event);
  return event;
}

module.exports = { appendAuditEventInStore };
