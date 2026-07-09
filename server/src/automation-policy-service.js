const crypto = require('node:crypto');
const { moneyToCents, requestDirection } = require('./execution-permit-service');

const PRODUCT_BLUE_LIMIT_CENTS = 1_000_000;
const PRODUCT_RED_LIMIT_CENTS = 500_000;
const PRODUCT_DAILY_LIMIT_CENTS = 10_000_000;
const DEFAULT_AUTHORIZATION_DAYS = 90;

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxLength = 200) {
  return String(value || '').trim().slice(0, maxLength);
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function credentialVersionOf(profile = {}) {
  const login = profile.taxPortalLogin || {};
  return cleanText(login.credentialVersion || profile.credentialVersion, 120) || sha256([
    login.account || '',
    login.portalUrl || '',
    login.passwordCipher || '',
    login.updatedAt || profile.updatedAt || ''
  ].join('|')).slice(0, 32);
}

function defaultAutomationPolicy() {
  return {
    enabled: false,
    status: 'not_authorized',
    authorizationId: '',
    version: '',
    approvedBy: '',
    approvedAt: '',
    expiresAt: '',
    revokedAt: '',
    allowBlue: true,
    allowRed: false,
    singleBlueLimitCents: PRODUCT_BLUE_LIMIT_CENTS,
    singleRedLimitCents: PRODUCT_RED_LIMIT_CENTS,
    dailyAutoLimitCents: PRODUCT_DAILY_LIMIT_CENTS,
    credentialVersion: '',
    capabilityKeys: [],
    regions: ['jiangsu-suzhou']
  };
}

function boundedInteger(value, fallback, maximum, field) {
  const parsed = Number(value === undefined || value === null || value === '' ? fallback : value);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > maximum) {
    throw Object.assign(new Error(`${field} 必须是 0 至 ${maximum} 的整数分金额`), {
      statusCode: 400,
      code: 'AUTOMATION_POLICY_LIMIT_INVALID'
    });
  }
  return parsed;
}

function normalizeAutomationPolicy(input = {}, current = {}, context = {}) {
  const base = { ...defaultAutomationPolicy(), ...current };
  const enabled = input.enabled === undefined ? Boolean(base.enabled) : Boolean(input.enabled);
  const approvedAt = cleanText(input.approvedAt !== undefined ? input.approvedAt : base.approvedAt, 80);
  const expiresAt = cleanText(input.expiresAt !== undefined ? input.expiresAt : base.expiresAt, 80)
    || (enabled && approvedAt
      ? new Date(Date.parse(approvedAt) + DEFAULT_AUTHORIZATION_DAYS * 24 * 60 * 60 * 1000).toISOString()
      : '');
  const policy = {
    ...base,
    enabled,
    status: cleanText(input.status !== undefined ? input.status : base.status, 40) || (enabled ? 'approved' : 'not_authorized'),
    authorizationId: cleanText(input.authorizationId !== undefined ? input.authorizationId : base.authorizationId, 160),
    version: cleanText(input.version !== undefined ? input.version : base.version, 120),
    approvedBy: cleanText(input.approvedBy !== undefined ? input.approvedBy : base.approvedBy, 120),
    approvedAt,
    expiresAt,
    revokedAt: cleanText(input.revokedAt !== undefined ? input.revokedAt : base.revokedAt, 80),
    allowBlue: input.allowBlue === undefined ? Boolean(base.allowBlue) : Boolean(input.allowBlue),
    allowRed: input.allowRed === undefined ? Boolean(base.allowRed) : Boolean(input.allowRed),
    singleBlueLimitCents: boundedInteger(input.singleBlueLimitCents, base.singleBlueLimitCents, PRODUCT_BLUE_LIMIT_CENTS, '蓝票单张上限'),
    singleRedLimitCents: boundedInteger(input.singleRedLimitCents, base.singleRedLimitCents, PRODUCT_RED_LIMIT_CENTS, '红票单张上限'),
    dailyAutoLimitCents: boundedInteger(input.dailyAutoLimitCents, base.dailyAutoLimitCents, PRODUCT_DAILY_LIMIT_CENTS, '租户日自动金额上限'),
    credentialVersion: cleanText(input.credentialVersion !== undefined ? input.credentialVersion : base.credentialVersion, 120),
    capabilityKeys: Array.from(new Set((Array.isArray(input.capabilityKeys) ? input.capabilityKeys : base.capabilityKeys || [])
      .map((item) => cleanText(item, 500)).filter(Boolean))).slice(0, 200),
    regions: Array.from(new Set((Array.isArray(input.regions) ? input.regions : base.regions || ['jiangsu-suzhou'])
      .map((item) => cleanText(item, 80)).filter(Boolean))).slice(0, 20),
    updatedAt: nowIso(),
    updatedBy: cleanText(context.updatedBy, 120)
  };
  if (!enabled) return policy;
  if (policy.status !== 'approved' || !policy.authorizationId || !policy.version
    || !policy.approvedBy || !policy.approvedAt || !policy.expiresAt || !policy.credentialVersion) {
    throw Object.assign(new Error('开启自动模式必须关联已批准的长期授权、版本、审批人、有效期和凭证版本'), {
      statusCode: 409,
      code: 'AUTOMATION_POLICY_APPROVAL_INCOMPLETE'
    });
  }
  if (!Number.isFinite(Date.parse(policy.approvedAt)) || !Number.isFinite(Date.parse(policy.expiresAt))
    || Date.parse(policy.expiresAt) <= Date.parse(policy.approvedAt)
    || Date.parse(policy.expiresAt) > Date.parse(policy.approvedAt) + DEFAULT_AUTHORIZATION_DAYS * 24 * 60 * 60 * 1000) {
    throw Object.assign(new Error('自动授权有效期不正确或超过 90 天'), {
      statusCode: 400,
      code: 'AUTOMATION_POLICY_EXPIRY_INVALID'
    });
  }
  return policy;
}

function requestRegion(request = {}, profile = {}) {
  const explicit = cleanText(
    request.executionDecision && request.executionDecision.region
      || request.capability && request.capability.region
      || request.executionRegion,
    80
  ).toLowerCase();
  if (explicit) return explicit;
  const text = cleanText(profile.taxRegion || profile.address, 300).toLowerCase();
  if ((text.includes('江苏') || text.includes('jiangsu')) && (text.includes('苏州') || text.includes('suzhou'))) return 'jiangsu-suzhou';
  return text;
}

function isOrdinaryDigitalRequest(request = {}) {
  const medium = cleanText(request.invoiceMedium, 40).toLowerCase();
  const kind = cleanText(request.invoiceKind, 40).toLowerCase();
  const scenario = cleanText(request.businessScenario, 80).toLowerCase();
  return medium === 'digital'
    && ['normal', 'ordinary', 'electronic-normal'].includes(kind || 'normal')
    && ['normal', 'ordinary', 'general'].includes(scenario || 'normal');
}

function evaluateStandingAutomationPolicyInStore(store, request) {
  const settings = (store.tenantSettings || {})[request.tenantId] || {};
  const policy = { ...defaultAutomationPolicy(), ...(settings.automationPolicy || {}) };
  const profile = (store.sellerProfiles || {})[request.tenantId] || {};
  const reasonCodes = [];
  const direction = requestDirection(request);
  const amountCents = moneyToCents(request.totalAmount || '0');
  const region = requestRegion(request, profile);
  const capability = request.executionDecision || request.capability || {};
  const capabilityKey = cleanText(capability.capabilityKey || request.capabilityKey, 500);

  if (!policy.enabled || policy.status !== 'approved') reasonCodes.push('AUTOMATION_POLICY_NOT_APPROVED');
  if (!policy.expiresAt || Date.parse(policy.expiresAt) <= Date.now()) reasonCodes.push('AUTOMATION_POLICY_EXPIRED');
  if (policy.revokedAt) reasonCodes.push('AUTOMATION_POLICY_REVOKED');
  if (!policy.credentialVersion || policy.credentialVersion !== credentialVersionOf(profile)) reasonCodes.push('AUTOMATION_CREDENTIAL_VERSION_CHANGED');
  if (!(policy.regions || []).includes(region)) reasonCodes.push('AUTOMATION_REGION_NOT_AUTHORIZED');
  if (region !== 'jiangsu-suzhou') reasonCodes.push('AUTOMATION_REGION_NOT_WHITELISTED');
  if (capability.mode && capability.mode !== 'auto') reasonCodes.push('CAPABILITY_NOT_AUTO');
  if (capability.validationState && !['auto_open', 'automatic_open', '自动开放'].includes(capability.validationState)) {
    reasonCodes.push('CAPABILITY_NOT_AUTO_OPEN');
  }
  if (policy.capabilityKeys && policy.capabilityKeys.length && (!capabilityKey || !policy.capabilityKeys.includes(capabilityKey))) {
    reasonCodes.push('CAPABILITY_SCOPE_NOT_AUTHORIZED');
  }

  if (direction === 'blue') {
    if (!policy.allowBlue) reasonCodes.push('AUTOMATION_BLUE_NOT_AUTHORIZED');
    if (!isOrdinaryDigitalRequest(request)) reasonCodes.push('AUTOMATION_BLUE_SCENARIO_NOT_WHITELISTED');
    if (amountCents > Math.min(Number(policy.singleBlueLimitCents || 0), PRODUCT_BLUE_LIMIT_CENTS)) {
      reasonCodes.push('AUTOMATION_BLUE_AMOUNT_EXCEEDED');
    }
  } else {
    const special = request.special || {};
    const original = (store.invoiceRequests || []).find((item) => item.id === special.originalInvoiceRequestId
      && item.tenantId === request.tenantId);
    const lifecycle = (store.invoiceLifecycleActions || []).find((item) => item.invoiceRequestId === request.id
      && item.actionType === 'red_letter');
    if (!policy.allowRed) reasonCodes.push('AUTOMATION_RED_NOT_AUTHORIZED');
    if (!original || original.status !== 'issued') reasonCodes.push('AUTOMATION_RED_SOURCE_NOT_SYSTEM_ISSUED');
    if (cleanText(special.mode || lifecycle && lifecycle.mode || 'full', 20) !== 'full') reasonCodes.push('AUTOMATION_RED_FULL_ONLY');
    if (lifecycle && lifecycle.confirmationStatus === 'required') reasonCodes.push('AUTOMATION_RED_COUNTERPARTY_CONFIRMATION_REQUIRED');
    if (amountCents > Math.min(Number(policy.singleRedLimitCents || 0), PRODUCT_RED_LIMIT_CENTS)) {
      reasonCodes.push('AUTOMATION_RED_AMOUNT_EXCEEDED');
    }
  }

  return {
    allowed: reasonCodes.length === 0,
    mode: reasonCodes.length ? 'manual' : 'auto',
    reasonCodes: Array.from(new Set(reasonCodes)),
    policy,
    authorizationId: policy.authorizationId || '',
    authorizationVersion: policy.version || '',
    credentialVersion: policy.credentialVersion || '',
    capabilityKey,
    region,
    direction,
    amountCents,
    dailyAutoLimitCents: Math.min(Number(policy.dailyAutoLimitCents || 0), PRODUCT_DAILY_LIMIT_CENTS)
  };
}

function assertStandingAutomationAuthorizedInStore(store, request) {
  const evaluation = evaluateStandingAutomationPolicyInStore(store, request);
  if (!evaluation.allowed) {
    throw Object.assign(new Error('当前申请不满足租户长期自动授权或首批低风险白名单，请转租户人工处理'), {
      statusCode: 409,
      code: 'AUTOMATION_STANDING_AUTHORIZATION_DENIED',
      reasonCodes: evaluation.reasonCodes,
      executionDecision: evaluation
    });
  }
  return evaluation;
}

module.exports = {
  DEFAULT_AUTHORIZATION_DAYS,
  PRODUCT_BLUE_LIMIT_CENTS,
  PRODUCT_DAILY_LIMIT_CENTS,
  PRODUCT_RED_LIMIT_CENTS,
  assertStandingAutomationAuthorizedInStore,
  credentialVersionOf,
  defaultAutomationPolicy,
  evaluateStandingAutomationPolicyInStore,
  normalizeAutomationPolicy
};
