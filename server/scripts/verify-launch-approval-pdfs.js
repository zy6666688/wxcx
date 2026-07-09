'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { loadLaunchApprovals } = require('../src/launch-approval-service');

const SAMPLE_ONLY_APPROVAL_IDS = Object.freeze([
  'sample_only_scope',
  'privacy_and_data_processing',
  'retention_and_security',
  'tax_policy_baseline',
  'production_data_isolation'
]);
const FULL_APPROVAL_IDS = Object.freeze([
  'tax_and_rpa',
  'privacy_and_data_processing',
  'retention_and_security',
  'tax_policy_baseline',
  'production_data_isolation'
]);

function normalizedSearchableText(value) {
  return String(value == null ? '' : value).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function requiredPdfTextValues(approval = {}) {
  const statement = approval.signedStatement || approval;
  const values = {
    approvalId: statement.approvalId,
    reference: statement.reference,
    scope: statement.scope,
    conclusion: statement.conclusion,
    attestedContentSha256: statement.attestedContentSha256,
    approvedBy: statement.approvedBy,
    approvedAt: statement.approvedAt
  };
  if (statement.approvalId === 'tax_policy_baseline') {
    values.policyVersion = statement.policyVersion;
    values.ruleContractSha256 = statement.ruleContractSha256;
    values.ruleIds = (statement.ruleIds || []).join(',');
  }
  if (statement.approvalId === 'production_data_isolation') {
    values.dispositionManifestSha256 = statement.dispositionManifestSha256;
    values.bootstrapReportSha256 = statement.bootstrapReportSha256;
    values.sourceDbSha256 = statement.sourceDbSha256;
    values.recordCount = String(statement.recordCount);
    values.allowedMigrationCount = String(statement.allowedMigrationCount);
  }
  return values;
}

function assertApprovalPdfText(text, approval = {}) {
  const searchable = normalizedSearchableText(text);
  const missing = Object.entries(requiredPdfTextValues(approval))
    .filter(([key, value]) => !normalizedSearchableText(value)
      || !searchable.includes(normalizedSearchableText(key))
      || !searchable.includes(normalizedSearchableText(value)))
    .map(([key]) => key);
  if (missing.length) {
    throw new Error(`签字 PDF 可检索正文未绑定当前审批摘要：${missing.join(', ')}`);
  }
  return true;
}

function extractPdfText(pdfFile, binary = 'pdftotext') {
  const result = spawnSync(binary, ['-enc', 'UTF-8', pdfFile, '-'], {
    encoding: 'utf8',
    windowsHide: true
  });
  if (result.status !== 0) {
    throw new Error(`pdftotext 执行失败：${String(result.stderr || result.stdout || '').trim()}`);
  }
  if (!String(result.stdout || '').trim()) throw new Error('签字 PDF 没有可检索正文');
  return result.stdout;
}

function verifyApprovalPdfs(approvals, binary = 'pdftotext') {
  return approvals.map((approval) => {
    const pdfFile = approval.validation?.signedPdf?.resolved;
    if (!pdfFile || !fs.existsSync(pdfFile)) throw new Error(`${approval.id} 缺少签字 PDF`);
    const searchableText = extractPdfText(pdfFile, binary);
    assertApprovalPdfText(searchableText, approval);
    return {
      id: approval.id,
      documentSha256: approval.actualDocumentSha256,
      signedApprovalSha256: approval.signedStatement.signedApprovalSha256,
      searchableTextSha256: sha256(Buffer.from(searchableText, 'utf8')),
      bindingPassed: true
    };
  });
}

function cliOption(name) {
  const prefix = `--${name}=`;
  return String(process.argv.slice(2).find((item) => item.startsWith(prefix)) || '').slice(prefix.length).trim();
}

function main() {
  const manifest = cliOption('manifest');
  if (manifest) process.env.LAUNCH_APPROVALS_FILE = manifest;
  const mode = cliOption('product-mode') || process.env.PRODUCT_MODE || 'sample_only';
  const requiredIds = mode === 'full' ? FULL_APPROVAL_IDS : SAMPLE_ONLY_APPROVAL_IDS;
  const loaded = loadLaunchApprovals(requiredIds, { skipPdfVerificationReport: true });
  if (!loaded.available) throw new Error(`审批声明未通过结构与哈希校验：${loaded.code}`);
  const approvals = requiredIds.map((id) => loaded.approvals.find((item) => item.id === id));
  const verified = verifyApprovalPdfs(approvals, cliOption('pdftotext-bin') || process.env.PDFTOTEXT_BIN || 'pdftotext');
  const report = {
    schemaVersion: 1,
    artifactKind: 'launch_approval_pdf_text_verification',
    generatedAt: new Date().toISOString(),
    productMode: mode,
    launchApprovalsSha256: sha256(fs.readFileSync(path.resolve(manifest))),
    approvals: verified,
    verificationScope: 'searchable_text_and_hash_binding_only',
    electronicSignatureCryptographicallyVerified: false
  };
  const output = cliOption('output');
  if (output) {
    const absolute = path.resolve(output);
    if (fs.existsSync(absolute)) throw new Error(`PDF verification report already exists: ${absolute}`);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  }
  process.stdout.write(`${JSON.stringify({
    ok: true,
    approvalCount: verified.length,
    approvalIds: verified.map((item) => item.id),
    output: output ? path.resolve(output) : '',
    reportSha256: output ? sha256(fs.readFileSync(path.resolve(output))) : '',
    verificationScope: report.verificationScope,
    electronicSignatureCryptographicallyVerified: report.electronicSignatureCryptographicallyVerified
  }, null, 2)}\n`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  assertApprovalPdfText,
  normalizedSearchableText,
  requiredPdfTextValues,
  verifyApprovalPdfs
};
