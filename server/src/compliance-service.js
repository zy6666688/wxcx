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
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');

const DEFAULT_COMPLIANCE_KEY = 'default';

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

function invalidateComplianceReview(request, reason = '') {
  if (!request || !request.complianceReview || request.complianceReview.status !== 'approved') return;
  request.complianceReview = {
    ...request.complianceReview,
    status: 'invalidated',
    invalidatedAt: new Date().toISOString(),
    invalidationReason: String(reason || '开票申请已变更').trim()
  };
}

function assertRequestCanIssueInStore(store, request) {
  const evaluation = evaluateRequestComplianceInStore(store, request);
  request.complianceSnapshot = evaluation;
  const hash = complianceSnapshotHash(evaluation);
  if (evaluation.blockingCount > 0) {
    const error = new Error('开票合规评估存在阻断项，不能开票');
    error.statusCode = 400;
    error.code = 'COMPLIANCE_BLOCKED';
    error.details = evaluation.checks.filter((check) => check.status !== 'passed' && check.severity === 'blocking');
    throw error;
  }
  if (evaluation.accountantReviewCount > 0) {
    const review = request.complianceReview || {};
    if (review.status !== 'approved' || review.snapshotHash !== hash) {
      const error = new Error('开票合规评估需要会计确认后才能开票');
      error.statusCode = 409;
      error.code = 'COMPLIANCE_REVIEW_REQUIRED';
      error.details = evaluation.checks.filter((check) => check.status !== 'passed' && check.severity === 'accountant_review');
      throw error;
    }
  }
  return { evaluation, snapshotHash: hash };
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

async function validateComplianceRules(input = {}) {
  const result = validateComplianceCatalog(input.catalog || input);
  if (!result.ok) {
    return { ok: false, errors: result.errors };
  }
  return { ok: true, catalog: result.catalog };
}

async function importComplianceRules(input = {}, identity = {}) {
  return updateBusinessState((store) => {
    const catalog = normalizeComplianceCatalog({
      ...(input.catalog || input),
      updatedAt: new Date().toISOString(),
      updatedBy: input.operator || identity.displayName || identity.accountId || 'issuer'
    });
    const result = validateComplianceCatalog(catalog);
    if (!result.ok) {
      throw Object.assign(new Error(result.errors.join('；')), {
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
        code: 'COMPLIANCE_BLOCKED'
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
    return {
      requestId,
      complianceEvaluation: evaluation,
      complianceReview: request.complianceReview
    };
  });
}

module.exports = {
  DEFAULT_COMPLIANCE_KEY,
  approveRequestCompliance,
  assertRequestCanIssueInStore,
  complianceSnapshotHash,
  ensureComplianceCatalog,
  evaluateRequestCompliance,
  evaluateRequestComplianceInStore,
  getComplianceScenarioCoverage,
  getComplianceCatalogFromStore,
  getComplianceRules,
  importComplianceRules,
  invalidateComplianceReview,
  validateComplianceRules
};
