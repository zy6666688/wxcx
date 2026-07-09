const crypto = require('node:crypto');
const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { sendAutomationApproval } = require('./wecom-service');
const {
  DEFAULT_AUTHORIZATION_DAYS,
  credentialVersionOf,
  defaultAutomationPolicy,
  normalizeAutomationPolicy
} = require('./automation-policy-service');
const { assertRealIssuanceAllowed } = require('./product-mode');

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxLength = 200) {
  return String(value || '').trim().slice(0, maxLength);
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}

function appendPolicyEvent(store, input = {}) {
  store.automationPolicyEvents = Array.isArray(store.automationPolicyEvents) ? store.automationPolicyEvents : [];
  const event = {
    id: createId('automation_policy_event'),
    tenantId: input.tenantId,
    authorizationId: input.authorizationId || '',
    action: input.action,
    actor: cleanText(input.actor, 120),
    detail: cleanText(input.detail, 800),
    createdAt: nowIso()
  };
  store.automationPolicyEvents.unshift(event);
  store.automationPolicyEvents = store.automationPolicyEvents.slice(0, 10000);
  return event;
}

function proposedPolicy(input, credentialVersion) {
  const base = defaultAutomationPolicy();
  const disabled = normalizeAutomationPolicy({
    ...input,
    enabled: false,
    status: 'pending',
    credentialVersion,
    authorizationId: '',
    version: '',
    approvedBy: '',
    approvedAt: '',
    expiresAt: ''
  }, base);
  return {
    ...disabled,
    enabled: true,
    status: 'pending',
    requestedValidityDays: Math.min(Math.max(Number(input.validityDays || DEFAULT_AUTHORIZATION_DAYS), 1), DEFAULT_AUTHORIZATION_DAYS)
  };
}

async function requestTenantAutomationPolicyApproval(identity, input = {}) {
  assertRealIssuanceAllowed();
  const snapshot = await updateBusinessState((store) => {
    const tenantId = identity.tenantId;
    const profile = (store.sellerProfiles || {})[tenantId];
    if (!profile) throw Object.assign(new Error('请先维护销售方主体和税局凭证'), { statusCode: 409, code: 'SELLER_PROFILE_REQUIRED' });
    store.automationApprovals = Array.isArray(store.automationApprovals) ? store.automationApprovals : [];
    const pending = store.automationApprovals.find((item) => item.tenantId === tenantId
      && item.scope === 'tenant_automation_policy'
      && ['pending', 'created', 'sent', 'local'].includes(item.status)
      && Date.parse(item.expiresAt || '') > Date.now());
    if (pending) {
      throw Object.assign(new Error('已有自动模式长期授权等待审批'), {
        statusCode: 409,
        code: 'AUTOMATION_POLICY_APPROVAL_PENDING'
      });
    }
    const approval = {
      id: createId('automation_policy_approval'),
      tenantId,
      scope: 'tenant_automation_policy',
      token: crypto.randomBytes(32).toString('base64url'),
      status: 'pending',
      channel: 'pending',
      approvalUrl: '',
      messageId: '',
      proposedPolicy: proposedPolicy(input, credentialVersionOf(profile)),
      expiresAt: new Date(Date.now() + Number(config.automationApprovalTtlMs || 24 * 60 * 60 * 1000)).toISOString(),
      requestedBy: identity.accountId,
      requestedAt: nowIso(),
      approvedBy: '',
      approvedAt: '',
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    store.automationApprovals.unshift(approval);
    appendPolicyEvent(store, {
      tenantId,
      authorizationId: approval.id,
      action: 'approval_requested',
      actor: identity.accountId,
      detail: `蓝票=${approval.proposedPolicy.allowBlue};红票=${approval.proposedPolicy.allowRed};日限额=${approval.proposedPolicy.dailyAutoLimitCents}`
    });
    return { approval: { ...approval }, profile: { ...profile } };
  });

  const delivery = await sendAutomationApproval(snapshot.approval, {
    requestNo: `租户自动模式：${snapshot.profile.companyName || snapshot.approval.tenantId}`,
    buyer: { companyName: `蓝票权限 ${snapshot.approval.proposedPolicy.allowBlue ? '开' : '关'} / 红票权限 ${snapshot.approval.proposedPolicy.allowRed ? '开' : '关'}` },
    totalAmount: `日自动上限 ${(snapshot.approval.proposedPolicy.dailyAutoLimitCents / 100).toFixed(2)} 元`
  });
  const updated = await updateBusinessState((store) => {
    const approval = (store.automationApprovals || []).find((item) => item.id === snapshot.approval.id);
    if (!approval) throw Object.assign(new Error('自动模式授权申请不存在'), { statusCode: 404 });
    approval.channel = delivery.channel;
    approval.status = delivery.status === 'sent' ? 'pending' : delivery.status;
    approval.approvalUrl = delivery.approvalUrl || '';
    approval.messageId = delivery.messageId || '';
    approval.note = delivery.note || '';
    approval.updatedAt = nowIso();
    return approval;
  });
  return { approval: updated };
}

function applyTenantAutomationPolicyDecisionInStore(store, approval, decision, operator) {
  if (!['approve', 'reject'].includes(decision)) {
    throw Object.assign(new Error('自动模式授权决定无效'), { statusCode: 400, code: 'AUTOMATION_POLICY_DECISION_INVALID' });
  }
  if (decision === 'approve') assertRealIssuanceAllowed();
  if (!approval || approval.scope !== 'tenant_automation_policy') {
    throw Object.assign(new Error('租户自动模式授权不存在'), { statusCode: 404 });
  }
  if (['approved', 'rejected'].includes(approval.status)) return { approval, policy: (store.tenantSettings || {})[approval.tenantId]?.automationPolicy || null };
  if (Date.parse(approval.expiresAt || '') <= Date.now()) {
    approval.status = 'expired';
    approval.updatedAt = nowIso();
    throw Object.assign(new Error('租户自动模式授权已过期'), { statusCode: 409, code: 'AUTOMATION_POLICY_APPROVAL_EXPIRED' });
  }
  const at = nowIso();
  if (decision === 'reject') {
    approval.status = 'rejected';
    approval.rejectedBy = operator;
    approval.rejectedAt = at;
    approval.updatedAt = at;
    appendPolicyEvent(store, {
      tenantId: approval.tenantId,
      authorizationId: approval.id,
      action: 'approval_rejected',
      actor: operator
    });
    return { approval, policy: (store.tenantSettings || {})[approval.tenantId]?.automationPolicy || null };
  }
  const profile = (store.sellerProfiles || {})[approval.tenantId] || {};
  if (credentialVersionOf(profile) !== approval.proposedPolicy.credentialVersion) {
    approval.status = 'invalidated';
    approval.updatedAt = at;
    throw Object.assign(new Error('税局凭证已变化，本次长期授权自动失效，请重新申请'), {
      statusCode: 409,
      code: 'AUTOMATION_CREDENTIAL_VERSION_CHANGED'
    });
  }
  approval.status = 'approved';
  approval.approvedBy = operator;
  approval.approvedAt = at;
  approval.updatedAt = at;
  const expiresAt = new Date(Date.parse(at)
    + Number(approval.proposedPolicy.requestedValidityDays || DEFAULT_AUTHORIZATION_DAYS) * 24 * 60 * 60 * 1000).toISOString();
  const policy = normalizeAutomationPolicy({
    ...approval.proposedPolicy,
    enabled: true,
    status: 'approved',
    authorizationId: approval.id,
    version: `automation-policy-${Date.now()}`,
    approvedBy: operator,
    approvedAt: at,
    expiresAt,
    revokedAt: ''
  }, {}, { updatedBy: operator });
  store.tenantSettings = store.tenantSettings || {};
  store.tenantSettings[approval.tenantId] = {
    ...(store.tenantSettings[approval.tenantId] || {}),
    automationPolicy: policy,
    updatedBy: operator,
    updatedAt: at
  };
  appendPolicyEvent(store, {
    tenantId: approval.tenantId,
    authorizationId: approval.id,
    action: 'approval_approved',
    actor: operator,
    detail: policy.version
  });
  return { approval, policy };
}

async function decideTenantAutomationPolicyByToken(token, decision, operator) {
  if (!['approve', 'reject'].includes(decision)) {
    throw Object.assign(new Error('自动模式授权决定无效'), { statusCode: 400, code: 'AUTOMATION_POLICY_DECISION_INVALID' });
  }
  if (decision === 'approve') assertRealIssuanceAllowed();
  return updateBusinessState((store) => {
    const approval = (store.automationApprovals || []).find((item) => item.token === token
      && item.scope === 'tenant_automation_policy');
    return applyTenantAutomationPolicyDecisionInStore(store, approval, decision, operator);
  });
}

async function revokeTenantAutomationPolicy(identity, input = {}) {
  return updateBusinessState((store) => {
    const settings = (store.tenantSettings || {})[identity.tenantId] || {};
    const current = settings.automationPolicy || defaultAutomationPolicy();
    const at = nowIso();
    const policy = {
      ...current,
      enabled: false,
      status: 'revoked',
      revokedAt: at,
      revokedBy: identity.accountId,
      revokeReason: cleanText(input.reason || 'tenant_revoked', 500),
      updatedAt: at,
      updatedBy: identity.accountId
    };
    store.tenantSettings = store.tenantSettings || {};
    store.tenantSettings[identity.tenantId] = { ...settings, automationPolicy: policy, updatedAt: at, updatedBy: identity.accountId };
    appendPolicyEvent(store, {
      tenantId: identity.tenantId,
      authorizationId: current.authorizationId,
      action: 'authorization_revoked',
      actor: identity.accountId,
      detail: policy.revokeReason
    });
    return { policy };
  });
}

async function getPendingTenantAutomationPolicyApproval(identity) {
  const store = await readBusinessState();
  const approval = (store.automationApprovals || []).find((item) => item.tenantId === identity.tenantId
    && item.scope === 'tenant_automation_policy'
    && ['pending', 'created', 'sent', 'local'].includes(item.status));
  return { approval: approval || null };
}

module.exports = {
  applyTenantAutomationPolicyDecisionInStore,
  decideTenantAutomationPolicyByToken,
  getPendingTenantAutomationPolicyApproval,
  requestTenantAutomationPolicyApproval,
  revokeTenantAutomationPolicy
};
