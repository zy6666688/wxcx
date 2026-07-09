'use strict';

const crypto = require('node:crypto');
const {
  buildScenarioCoverage,
  defaultComplianceCatalog,
  evaluateCompliance,
  normalizeComplianceCatalog,
  validateComplianceCatalog
} = require('../../utils/compliance-rules');
const { buildInvoiceSchema } = require('../../utils/invoice-schema');
const {
  DEFAULT_TAX_POLICY_RULES,
  TAX_POLICY_VERSION,
  normalizeTaxPolicyRules
} = require('../../utils/tax-policy-rules');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const {
  attachBlockingReasons,
  blockingReasonsFromChecks
} = require('./blocking-reason-service');
const { assertRealIssuanceAllowed } = require('./product-mode');
const { appendAuditEventInStore } = require('./audit-event-service');
const {
  loadLaunchApprovals,
  requiredTaxPolicyRuleContractSha256,
  taxPolicyRuleContractSha256
} = require('./launch-approval-service');

const DEFAULT_COMPLIANCE_KEY = 'default';
const ISSUER_COMPLIANCE_AGENT_RULE_VERSION = 'cn-js-suzhou-invoice-2026-01';
const REQUIRED_TAX_POLICY_BASELINE_RULE_ID = 'small-scale-real-estate-lease-2026';

function ensureComplianceCatalog(store) {
  store.complianceRules = store.complianceRules && typeof store.complianceRules === 'object'
    ? store.complianceRules
    : {};
  store.complianceRules[DEFAULT_COMPLIANCE_KEY] = normalizeComplianceCatalog(
    store.complianceRules[DEFAULT_COMPLIANCE_KEY] || defaultComplianceCatalog()
  );
  return store.complianceRules[DEFAULT_COMPLIANCE_KEY];
}

function getComplianceCatalogFromStore(store) {
  return ensureComplianceCatalog(store);
}

function validateRequiredTaxPolicyBaseline(catalog = {}, options = {}) {
  const errors = [];
  const rules = Array.isArray(catalog.taxPolicyRules) ? catalog.taxPolicyRules : [];
  const matches = rules.filter((rule) => String(rule && rule.id || '').trim() === REQUIRED_TAX_POLICY_BASELINE_RULE_ID);
  if (matches.length !== 1) {
    errors.push(`${REQUIRED_TAX_POLICY_BASELINE_RULE_ID} 必须且只能存在一条`);
    return { ok: false, errors, rule: null };
  }

  const rule = matches[0];
  if (rule.enabled === false) errors.push(`${REQUIRED_TAX_POLICY_BASELINE_RULE_ID} 必须启用`);
  if (String(rule.version || '').trim() !== TAX_POLICY_VERSION) {
    errors.push(`${REQUIRED_TAX_POLICY_BASELINE_RULE_ID} 版本必须为 ${TAX_POLICY_VERSION}`);
  }
  if (String(rule.taxpayerType || '').trim() !== 'small_scale') {
    errors.push(`${REQUIRED_TAX_POLICY_BASELINE_RULE_ID} 纳税人类型必须为 small_scale`);
  }
  if (String(rule.taxMethod || '').trim() !== 'simple') {
    errors.push(`${REQUIRED_TAX_POLICY_BASELINE_RULE_ID} 计税方式必须为 simple`);
  }
  if (String(rule.businessScenario || '').trim() !== 'real_estate_lease') {
    errors.push(`${REQUIRED_TAX_POLICY_BASELINE_RULE_ID} 业务场景必须为 real_estate_lease`);
  }
  if (String(rule.defaultTaxRate || '').trim() !== '3%') {
    errors.push(`${REQUIRED_TAX_POLICY_BASELINE_RULE_ID} 默认税率必须为 3%`);
  }
  const allowedTaxRates = Array.isArray(rule.allowedTaxRates)
    ? rule.allowedTaxRates.map((rate) => String(rate || '').trim()).filter(Boolean)
    : [];
  if (allowedTaxRates.length !== 1 || allowedTaxRates[0] !== '3%') {
    errors.push(`${REQUIRED_TAX_POLICY_BASELINE_RULE_ID} 允许税率只能为 3%`);
  }
  if (rule.requiresIssuerConfirmation !== true) {
    errors.push(`${REQUIRED_TAX_POLICY_BASELINE_RULE_ID} 必须保留销售方确认`);
  }
  const expectedVerificationStatus = String(options.expectedVerificationStatus
    || (options.requireConflict === false ? '' : 'conflict')).trim();
  if (expectedVerificationStatus
    && String(rule.verificationStatus || '').trim() !== expectedVerificationStatus) {
    errors.push(expectedVerificationStatus === 'conflict'
      ? `${REQUIRED_TAX_POLICY_BASELINE_RULE_ID} 签字前必须保持 conflict`
      : `${REQUIRED_TAX_POLICY_BASELINE_RULE_ID} verificationStatus 必须为 ${expectedVerificationStatus}`);
  } else if (!expectedVerificationStatus
    && !['conflict', 'verified'].includes(String(rule.verificationStatus || '').trim())) {
    errors.push(`${REQUIRED_TAX_POLICY_BASELINE_RULE_ID} verificationStatus 只能为 conflict 或 verified`);
  }
  return { ok: errors.length === 0, errors, rule };
}

function validateTaxPolicyActivationAudit(store = {}, approval = {}) {
  const statement = approval.signedStatement || {};
  const events = (Array.isArray(store.auditEvents) ? store.auditEvents : []).filter((event) => (
    event.action === 'tax_policy_baseline.activate'
    && event.targetId === REQUIRED_TAX_POLICY_BASELINE_RULE_ID
  ));
  const expected = {
    policyVersion: TAX_POLICY_VERSION,
    ruleId: REQUIRED_TAX_POLICY_BASELINE_RULE_ID,
    ruleContractSha256: requiredTaxPolicyRuleContractSha256(),
    approvalStatementSha256: String(approval.actualDocumentSha256 || ''),
    attestedContentSha256: String(statement.attestedContentSha256 || ''),
    signedApprovalSha256: String(statement.signedApprovalSha256 || ''),
    approvedBy: String(statement.approvedBy || ''),
    approvedAt: String(statement.approvedAt || '')
  };
  const event = events[0] || null;
  const metadata = event?.metadata || {};
  const mismatchedFields = Object.entries(expected)
    .filter(([key, value]) => !value || String(metadata[key] || '') !== value)
    .map(([key]) => key);
  if (event && String(event.actorRole || '') !== 'platform_release_manager') mismatchedFields.push('actorRole');
  if (event && String(event.targetType || '') !== 'tax_policy_rule') mismatchedFields.push('targetType');
  if (event && String(event.reason || '') !== String(approval.reference || '')) mismatchedFields.push('reference');
  return {
    ok: approval.valid === true && events.length === 1 && mismatchedFields.length === 0,
    eventCount: events.length,
    mismatchedFields: [...new Set(mismatchedFields)],
    expected,
    event
  };
}

function evaluateRequestComplianceInStore(store, request) {
  return evaluateCompliance(request, getComplianceCatalogFromStore(store));
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function complianceSnapshotHash(evaluation) {
  return crypto.createHash('sha256').update(stableJson(evaluation || {})).digest('hex');
}

function issuerComplianceAgentSnapshotHash(request, evaluation) {
  const snapshot = {
    invoiceType: request && request.invoiceType,
    buyer: request && request.buyer,
    buyerMeta: request && request.buyerMeta,
    seller: request && request.seller,
    items: request && request.items,
    totalAmount: request && request.totalAmount,
    businessScenario: request && request.businessScenario,
    businessTag: request && request.businessTag,
    scenarioFields: request && request.scenarioFields,
    sellerTaxpayerType: request && request.sellerTaxpayerType,
    taxMethod: request && request.taxMethod,
    taxPolicyVersion: request && request.taxPolicyVersion,
    taxPolicySource: request && request.taxPolicySource,
    taxRateOverrideReason: request && request.taxRateOverrideReason,
    evaluation
  };
  return crypto.createHash('sha256').update(stableJson(snapshot)).digest('hex');
}

function sourceIdsFromChecks(checks = []) {
  return Array.from(new Set(checks.flatMap((check) => check.sourceIds || []))).sort();
}

function buildIssuerComplianceAgentVerdict(request, evaluation) {
  const snapshotHash = issuerComplianceAgentSnapshotHash(request, evaluation);
  const failed = (evaluation.checks || []).filter((check) => check.status !== 'passed');
  const blocking = failed.filter((check) => check.severity === 'blocking');
  const review = failed.filter((check) => check.severity === 'accountant_review');
  const approved = request && request.complianceReview
    && request.complianceReview.status === 'approved'
    && request.complianceReview.snapshotHash === complianceSnapshotHash(evaluation);
  let status = 'passed';
  let reasons = [];
  if (blocking.length) {
    status = 'blocked';
    reasons = blocking;
  } else if (review.length && !approved) {
    status = 'accountant_review_required';
    reasons = review;
  }
  return {
    status,
    ruleVersion: ISSUER_COMPLIANCE_AGENT_RULE_VERSION,
    complianceRuleVersion: evaluation.ruleVersion,
    snapshotHash,
    blockingReasons: blockingReasonsFromChecks(reasons, 'compliance'),
    checks: failed,
    sourceIds: sourceIdsFromChecks(evaluation.checks),
    reviewedAt: new Date().toISOString()
  };
}

function evaluateIssuerComplianceAgentInStore(store, request) {
  const evaluation = evaluateRequestComplianceInStore(store, request);
  return {
    evaluation,
    agentVerdict: buildIssuerComplianceAgentVerdict(request, evaluation)
  };
}

function assertIssuerComplianceAgentFresh(job, agentVerdict) {
  if (!job || !job.complianceAgentSnapshotHash) return;
  if (job.complianceAgentSnapshotHash === agentVerdict.snapshotHash) return;
  const error = new Error('开票申请已变化，请重新进行开票员准则审核');
  error.statusCode = 409;
  error.code = 'COMPLIANCE_AGENT_SNAPSHOT_CHANGED';
  error.details = agentVerdict.checks;
  throw attachBlockingReasons(error, [{
    owner: 'accountant',
    code: error.code,
    message: error.message
  }]);
}

function invalidateComplianceReview(request, reason = '') {
  if (!request || !request.complianceReview || request.complianceReview.status !== 'approved') return;
  request.complianceReview = {
    ...request.complianceReview,
    status: 'invalidated',
    invalidatedAt: new Date().toISOString(),
    invalidationReason: String(reason || '开票申请已变更').trim()
  };
}

function assertRequestCanIssueInStore(store, request, options = {}) {
  assertRealIssuanceAllowed(request);
  if (request && request.sourceChannel === 'red_letter') {
    const lifecycle = (store.invoiceLifecycleActions || []).find((item) => (
      item.invoiceRequestId === request.id && item.actionType === 'red_letter'
    ));
    if ((!lifecycle || !['confirmed', 'submitting', 'issued'].includes(lifecycle.status)) && options.allowRedConfirmationPending !== true) {
      const error = new Error(lifecycle ? '红字确认流程尚未完成，不能开具负数发票' : '红字申请缺少确认处理单，必须人工补录后再继续');
      error.statusCode = 409;
      error.code = lifecycle ? 'RED_CONFIRMATION_REQUIRED' : 'RED_LIFECYCLE_REQUIRED';
      throw attachBlockingReasons(error, [{ owner: 'accountant', code: error.code, message: error.message }]);
    }
  }
  const evaluation = evaluateRequestComplianceInStore(store, request);
  request.complianceSnapshot = evaluation;
  const hash = complianceSnapshotHash(evaluation);
  const agentVerdict = buildIssuerComplianceAgentVerdict(request, evaluation);
  request.complianceAgentVerdict = agentVerdict;
  if (evaluation.blockingCount > 0) {
    const error = new Error('开票合规评估存在阻断项，不能开票');
    error.statusCode = 400;
    error.code = 'COMPLIANCE_BLOCKED';
    error.details = evaluation.checks.filter((check) => check.status !== 'passed' && check.severity === 'blocking');
    throw attachBlockingReasons(error, blockingReasonsFromChecks(error.details, 'compliance'));
  }
  if (evaluation.accountantReviewCount > 0) {
    const review = request.complianceReview || {};
    if (review.status !== 'approved' || review.snapshotHash !== hash) {
      const error = new Error('开票合规评估需要会计确认后才能开票');
      error.statusCode = 409;
      error.code = 'COMPLIANCE_REVIEW_REQUIRED';
      error.details = evaluation.checks.filter((check) => check.status !== 'passed' && check.severity === 'accountant_review');
      throw attachBlockingReasons(error, blockingReasonsFromChecks(error.details, 'compliance'));
    }
  }
  return { evaluation, snapshotHash: hash, agentVerdict };
}

async function getComplianceRules() {
  const store = await readBusinessState();
  return getComplianceCatalogFromStore(store);
}

async function getComplianceScenarioCoverage() {
  return {
    generatedAt: new Date().toISOString(),
    scenarios: buildScenarioCoverage()
  };
}

function reviewCategory(check = {}) {
  const text = [
    check.ruleId,
    check.key,
    check.category,
    ...(check.fieldPaths || [])
  ].join(' ').toLowerCase();
  if (text.includes('treatment')) return 'tax_treatment';
  if (text.includes('classification')) return 'tax_classification';
  if (text.includes('subject')) return 'account_subject';
  if (text.includes('scenario') || text.includes('evidence')) return 'special_scenario';
  return 'tax_rate';
}

function reviewStatusOf(request, evaluation) {
  const review = request.complianceReview || {};
  const hash = complianceSnapshotHash(evaluation);
  if (review.status === 'approved' && review.snapshotHash === hash) return 'approved';
  if (review.status === 'invalidated' || (review.status === 'approved' && review.snapshotHash !== hash)) return 'invalidated';
  return evaluation.accountantReviewCount > 0 ? 'pending' : 'none';
}

function buildReviewItem(request, evaluation, reviewStatus) {
  const reviewChecks = (evaluation.checks || []).filter((check) => (
    check.status !== 'passed' && check.severity === 'accountant_review'
  ));
  const reviewGroups = {};
  reviewChecks.forEach((check) => {
    const category = reviewCategory(check);
    reviewGroups[category] = reviewGroups[category] || [];
    reviewGroups[category].push(check);
  });
  return {
    requestId: request.id,
    requestNo: request.requestNo,
    tenantId: request.tenantId,
    status: request.status,
    reviewStatus,
    buyerName: request.buyer && request.buyer.companyName || '',
    totalAmount: request.totalAmount || '',
    updatedAt: request.updatedAt || request.createdAt || '',
    complianceEvaluation: evaluation,
    complianceReview: request.complianceReview || null,
    reviewGroups,
    blockingReasons: blockingReasonsFromChecks(reviewChecks, 'compliance')
  };
}

async function listComplianceReviews(filters = {}, identity = {}) {
  const store = await readBusinessState();
  const wantedStatus = String(filters.status || 'pending').trim();
  const wantedCategory = String(filters.category || '').trim();
  const tenantId = String(filters.tenantId || '').trim();
  const query = String(filters.q || '').trim().toLowerCase();
  const summary = { pendingCount: 0, approvedCount: 0, invalidatedCount: 0 };
  const reviews = [];

  (store.invoiceRequests || []).forEach((request) => {
    if (!identity.allTenants && identity.tenantId && request.tenantId !== identity.tenantId) return;
    if (tenantId && request.tenantId !== tenantId) return;
    if (query) {
      const haystack = [request.requestNo, request.buyer?.companyName, request.buyer?.taxNumber].join(' ').toLowerCase();
      if (!haystack.includes(query)) return;
    }
    const evaluation = evaluateRequestComplianceInStore(store, request);
    const reviewStatus = reviewStatusOf(request, evaluation);
    if (summary[`${reviewStatus}Count`] !== undefined) summary[`${reviewStatus}Count`] += 1;
    if (reviewStatus === 'none') return;
    const item = buildReviewItem(request, evaluation, reviewStatus);
    if (wantedCategory && !item.reviewGroups[wantedCategory]) return;
    if (wantedStatus !== 'all' && reviewStatus !== wantedStatus) return;
    reviews.push(item);
  });

  return { reviews, summary };
}

async function validateComplianceRules(input = {}) {
  const result = validateComplianceCatalog(input.catalog || input);
  const baseline = validateRequiredTaxPolicyBaseline(result.catalog);
  const errors = [...result.errors, ...baseline.errors];
  if (errors.length) {
    return { ok: false, errors };
  }
  return { ok: true, catalog: result.catalog };
}

async function importComplianceRules(input = {}, identity = {}) {
  return updateBusinessState((store) => {
    const currentBaselineStatus = getComplianceCatalogFromStore(store).taxPolicyRules
      .find((rule) => rule.id === REQUIRED_TAX_POLICY_BASELINE_RULE_ID)?.verificationStatus === 'verified'
      ? 'verified'
      : 'conflict';
    const catalog = normalizeComplianceCatalog({
      ...(input.catalog || input),
      updatedAt: new Date().toISOString(),
      updatedBy: input.operator || identity.displayName || identity.accountId || 'issuer'
    });
    const result = validateComplianceCatalog(catalog);
    const baseline = validateRequiredTaxPolicyBaseline(result.catalog, {
      expectedVerificationStatus: currentBaselineStatus
    });
    const errors = [...result.errors, ...baseline.errors];
    if (errors.length) {
      throw Object.assign(new Error(errors.join('；')), {
        statusCode: 400,
        code: 'COMPLIANCE_RULE_INVALID'
      });
    }
    store.complianceRules = store.complianceRules && typeof store.complianceRules === 'object'
      ? store.complianceRules
      : {};
    store.complianceRules[DEFAULT_COMPLIANCE_KEY] = catalog;
    return catalog;
  });
}

async function activateRequiredTaxPolicyBaseline(identity = {}) {
  return updateBusinessState((store) => {
    const approvals = loadLaunchApprovals(['tax_policy_baseline']);
    const approval = approvals.approvals.find((item) => item.id === 'tax_policy_baseline' && item.valid === true);
    if (!approval) {
      throw Object.assign(new Error('税务政策基线签字证据未通过完整性校验'), {
        statusCode: 409,
        code: 'TAX_POLICY_BASELINE_APPROVAL_REQUIRED'
      });
    }
    const statement = approval.signedStatement || {};
    if (String(statement.approvedBy || '').trim() === String(identity.accountId || '').trim()) {
      throw Object.assign(new Error('税务政策签字人不能激活自己的审批'), {
        statusCode: 403,
        code: 'TAX_POLICY_BASELINE_SELF_ACTIVATION_FORBIDDEN'
      });
    }

    const complianceCatalog = getComplianceCatalogFromStore(store);
    store.taxPolicyRules = store.taxPolicyRules && typeof store.taxPolicyRules === 'object'
      ? store.taxPolicyRules
      : {};
    const runtimeEnvelope = store.taxPolicyRules[DEFAULT_COMPLIANCE_KEY] || {
      rules: normalizeTaxPolicyRules(DEFAULT_TAX_POLICY_RULES),
      updatedAt: '',
      updatedBy: ''
    };
    const complianceRule = complianceCatalog.taxPolicyRules.find((rule) => rule.id === REQUIRED_TAX_POLICY_BASELINE_RULE_ID);
    const runtimeRules = normalizeTaxPolicyRules(
      Array.isArray(runtimeEnvelope) ? runtimeEnvelope : (runtimeEnvelope.rules || DEFAULT_TAX_POLICY_RULES)
    );
    const runtimeRule = runtimeRules.find((rule) => rule.id === REQUIRED_TAX_POLICY_BASELINE_RULE_ID);
    const expectedContractSha256 = requiredTaxPolicyRuleContractSha256();
    if (!complianceRule || !runtimeRule
      || taxPolicyRuleContractSha256(complianceRule) !== expectedContractSha256
      || taxPolicyRuleContractSha256(runtimeRule) !== expectedContractSha256) {
      throw Object.assign(new Error('运行规则与签字的税务政策合同不一致'), {
        statusCode: 409,
        code: 'TAX_POLICY_BASELINE_CONTRACT_CHANGED'
      });
    }
    const currentStatuses = [complianceRule.verificationStatus, runtimeRule.verificationStatus];
    if (currentStatuses.some((status) => !['conflict', 'verified'].includes(String(status || '').trim()))) {
      throw Object.assign(new Error('税务政策基线状态非法'), {
        statusCode: 409,
        code: 'TAX_POLICY_BASELINE_STATUS_INVALID'
      });
    }
    const approvalSha256 = approval.actualDocumentSha256;
    const existingBinding = validateTaxPolicyActivationAudit(store, approval);
    if (currentStatuses.every((status) => status === 'verified')) {
      if (existingBinding.ok) return { activated: true, idempotent: true, approvalSha256 };
      throw Object.assign(new Error('税务政策已激活，但当前签字哈希与审计记录不匹配'), {
        statusCode: 409,
        code: 'TAX_POLICY_BASELINE_APPROVAL_CHANGED'
      });
    }
    if (currentStatuses.some((status) => status === 'verified')) {
      throw Object.assign(new Error('合规规则与运行时规则状态不一致'), {
        statusCode: 409,
        code: 'TAX_POLICY_BASELINE_STATE_DIVERGED'
      });
    }
    if (existingBinding.eventCount > 0) {
      throw Object.assign(new Error('Tax policy activation audit already exists and cannot be duplicated'), {
        statusCode: 409,
        code: 'TAX_POLICY_BASELINE_APPROVAL_CHANGED'
      });
    }

    complianceRule.verificationStatus = 'verified';
    complianceRule.conflictMessage = '';
    runtimeRule.verificationStatus = 'verified';
    runtimeRule.conflictMessage = '';
    const now = new Date().toISOString();
    complianceCatalog.updatedAt = now;
    complianceCatalog.updatedBy = identity.accountId || 'platform_release_manager';
    store.taxPolicyRules[DEFAULT_COMPLIANCE_KEY] = {
      ...(Array.isArray(runtimeEnvelope) ? {} : runtimeEnvelope),
      rules: runtimeRules,
      updatedAt: now,
      updatedBy: identity.accountId || 'platform_release_manager'
    };
    appendAuditEventInStore(store, {
      tenantId: identity.tenantId || 'platform',
      accountId: identity.accountId,
      actorRole: (identity.roles || [])[0] || 'platform_release_manager',
      action: 'tax_policy_baseline.activate',
      targetType: 'tax_policy_rule',
      targetId: REQUIRED_TAX_POLICY_BASELINE_RULE_ID,
      reason: approval.reference,
      metadata: {
        policyVersion: TAX_POLICY_VERSION,
        ruleId: REQUIRED_TAX_POLICY_BASELINE_RULE_ID,
        ruleContractSha256: expectedContractSha256,
        approvalSha256,
        approvalStatementSha256: approvalSha256,
        attestedContentSha256: statement.attestedContentSha256,
        signedApprovalSha256: statement.signedApprovalSha256,
        approvedBy: statement.approvedBy,
        approvedAt: statement.approvedAt
      }
    });
    return { activated: true, idempotent: false, approvalSha256 };
  });
}

async function evaluateRequestCompliance(requestId, identity = {}) {
  const store = await readBusinessState();
  const request = (store.invoiceRequests || []).find((item) => item.id === requestId);
  if (!request || (!identity.allTenants && identity.tenantId && request.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  }
  return {
    requestId,
    complianceEvaluation: evaluateRequestComplianceInStore(store, request),
    fieldSchema: buildInvoiceSchema({
      invoiceType: request.invoiceType,
      businessScenario: request.businessScenario
    }),
    complianceReview: request.complianceReview || null
  };
}

async function approveRequestCompliance(requestId, input = {}, identity = {}) {
  return updateBusinessState((store) => {
    const request = (store.invoiceRequests || []).find((item) => item.id === requestId);
    if (!request || (!identity.allTenants && identity.tenantId && request.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    }
    const evaluation = evaluateRequestComplianceInStore(store, request);
    if (evaluation.blockingCount > 0) {
      throw Object.assign(new Error('存在阻断级合规问题，不能会计放行'), {
        statusCode: 400,
        code: 'COMPLIANCE_BLOCKED',
        details: evaluation.checks.filter((check) => check.status !== 'passed' && check.severity === 'blocking'),
        blockingReasons: blockingReasonsFromChecks(
          evaluation.checks.filter((check) => check.status !== 'passed' && check.severity === 'blocking'),
          'compliance'
        )
      });
    }
    const operator = String(input.operator || identity.displayName || identity.accountId || 'issuer').trim();
    request.complianceSnapshot = evaluation;
    request.complianceReview = {
      status: 'approved',
      approvedBy: operator,
      approvedAt: new Date().toISOString(),
      snapshotHash: complianceSnapshotHash(evaluation),
      note: String(input.note || '').trim().slice(0, 500)
    };
    request.updatedAt = new Date().toISOString();
    request.auditTrail = Array.isArray(request.auditTrail) ? request.auditTrail : [];
    request.auditTrail.push({
      id: `audit_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`,
      action: 'compliance_approved',
      operator,
      detail: '会计合规评估已确认',
      createdAt: request.complianceReview.approvedAt
    });
    appendAuditEventInStore(store, {
      tenantId: request.tenantId,
      accountId: identity.accountId,
      actorRole: (identity.roles || [])[0] || 'reviewer',
      action: 'sample_compliance_approved',
      targetType: 'invoice_request',
      targetId: request.id,
      requestId: identity.requestId,
      metadata: {
        sampleRevision: request.sampleRevision || 0,
        snapshotHash: request.sampleSnapshot?.snapshotHash || '',
        complianceSnapshotHash: request.complianceReview.snapshotHash
      }
    });
    return {
      requestId,
      complianceEvaluation: evaluation,
      complianceReview: request.complianceReview
    };
  });
}

module.exports = {
  DEFAULT_COMPLIANCE_KEY,
  ISSUER_COMPLIANCE_AGENT_RULE_VERSION,
  REQUIRED_TAX_POLICY_BASELINE_RULE_ID,
  activateRequiredTaxPolicyBaseline,
  approveRequestCompliance,
  assertRequestCanIssueInStore,
  assertIssuerComplianceAgentFresh,
  buildIssuerComplianceAgentVerdict,
  complianceSnapshotHash,
  ensureComplianceCatalog,
  evaluateIssuerComplianceAgentInStore,
  evaluateRequestCompliance,
  evaluateRequestComplianceInStore,
  getComplianceScenarioCoverage,
  getComplianceCatalogFromStore,
  getComplianceRules,
  importComplianceRules,
  invalidateComplianceReview,
  listComplianceReviews,
  validateRequiredTaxPolicyBaseline,
  validateTaxPolicyActivationAudit,
  validateComplianceRules
};
