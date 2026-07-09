'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_TAX_POLICY_RULES,
  TAX_POLICY_VERSION,
  normalizeTaxPolicyRules
} = require('../../utils/tax-policy-rules');

const REQUIRED_TAX_POLICY_BASELINE_RULE_ID = 'small-scale-real-estate-lease-2026';
const REQUIRED_TAX_POLICY_RULE_IDS = Object.freeze([REQUIRED_TAX_POLICY_BASELINE_RULE_ID]);

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function approvalAttestedContentSha256(statement = {}) {
  const value = { ...statement };
  delete value.attestedContentSha256;
  delete value.signedApprovalFile;
  delete value.signedApprovalSha256;
  return sha256(stableJson(value));
}

function launchApprovalsTrustAnchor(buffer, environment = process.env) {
  const actualSha256 = sha256(buffer);
  const expectedSha256 = String(environment.LAUNCH_APPROVALS_SHA256 || '').trim().toLowerCase();
  const required = String(environment.NODE_ENV || '').trim() === 'production'
    && String(environment.PRODUCT_MODE || '').trim() === 'sample_only';
  const expectedValid = /^[a-f0-9]{64}$/.test(expectedSha256);
  return {
    required,
    expectedSha256,
    actualSha256,
    ok: required ? expectedValid && actualSha256 === expectedSha256 : (!expectedSha256 || (expectedValid && actualSha256 === expectedSha256))
  };
}

function normalizedRuleContract(rule = {}) {
  return {
    id: String(rule.id || '').trim(),
    version: String(rule.version || '').trim(),
    effectiveStart: String(rule.effectiveStart || '').trim(),
    effectiveEnd: String(rule.effectiveEnd || '').trim(),
    taxpayerType: String(rule.taxpayerType || '').trim(),
    taxMethod: String(rule.taxMethod || '').trim(),
    businessScenario: String(rule.businessScenario || '').trim(),
    defaultTaxRate: String(rule.defaultTaxRate || '').trim(),
    allowedTaxRates: [...new Set((rule.allowedTaxRates || []).map((item) => String(item || '').trim()).filter(Boolean))].sort(),
    requiresIssuerConfirmation: rule.requiresIssuerConfirmation === true,
    sourceIds: [...new Set((rule.sourceIds || []).map((item) => String(item || '').trim()).filter(Boolean))].sort(),
    sources: [...new Set((rule.sources || []).map((item) => String(item || '').trim()).filter(Boolean))].sort()
  };
}

function taxPolicyRuleContractSha256(rule) {
  return sha256(stableJson(normalizedRuleContract(rule)));
}

function requiredTaxPolicyRuleContractSha256() {
  const rule = normalizeTaxPolicyRules(DEFAULT_TAX_POLICY_RULES)
    .find((item) => item.id === REQUIRED_TAX_POLICY_BASELINE_RULE_ID);
  return rule ? taxPolicyRuleContractSha256(rule) : '';
}

function isOfficialTaxUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && /(^|\.)chinatax\.gov\.cn$/i.test(url.hostname);
  } catch (_) {
    return false;
  }
}

function readEvidenceFile(evidenceRoot, relativeFile) {
  const relative = String(relativeFile || '').trim();
  if (!relative || path.isAbsolute(relative)) return { ok: false, code: 'EVIDENCE_PATH_INVALID' };
  const resolved = path.resolve(evidenceRoot, relative);
  const insideRoot = resolved.startsWith(`${evidenceRoot}${path.sep}`);
  if (!insideRoot || !fs.existsSync(resolved)) return { ok: false, code: 'EVIDENCE_FILE_MISSING' };
  const stat = fs.lstatSync(resolved);
  if (!stat.isFile() || stat.isSymbolicLink()) return { ok: false, code: 'EVIDENCE_FILE_INVALID' };
  const buffer = fs.readFileSync(resolved);
  return { ok: true, relative, resolved, buffer, sha256: sha256(buffer) };
}

function uniqueSorted(values) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map((item) => String(item || '').trim())
    .filter(Boolean))].sort();
}

function validatePdfVerificationReport(manifestBuffer, approvals = [], environment = process.env) {
  const required = String(environment.NODE_ENV || '') === 'production'
    && String(environment.PRODUCT_MODE || '') === 'sample_only';
  const reportFile = String(environment.LAUNCH_APPROVAL_PDF_REPORT_FILE || '').trim();
  const expectedSha256 = String(environment.LAUNCH_APPROVAL_PDF_REPORT_SHA256 || '').trim().toLowerCase();
  if (!reportFile) return { required, ok: !required, code: 'PDF_REPORT_MISSING' };
  try {
    const buffer = fs.readFileSync(path.resolve(reportFile));
    const actualSha256 = sha256(buffer);
    const report = JSON.parse(buffer.toString('utf8'));
    const entries = Array.isArray(report.approvals) ? report.approvals : [];
    const byId = new Map(entries.map((entry) => [String(entry.id || ''), entry]));
    const bindingsMatch = approvals.filter((approval) => approval.valid === true).every((approval) => {
      const entry = byId.get(approval.id);
      return entry
        && entry.documentSha256 === approval.actualDocumentSha256
        && entry.signedApprovalSha256 === approval.signedStatement?.signedApprovalSha256
        && /^[a-f0-9]{64}$/.test(String(entry.searchableTextSha256 || ''))
        && entry.bindingPassed === true;
    });
    const ok = report.schemaVersion === 1
      && report.artifactKind === 'launch_approval_pdf_text_verification'
      && report.launchApprovalsSha256 === sha256(manifestBuffer)
      && /^[a-f0-9]{64}$/.test(expectedSha256)
      && expectedSha256 === actualSha256
      && bindingsMatch;
    return { required, ok, code: ok ? '' : 'PDF_REPORT_INVALID', actualSha256, report };
  } catch (error) {
    return { required, ok: false, code: 'PDF_REPORT_UNREADABLE', reason: error.message };
  }
}

function validateSignedPdf(evidenceRoot, statement = {}) {
  const signed = readEvidenceFile(evidenceRoot, statement.signedApprovalFile);
  const expectedHash = String(statement.signedApprovalSha256 || '').trim().toLowerCase();
  return {
    ...signed,
    verificationScope: 'pdf_file_and_sha256_only',
    electronicSignatureCryptographicallyVerified: false,
    ok: signed.ok === true
      && /\.pdf$/i.test(String(statement.signedApprovalFile || ''))
      && signed.buffer.subarray(0, 5).toString('ascii') === '%PDF-'
      && /^[a-f0-9]{64}$/.test(expectedHash)
      && signed.sha256 === expectedHash
  };
}

function validateCommonStatement(statement, item, evidenceRoot) {
  const signedPdf = validateSignedPdf(evidenceRoot, statement);
  const expectedAttestedContentSha256 = approvalAttestedContentSha256(statement);
  const attestedContentSha256 = String(statement.attestedContentSha256 || '').trim().toLowerCase();
  const valid = statement && !Array.isArray(statement) && typeof statement === 'object'
    && statement.statementVersion === 1
    && statement.approvalId === item.id
    && String(statement.reference || '').trim() === String(item.reference || '').trim()
    && String(statement.scope || '').trim()
    && String(statement.conclusion || '').trim()
    && String(statement.approvedBy || '').trim() === String(item.approvedBy || '').trim()
    && String(statement.approvedAt || '') === String(item.approvedAt || '')
    && Number.isFinite(Date.parse(statement.approvedAt || ''))
    && /^[a-f0-9]{64}$/.test(attestedContentSha256)
    && attestedContentSha256 === expectedAttestedContentSha256
    && signedPdf.ok === true;
  return { valid: Boolean(valid), signedPdf, expectedAttestedContentSha256 };
}

function validateTaxPolicyStatement(statement, item, evidenceRoot) {
  const ruleIds = uniqueSorted(statement.ruleIds);
  const manifestRuleIds = uniqueSorted(item.ruleIds);
  const common = validateCommonStatement(statement, item, evidenceRoot);
  const expectedContractSha256 = requiredTaxPolicyRuleContractSha256();
  const valid = common.valid
    && statement.approvalId === 'tax_policy_baseline'
    && statement.policyVersion === TAX_POLICY_VERSION
    && item.policyVersion === statement.policyVersion
    && ruleIds.length === REQUIRED_TAX_POLICY_RULE_IDS.length
    && REQUIRED_TAX_POLICY_RULE_IDS.every((ruleId) => ruleIds.includes(ruleId))
    && JSON.stringify(ruleIds) === JSON.stringify(manifestRuleIds)
    && statement.ruleContractSha256 === expectedContractSha256
    && String(statement.applicableEntity || '').trim()
    && Array.isArray(statement.sourceUrls) && statement.sourceUrls.length > 0
    && statement.sourceUrls.every(isOfficialTaxUrl)
    && String(statement.conclusion || '').trim();
  return { valid: Boolean(valid), statement, common, signedPdf: common.signedPdf, expectedContractSha256 };
}

function validateDispositionManifest(manifest = {}) {
  const records = Array.isArray(manifest.records) ? manifest.records : [];
  const sourceDbSha256 = String(manifest.sourceDbSha256 || '').trim().toLowerCase();
  const recordKeys = new Set(records.map((record) => `${record.recordType}\0${record.recordId}`));
  const actualByRecordType = records.reduce((counts, record) => {
    const key = String(record.recordType || '').trim();
    if (key) counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {});
  const summaryByRecordType = manifest.summary?.byRecordType && typeof manifest.summary.byRecordType === 'object'
    && !Array.isArray(manifest.summary.byRecordType)
    ? manifest.summary.byRecordType
    : {};
  const summaryMatches = stableJson(summaryByRecordType) === stableJson(actualByRecordType);
  const valid = manifest.manifestVersion === 1
    && manifest.migrationPolicy === 'none'
    && /^[a-f0-9]{64}$/.test(sourceDbSha256)
    && Number(manifest.summary?.recordCount) === records.length
    && summaryMatches
    && recordKeys.size === records.length
    && records.every((record) => (
      record.disposition === 'exclude_test'
      && String(record.sourceDbSha256 || '').toLowerCase() === sourceDbSha256
      && String(record.recordType || '').trim()
      && String(record.recordId || '').trim()
      && String(record.reason || '').trim()
      && String(record.reviewedBy || '').trim()
      && Number.isFinite(Date.parse(record.reviewedAt || ''))
      && (record.recordType !== 'object_file'
        || (/^[a-f0-9]{64}$/i.test(record.objectSha256 || '') && Number(record.size) >= 0))
    ));
  return { valid, sourceDbSha256, recordCount: records.length, actualByRecordType, summaryMatches };
}

function validateBootstrapReport(report = {}) {
  const tableCounts = report.database?.tableCounts && typeof report.database.tableCounts === 'object'
    ? report.database.tableCounts
    : {};
  const forbiddenCounts = Object.entries(tableCounts)
    .filter(([name]) => !['schema_migrations'].includes(name))
    .filter(([, count]) => Number(count) !== 0);
  const requiredTables = ['app_state', 'invoice_requests', 'invoice_files', 'automation_jobs', 'execution_permits', 'vm_agents', 'tax_terminals', 'vm_pool'];
  return {
    valid: report.reportVersion === 1
      && report.generatedBy === 'db:assert-empty-production'
      && Number.isFinite(Date.parse(report.generatedAt || ''))
      && report.database?.backend === 'postgres'
      && /^[a-f0-9]{64}$/i.test(report.database?.fingerprint || '')
      && report.database?.tls?.enabled === true
      && String(report.database?.tls?.protocol || '').trim()
      && String(report.database?.tls?.cipher || '').trim()
      && Array.isArray(report.database?.migrations) && report.database.migrations.length > 0
      && requiredTables.every((table) => Object.prototype.hasOwnProperty.call(tableCounts, table))
      && Number(report.database?.appStateCount) === 0
      && forbiddenCounts.length === 0
      && report.objects?.objectCount === 0
      && report.objects?.inventorySha256 === sha256('')
      && Number.isFinite(Date.parse(report.objects?.capturedAt || ''))
      && String(report.objects?.bucketFingerprint || '').trim()
      && String(report.objects?.prefixFingerprint || '').trim(),
    forbiddenCounts,
    databaseFingerprint: String(report.database?.fingerprint || ''),
    databaseTls: {
      enabled: report.database?.tls?.enabled === true,
      protocol: String(report.database?.tls?.protocol || ''),
      cipher: String(report.database?.tls?.cipher || '')
    },
    bucketFingerprint: String(report.objects?.bucketFingerprint || ''),
    prefixFingerprint: String(report.objects?.prefixFingerprint || '')
  };
}

function validateProductionDataIsolationStatement(statement, item, evidenceRoot) {
  const dispositionFile = readEvidenceFile(evidenceRoot, statement.dispositionManifestFile);
  const bootstrapFile = readEvidenceFile(evidenceRoot, statement.bootstrapReportFile);
  const common = validateCommonStatement(statement, item, evidenceRoot);
  let disposition = {};
  let bootstrap = {};
  try { disposition = dispositionFile.ok ? JSON.parse(dispositionFile.buffer.toString('utf8')) : {}; } catch (_) {}
  try { bootstrap = bootstrapFile.ok ? JSON.parse(bootstrapFile.buffer.toString('utf8')) : {}; } catch (_) {}
  const dispositionStatus = validateDispositionManifest(disposition);
  const bootstrapStatus = validateBootstrapReport(bootstrap);
  const valid = common.valid
    && statement.approvalId === 'production_data_isolation'
    && dispositionFile.ok === true
    && dispositionFile.sha256 === String(statement.dispositionManifestSha256 || '').toLowerCase()
    && bootstrapFile.ok === true
    && bootstrapFile.sha256 === String(statement.bootstrapReportSha256 || '').toLowerCase()
    && dispositionStatus.valid
    && bootstrapStatus.valid
    && String(statement.sourceDbSha256 || '').toLowerCase() === dispositionStatus.sourceDbSha256
    && Number(statement.recordCount) === dispositionStatus.recordCount
    && statement.migrationPolicy === 'none'
    && Number(statement.allowedMigrationCount) === 0;
  return {
    valid: Boolean(valid),
    statement,
    common,
    dispositionStatus,
    bootstrapStatus,
    signedPdf: common.signedPdf
  };
}

function loadLaunchApprovals(requiredIds, options = {}) {
  const file = String(process.env.LAUNCH_APPROVALS_FILE || '').trim();
  if (!file) return { available: false, code: 'LAUNCH_APPROVALS_MISSING', version: '', approvals: [] };
  try {
    const manifestPath = path.resolve(file);
    const evidenceRoot = path.dirname(manifestPath);
    const manifestBuffer = fs.readFileSync(manifestPath);
    const trustAnchor = launchApprovalsTrustAnchor(manifestBuffer);
    const input = JSON.parse(manifestBuffer.toString('utf8'));
    const approvals = (Array.isArray(input.approvals) ? input.approvals : []).map((item) => {
      const document = readEvidenceFile(evidenceRoot, item.documentFile);
      let statement = null;
      let statementError = '';
      try { statement = document.ok ? JSON.parse(document.buffer.toString('utf8')) : null; } catch (error) { statementError = error.message; }
      const baseValid = String(item.id || '').trim()
        && String(item.reference || '').trim()
        && String(item.approvedBy || '').trim()
        && Number.isFinite(Date.parse(item.approvedAt || ''))
        && document.ok === true
        && /\.json$/i.test(String(item.documentFile || ''))
        && /^[a-f0-9]{64}$/i.test(item.documentSha256 || '')
        && document.sha256 === String(item.documentSha256 || '').toLowerCase();
      const special = item.id === 'tax_policy_baseline'
        ? validateTaxPolicyStatement(statement || {}, item, evidenceRoot)
        : item.id === 'production_data_isolation'
          ? validateProductionDataIsolationStatement(statement || {}, item, evidenceRoot)
          : (() => {
              const common = validateCommonStatement(statement || {}, item, evidenceRoot);
              return { ...common, statement, common };
            })();
      return {
        ...item,
        documentExists: document.ok === true,
        actualDocumentSha256: document.sha256 || '',
        documentHashMatches: document.ok === true
          && document.sha256 === String(item.documentSha256 || '').toLowerCase(),
        signedStatement: statement,
        signedStatementError: statementError,
        validation: special,
        valid: Boolean(baseValid && special.valid)
      };
    });
    const wanted = Array.isArray(requiredIds) ? requiredIds : [];
    const approvalIds = approvals.map((item) => String(item.id || '').trim()).filter(Boolean);
    const pdfVerification = options.skipPdfVerificationReport === true
      ? { required: false, ok: true, skipped: true }
      : validatePdfVerificationReport(manifestBuffer, approvals);
    const valid = trustAnchor.ok === true
      && Boolean(String(input.version || '').trim())
      && new Set(approvalIds).size === approvalIds.length
      && wanted.every((id) => approvals.filter((item) => item.id === id && item.valid === true).length === 1)
      && pdfVerification.ok === true;
    return {
      available: valid,
      code: valid ? '' : 'LAUNCH_APPROVALS_INVALID',
      version: input.version || '',
      approvals,
      evidenceRoot,
      trustAnchor,
      pdfVerification
    };
  } catch (error) {
    return { available: false, code: 'LAUNCH_APPROVALS_UNREADABLE', reason: error.message, version: '', approvals: [] };
  }
}

module.exports = {
  REQUIRED_TAX_POLICY_RULE_IDS,
  approvalAttestedContentSha256,
  launchApprovalsTrustAnchor,
  loadLaunchApprovals,
  requiredTaxPolicyRuleContractSha256,
  taxPolicyRuleContractSha256,
  validateDispositionManifest,
  validatePdfVerificationReport
};
