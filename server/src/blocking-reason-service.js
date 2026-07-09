'use strict';

function text(value) {
  return String(value || '').trim();
}

function ownerFromCheck(check = {}) {
  if (check.owner === 'accountant' || check.severity === 'accountant_review') return 'accountant';
  if (check.owner === 'system') return 'system';
  if (check.category === 'materials' || check.category === 'identity' || check.ackRequired) return 'boss';
  return check.status === 'blocked' || check.blocking ? 'boss' : 'issuer';
}

function actionForOwner(owner) {
  return {
    boss: '补充或确认经营事实',
    accountant: '会计复核税务判断',
    issuer: '开票员处理税局录入',
    system: '检查系统配置或服务状态'
  }[owner] || '人工处理';
}

function reasonFromCheck(check = {}) {
  return text(check.detail || check.message || check.title || check.label || check.key);
}

function reasonFromError(error = {}) {
  const code = text(error.code);
  const owner = ({
    COMPLIANCE_REVIEW_REQUIRED: 'accountant',
    COMPLIANCE_BLOCKED: 'boss',
    AUTOMATION_REQUEST_BLOCKED: 'boss',
    AUTOMATION_BUYER_INCOMPLETE: 'boss',
    AUTOMATION_BUYER_UNVERIFIED: 'boss',
    AUTOMATION_SELLER_INCOMPLETE: 'issuer',
    AUTOMATION_TAX_LOGIN_CONFIG_MISSING: 'system',
    AUTOMATION_ITEMS_EMPTY: 'boss',
    AUTOMATION_FIELDS_MISSING: 'issuer',
    TAX_AUTH_REQUIRED: 'issuer',
    FIELD_COMPARISON_REQUIRED: 'issuer',
    PRECHECK_SCREENSHOT_REQUIRED: 'issuer',
    PRECHECK_EVIDENCE_REQUIRED: 'issuer',
    FINAL_CONFIRM_REQUIRED: 'issuer',
    RPA_MODE_NOT_REAL_SUBMIT: 'system',
    REAL_TAX_SUBMIT_DISABLED: 'system',
    ISSUER_PROVIDER_INVALID_RESPONSE: 'system',
    ISSUER_STATUS_NOT_READY: 'issuer',
    AUTOMATION_STATUS_NOT_READY: 'issuer'
  })[code] || 'system';
  return {
    owner,
    action: actionForOwner(owner),
    reason: text(error.message) || code || '当前任务不能自动开票',
    code,
    fieldPaths: [],
    source: 'error'
  };
}

function blockingReasonFromCheck(check = {}, source = 'compliance') {
  const owner = ownerFromCheck(check);
  return {
    owner,
    action: actionForOwner(owner),
    reason: reasonFromCheck(check),
    code: text(check.code || check.ruleId || check.key),
    fieldPaths: Array.isArray(check.fieldPaths) ? check.fieldPaths.map(String) : [],
    source
  };
}

function blockingReasonsFromChecks(checks = [], source = 'compliance') {
  return (Array.isArray(checks) ? checks : [])
    .filter((check) => check && check.status !== 'passed')
    .map((check) => blockingReasonFromCheck(check, source))
    .filter((item) => item.reason || item.code);
}

function attachBlockingReasons(error, reasons) {
  const next = Array.isArray(reasons) && reasons.length ? reasons : [reasonFromError(error)];
  error.blockingReasons = next;
  return error;
}

module.exports = {
  attachBlockingReasons,
  blockingReasonFromCheck,
  blockingReasonsFromChecks,
  reasonFromError
};
