const config = require('./config');
const {
  attachBlockingReasons,
  blockingReasonsFromChecks
} = require('./blocking-reason-service');

const AGENT_TRANSITIONS = {
  vm_assigned: ['waiting_tax_auth', 'failed', 'manual_required'],
  waiting_tax_auth: ['waiting_tax_auth', 'creating_confirmation', 'filling', 'failed', 'manual_required'],
  creating_confirmation: ['creating_confirmation', 'waiting_counterparty', 'confirmed', 'failed', 'manual_required'],
  waiting_counterparty: ['waiting_counterparty', 'confirmed', 'failed', 'manual_required'],
  confirmed: ['filling', 'failed', 'manual_required'],
  filling: ['filling', 'precheck_waiting_confirm', 'precheck_completed', 'failed', 'manual_required'],
  precheck_waiting_confirm: ['precheck_waiting_confirm', 'failed', 'manual_required'],
  precheck_completed: [],
  owner_rejected: [],
  submitting: ['submitting', 'issued', 'failed', 'manual_required']
};

const RULESET = {
  requestStart: [
    '申请状态必须是 ready_to_issue 或 issue_failed',
    '购买方名称和税号必须完整',
    '销售方名称和税号必须完整',
    '购买方必须经过企业查询或 OCR 确认',
    '商品明细不能为空',
    '提交检查不能存在 blocked 项'
  ],
  agent: [
    '只能按状态机推进任务',
    '税务局验证通过前不能进入 filling',
    '提交前预检必须上传截图',
    '提交前字段比对必须通过'
  ],
  finalSubmit: [
    '开票员只能在 precheck_waiting_confirm 放行',
    '放行前必须有税务局验证、字段比对和预检截图',
    '成功回写前必须有开票员最终确认',
    '成功回写前必须开启 RPA_MODE=real_submit 和 REAL_TAX_SUBMIT_ENABLED=1'
  ],
  transitions: AGENT_TRANSITIONS
};

function fail(message, code, statusCode = 409) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  throw attachBlockingReasons(error);
}

function validateRequestForAutomation(request = {}) {
  const blocked = (request.submissionChecks || []).filter((check) => check.status === 'blocked');
  if (blocked.length) {
    const error = new Error(`申请仍有阻断项：${blocked.map((check) => check.title || check.key).join('、')}`);
    error.code = 'AUTOMATION_REQUEST_BLOCKED';
    error.statusCode = 409;
    throw attachBlockingReasons(error, blockingReasonsFromChecks(blocked, 'submission'));
  }
  if (blocked.length) {
    fail(`申请仍有阻断项：${blocked.map((check) => check.title || check.key).join('、')}`, 'AUTOMATION_REQUEST_BLOCKED');
  }
  if (!request.buyer || !request.buyer.companyName || !request.buyer.taxNumber) {
    fail('购买方名称和税号未完整，不能自动开票', 'AUTOMATION_BUYER_INCOMPLETE');
  }
  if (!request.seller || !request.seller.companyName || !request.seller.taxNumber) {
    fail('销售方名称和税号未完整，不能自动开票', 'AUTOMATION_SELLER_INCOMPLETE');
  }
  if (!request.buyerMeta || request.buyerMeta.verified !== true) {
    fail('购买方未经过企业查询或 OCR 确认，不能自动开票', 'AUTOMATION_BUYER_UNVERIFIED');
  }
  if (!Array.isArray(request.items) || !request.items.length) {
    fail('商品明细为空，不能自动开票', 'AUTOMATION_ITEMS_EMPTY');
  }
}

function validateTaxPortalLoginForAutomation(source = {}) {
  const taxPortalLogin = source.taxPortalLogin || {};
  if (!taxPortalLogin.account || !taxPortalLogin.portalUrl || taxPortalLogin.hasPassword !== true) {
    fail('企业身份证缺少税局账号、入口 URL 或登录密码，不能启动全自动税局登录', 'AUTOMATION_TAX_LOGIN_CONFIG_MISSING');
  }
}

function validatePayloadForAutomation(payload = {}) {
  validateTaxPortalLoginForAutomation(payload);
  const missing = (payload.automationFields || []).filter((field) => field.required && !String(field.value || '').trim());
  if (missing.length) {
    fail(`自动化字段缺失：${missing.map((field) => field.label).join('、')}`, 'AUTOMATION_FIELDS_MISSING');
  }
}

function assertAgentTransition(job, nextStatus) {
  const allowed = AGENT_TRANSITIONS[job.status] || [];
  if (!allowed.includes(nextStatus)) {
    fail(`自动化状态不能从 ${job.status} 变更为 ${nextStatus}`, 'AUTOMATION_BAD_TRANSITION');
  }
}

function assertCanFill(job, input = {}) {
  if (!job.taxAuthPassed && input.taxAuthPassed !== true) {
    fail('税务局验证通过前不能录入开票字段', 'TAX_AUTH_REQUIRED');
  }
}

function assertCanPrecheck(input = {}) {
  if (!input.evidenceFileId) {
    fail('提交前预检必须上传中央证据文件', 'PRECHECK_EVIDENCE_REQUIRED');
  }
  if (input.fieldComparisonPassed !== true) {
    fail('提交前字段比对未通过，不能等待放行', 'FIELD_COMPARISON_REQUIRED');
  }
}

function assertCanConfirmSubmit(job) {
  if (!job.taxAuthPassed) fail('税务局验证未通过，不能放行提交', 'TAX_AUTH_REQUIRED');
  if (job.fieldComparisonPassed !== true) fail('字段比对未通过，不能放行提交', 'FIELD_COMPARISON_REQUIRED');
  if (!job.precheckEvidenceFileId) fail('缺少提交前中央证据，不能放行提交', 'PRECHECK_EVIDENCE_REQUIRED');
}

function assertCanCompleteSuccess(job) {
  if (!job.finalSubmitConfirmedAt) fail('缺少开票员最终提交确认，不能回写开票成功', 'FINAL_CONFIRM_REQUIRED');
  if (config.rpaMode !== 'real_submit') fail('RPA_MODE 不是 real_submit，不能回写真实自动开票成功', 'RPA_MODE_NOT_REAL_SUBMIT');
  if (!config.realTaxSubmitEnabled) fail('REAL_TAX_SUBMIT_ENABLED 未开启，不能回写真实自动开票成功', 'REAL_TAX_SUBMIT_DISABLED');
}

function assertValidIssueResult(input = {}) {
  if (!String(input.submitPermitId || '').trim()
    || !String(input.formalInvoiceNumber || '').trim()
    || !Array.isArray(input.formalInvoiceFileIds)
    || !input.formalInvoiceFileIds.length
    || !String(input.resultEvidenceFileId || '').trim()) {
    fail('真实开票成功回写必须包含提交许可、正式票号、正式文件和结果证据', 'ISSUER_PROVIDER_INVALID_RESPONSE');
  }
}

module.exports = {
  assertAgentTransition,
  assertCanCompleteSuccess,
  assertCanConfirmSubmit,
  assertCanFill,
  assertCanPrecheck,
  assertValidIssueResult,
  getAutomationRules: () => RULESET,
  validatePayloadForAutomation,
  validateTaxPortalLoginForAutomation,
  validateRequestForAutomation
};
