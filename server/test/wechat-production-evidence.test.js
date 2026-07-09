'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  inspectWechatProductionEvidence,
  wechatEvidenceContentSha256
} = require('../src/wechat-production-evidence');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-production-evidence-'));
const appId = 'wx1234567890abcdef';
const publicApiHost = 'api.quchuang.cn';
const adminHost = 'admin.quchuang.cn';
const apiOrigin = `https://${publicApiHost}`;
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XvZ9AAAAAElFTkSuQmCC',
  'base64'
);

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function writeEvidenceFile(name) {
  const file = path.join(root, name);
  fs.writeFileSync(file, png);
  return { path: name, sha256: digest(png) };
}

function writeSignedPdf(name) {
  const buffer = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n');
  const file = path.join(root, name);
  fs.writeFileSync(file, buffer);
  return { file: name, sha256: digest(buffer) };
}

function writeManifest(mutate = () => {}) {
  const manifest = {
    manifestVersion: 2,
    evidenceClass: 'formal_wechat_production_configuration',
    productMode: 'sample_only',
    appId,
    miniprogramApiBaseUrl: apiOrigin,
    publicApiHost,
    adminHost,
    sourceConsoleOrigin: 'https://mp.weixin.qq.com',
    legalDomains: {
      request: [apiOrigin],
      upload: [apiOrigin],
      download: [apiOrigin]
    },
    evidenceFiles: {
      appIdBindingScreenshot: writeEvidenceFile('wechat-app-id.png'),
      legalDomainsScreenshot: writeEvidenceFile('wechat-legal-domains.png'),
      certificationEvidence: writeEvidenceFile('wechat-certification.png')
    }
  };
  manifest.attestedContentSha256 = wechatEvidenceContentSha256(manifest);
  const subjectSignature = writeSignedPdf('wechat-subject-owner-approval.pdf');
  const releaseSignature = writeSignedPdf('wechat-release-review-approval.pdf');
  manifest.certification = {
    status: 'approved',
    role: 'wechat_subject_owner',
    reference: 'WECHAT-CERT-2026-001',
    reviewedBy: 'wechat-subject-owner-a',
    reviewedAt: '2026-07-20T10:00:00+08:00',
    attestedContentSha256: manifest.attestedContentSha256,
    signedApprovalFile: subjectSignature.file,
    signedApprovalSha256: subjectSignature.sha256
  };
  manifest.configurationReview = {
    role: 'platform_release_reviewer',
    reference: 'WECHAT-CONFIG-2026-001',
    reviewedBy: 'platform-release-reviewer-b',
    reviewedAt: '2026-07-20T10:30:00+08:00',
    attestedContentSha256: manifest.attestedContentSha256,
    signedApprovalFile: releaseSignature.file,
    signedApprovalSha256: releaseSignature.sha256
  };
  mutate(manifest);
  const manifestFile = path.join(root, 'wechat-production-config.json');
  fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  return { manifestFile, manifest, manifestSha256: digest(fs.readFileSync(manifestFile)) };
}

function inspect(record, overrides = {}) {
  return inspectWechatProductionEvidence({
    manifestFile: record.manifestFile,
    expectedManifestSha256: record.manifestSha256,
    expectedAppId: appId,
    expectedPublicApiHost: publicApiHost,
    expectedAdminHost: adminHost,
    expectedMiniprogramApiBaseUrl: apiOrigin,
    subjectReviewerAllowlist: ['wechat-subject-owner-a'],
    releaseReviewerAllowlist: ['platform-release-reviewer-b'],
    ...overrides
  });
}

try {
  const valid = writeManifest();
  const passed = inspect(valid);
  assert.equal(passed.ok, true, JSON.stringify(passed));
  assert.equal(passed.evidenceFilesValid, true);
  assert.equal(passed.manifestHashMatches, true);
  assert.equal(passed.independentReviewers, true);

  assert.equal(inspect(valid, { expectedAppId: 'wxabcdef1234567890' }).code, 'app_id_mismatch');
  assert.equal(inspect(valid, { expectedManifestSha256: '0'.repeat(64) }).code, 'manifest_hash_mismatch');

  const exposedAdmin = writeManifest((manifest) => {
    manifest.legalDomains.download = [`https://${adminHost}`];
  });
  const exposedAdminResult = inspect(exposedAdmin);
  assert.equal(exposedAdminResult.ok, false);
  assert.ok(exposedAdminResult.issues.includes('legal_domains_invalid'));
  assert.ok(exposedAdminResult.issues.includes('admin_host_exposed_to_miniprogram'));

  const traversal = writeManifest((manifest) => {
    manifest.evidenceFiles.appIdBindingScreenshot.path = '../outside.png';
  });
  assert.equal(inspect(traversal).evidenceFiles.appIdBindingScreenshot.ok, false);

  const reusedEvidence = writeManifest((manifest) => {
    manifest.evidenceFiles.legalDomainsScreenshot = manifest.evidenceFiles.appIdBindingScreenshot;
  });
  assert.ok(inspect(reusedEvidence).issues.includes('evidence_paths_not_unique'));

  const sameReviewer = writeManifest((manifest) => {
    manifest.configurationReview.reviewedBy = manifest.certification.reviewedBy;
  });
  const sameReviewerResult = inspect(sameReviewer, {
    releaseReviewerAllowlist: ['wechat-subject-owner-a']
  });
  assert.ok(sameReviewerResult.issues.includes('independent_reviewers_required'));

  const notAllowlisted = writeManifest((manifest) => {
    manifest.certification.reviewedBy = 'untrusted-reviewer';
  });
  assert.equal(inspect(notAllowlisted).certificationValid, false);

  const contentTampered = writeManifest();
  const contentManifest = JSON.parse(fs.readFileSync(contentTampered.manifestFile, 'utf8'));
  contentManifest.legalDomains.request = ['https://other.quchuang.cn'];
  fs.writeFileSync(contentTampered.manifestFile, `${JSON.stringify(contentManifest, null, 2)}\n`);
  contentTampered.manifestSha256 = digest(fs.readFileSync(contentTampered.manifestFile));
  assert.ok(inspect(contentTampered).issues.includes('attested_content_hash_mismatch'));

  const tampered = writeManifest();
  fs.appendFileSync(path.join(root, tampered.manifest.evidenceFiles.certificationEvidence.path), 'tampered');
  const tamperedResult = inspect(tampered);
  assert.equal(tamperedResult.ok, false);
  assert.equal(tamperedResult.evidenceFiles.certificationEvidence.hashMatches, false);

  let fetchCalled = false;
  const originalFetch = global.fetch;
  global.fetch = async () => {
    fetchCalled = true;
    throw new Error('network access is forbidden in this validator');
  };
  try {
    inspect(writeManifest());
  } finally {
    global.fetch = originalFetch;
  }
  assert.equal(fetchCalled, false);

  console.log('微信生产配置证据测试通过：AppID、域名、审核材料和包外哈希均严格绑定，校验不访问微信 API。');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
