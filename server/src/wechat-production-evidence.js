'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const REQUIRED_EVIDENCE_FILES = Object.freeze({
  appIdBindingScreenshot: new Set(['png', 'jpeg']),
  legalDomainsScreenshot: new Set(['png', 'jpeg']),
  certificationEvidence: new Set(['png', 'jpeg', 'pdf'])
});
const WECHAT_CONSOLE_ORIGIN = 'https://mp.weixin.qq.com';

function text(value) {
  return String(value || '').trim();
}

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

function wechatEvidenceContentSha256(manifest = {}) {
  const value = { ...manifest };
  delete value.attestedContentSha256;
  delete value.certification;
  delete value.configurationReview;
  return sha256(Buffer.from(stableJson(value), 'utf8'));
}

function validSha256(value) {
  return /^[a-f0-9]{64}$/i.test(text(value));
}

function validPublicHostname(value) {
  const hostname = text(value).toLowerCase();
  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname)
    && !hostname.endsWith('.local')
    && !hostname.endsWith('.test')
    && !hostname.endsWith('.invalid')
    && !hostname.endsWith('.example');
}

function normalizeHttpsOrigin(value) {
  try {
    const url = new URL(text(value));
    if (url.protocol !== 'https:' || url.username || url.password || url.port
      || !['', '/'].includes(url.pathname) || url.search || url.hash
      || !validPublicHostname(url.hostname)) return '';
    return `https://${url.hostname.toLowerCase()}`;
  } catch (_) {
    return '';
  }
}

function strictIsoTimestamp(value) {
  const input = text(value);
  const parsed = Date.parse(input);
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(input)
    && Number.isFinite(parsed)
    && parsed <= Date.now() + 5 * 60 * 1000;
}

function fileKind(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') return 'pdf';
  return '';
}

function extensionMatchesKind(file, kind) {
  const extension = path.extname(file).toLowerCase();
  if (kind === 'png') return extension === '.png';
  if (kind === 'jpeg') return ['.jpg', '.jpeg'].includes(extension);
  if (kind === 'pdf') return extension === '.pdf';
  return false;
}

function readRegularFile(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const buffer = fs.readFileSync(file);
    return { file, buffer, sha256: sha256(buffer) };
  } catch (_) {
    return null;
  }
}

function resolveEvidenceFile(root, relativeFile) {
  const relative = text(relativeFile);
  if (!relative || path.isAbsolute(relative)) return null;
  const resolved = path.resolve(root, relative);
  const escaped = path.relative(root, resolved);
  if (!escaped || escaped.startsWith('..') || path.isAbsolute(escaped)) return null;
  try {
    const realRoot = fs.realpathSync.native(root);
    const realFile = fs.realpathSync.native(resolved);
    if (realFile !== realRoot && !realFile.startsWith(`${realRoot}${path.sep}`)) return null;
    return readRegularFile(realFile);
  } catch (_) {
    return null;
  }
}

function unique(values) {
  return Array.isArray(values) && new Set(values).size === values.length;
}

function exactLegalDomain(values, expectedOrigin) {
  if (!Array.isArray(values) || values.length !== 1 || !unique(values)) return false;
  return normalizeHttpsOrigin(values[0]) === expectedOrigin && text(values[0]).replace(/\/$/, '') === expectedOrigin;
}

function inspectEvidenceFiles(root, declarations = {}) {
  const results = {};
  for (const [name, allowedKinds] of Object.entries(REQUIRED_EVIDENCE_FILES)) {
    const declaration = declarations && typeof declarations[name] === 'object' && !Array.isArray(declarations[name])
      ? declarations[name]
      : {};
    const file = resolveEvidenceFile(root, declaration.path);
    const kind = file ? fileKind(file.buffer) : '';
    const expectedHash = text(declaration.sha256).toLowerCase();
    const ok = Boolean(file
      && allowedKinds.has(kind)
      && extensionMatchesKind(file.file, kind)
      && validSha256(expectedHash)
      && file.sha256 === expectedHash);
    results[name] = {
      ok,
      path: text(declaration.path),
      kind,
      exists: Boolean(file),
      hashMatches: Boolean(file && validSha256(expectedHash) && file.sha256 === expectedHash)
    };
  }
  return results;
}

function reviewerAllowlist(value) {
  const entries = Array.isArray(value) ? value : text(value).split(',');
  return new Set(entries.map(text).filter(Boolean));
}

function inspectSignedReview(root, review = {}, options = {}) {
  const signed = resolveEvidenceFile(root, review.signedApprovalFile);
  const expectedHash = text(review.signedApprovalSha256).toLowerCase();
  const reviewer = text(review.reviewedBy);
  const allowlist = reviewerAllowlist(options.allowlist);
  const pdf = signed ? fileKind(signed.buffer) : '';
  const valid = text(review.role) === options.role
    && Boolean(text(review.reference))
    && reviewer
    && allowlist.size > 0
    && allowlist.has(reviewer)
    && strictIsoTimestamp(review.reviewedAt)
    && text(review.attestedContentSha256).toLowerCase() === options.attestedContentSha256
    && pdf === 'pdf'
    && extensionMatchesKind(signed.file, pdf)
    && validSha256(expectedHash)
    && signed.sha256 === expectedHash;
  return {
    ok: Boolean(valid),
    role: text(review.role),
    reviewedBy: reviewer,
    reviewedAt: text(review.reviewedAt),
    allowlisted: allowlist.has(reviewer),
    signedApprovalPresent: Boolean(signed),
    signedApprovalHashMatches: Boolean(signed && signed.sha256 === expectedHash)
  };
}

function inspectWechatProductionEvidence(options = {}) {
  const manifestFile = text(options.manifestFile || process.env.WECHAT_PRODUCTION_EVIDENCE_FILE);
  const expectedManifestSha256 = text(
    options.expectedManifestSha256 || process.env.WECHAT_PRODUCTION_EVIDENCE_SHA256
  ).toLowerCase();
  const expectedAppId = text(options.expectedAppId || process.env.WECHAT_APP_ID);
  const expectedPublicApiHost = text(options.expectedPublicApiHost || process.env.PUBLIC_API_HOST).toLowerCase();
  const expectedAdminHost = text(options.expectedAdminHost || process.env.ADMIN_HOST).toLowerCase();
  const expectedApiOrigin = normalizeHttpsOrigin(
    options.expectedMiniprogramApiBaseUrl
      || process.env.MINIPROGRAM_API_BASE_URL
      || options.expectedPublicBaseUrl
      || process.env.PUBLIC_BASE_URL
      || (expectedPublicApiHost ? `https://${expectedPublicApiHost}` : '')
  );
  const subjectReviewerAllowlist = options.subjectReviewerAllowlist
    || process.env.WECHAT_SUBJECT_REVIEWER_ALLOWLIST;
  const releaseReviewerAllowlist = options.releaseReviewerAllowlist
    || process.env.WECHAT_RELEASE_REVIEWER_ALLOWLIST;
  const issues = [];

  if (!manifestFile) issues.push('manifest_file_missing');
  if (!validSha256(expectedManifestSha256)) issues.push('manifest_anchor_missing');
  if (!/^wx[a-zA-Z0-9]{16}$/.test(expectedAppId)) issues.push('expected_app_id_invalid');
  if (!validPublicHostname(expectedPublicApiHost)) issues.push('expected_public_api_host_invalid');
  if (!validPublicHostname(expectedAdminHost) || expectedAdminHost === expectedPublicApiHost) {
    issues.push('expected_admin_host_invalid');
  }
  if (!expectedApiOrigin || expectedApiOrigin !== `https://${expectedPublicApiHost}`) {
    issues.push('expected_api_origin_invalid');
  }

  const manifestFileRecord = manifestFile ? readRegularFile(path.resolve(manifestFile)) : null;
  if (!manifestFileRecord) issues.push('manifest_unreadable');
  if (manifestFile && path.extname(manifestFile).toLowerCase() !== '.json') issues.push('manifest_extension_invalid');
  const actualManifestSha256 = manifestFileRecord?.sha256 || '';
  if (manifestFileRecord && validSha256(expectedManifestSha256)
    && actualManifestSha256 !== expectedManifestSha256) issues.push('manifest_hash_mismatch');

  let manifest = null;
  try {
    manifest = manifestFileRecord ? JSON.parse(manifestFileRecord.buffer.toString('utf8')) : null;
  } catch (_) {
    issues.push('manifest_json_invalid');
  }
  if (!manifest || Array.isArray(manifest) || typeof manifest !== 'object') manifest = {};

  const manifestPublicHost = text(manifest.publicApiHost).toLowerCase();
  const manifestAdminHost = text(manifest.adminHost).toLowerCase();
  const manifestApiOrigin = normalizeHttpsOrigin(manifest.miniprogramApiBaseUrl);
  const appIdMatches = /^wx[a-zA-Z0-9]{16}$/.test(expectedAppId) && text(manifest.appId) === expectedAppId;
  const hostBindingsMatch = validPublicHostname(expectedPublicApiHost)
    && validPublicHostname(expectedAdminHost)
    && expectedAdminHost !== expectedPublicApiHost
    && Boolean(expectedApiOrigin)
    && manifestPublicHost === expectedPublicApiHost
    && manifestAdminHost === expectedAdminHost
    && manifestApiOrigin === expectedApiOrigin;
  if (manifest.manifestVersion !== 2) issues.push('manifest_version_invalid');
  if (manifest.evidenceClass !== 'formal_wechat_production_configuration') issues.push('evidence_class_invalid');
  if (manifest.productMode !== 'sample_only') issues.push('product_mode_invalid');
  if (!appIdMatches) issues.push('app_id_mismatch');
  if (!hostBindingsMatch) issues.push('host_binding_mismatch');
  if (normalizeHttpsOrigin(manifest.sourceConsoleOrigin) !== WECHAT_CONSOLE_ORIGIN) {
    issues.push('source_console_not_allowlisted');
  }

  const legalDomains = manifest.legalDomains && typeof manifest.legalDomains === 'object'
    && !Array.isArray(manifest.legalDomains) ? manifest.legalDomains : {};
  const legalDomainsValid = ['request', 'upload', 'download']
    .every((name) => exactLegalDomain(legalDomains[name], expectedApiOrigin));
  if (!legalDomainsValid) issues.push('legal_domains_invalid');
  if (Object.values(legalDomains).flat().some((value) => normalizeHttpsOrigin(value) === `https://${expectedAdminHost}`)) {
    issues.push('admin_host_exposed_to_miniprogram');
  }

  const attestedContentSha256 = wechatEvidenceContentSha256(manifest);
  if (!validSha256(manifest.attestedContentSha256)
    || text(manifest.attestedContentSha256).toLowerCase() !== attestedContentSha256) {
    issues.push('attested_content_hash_mismatch');
  }
  const evidenceRoot = manifestFileRecord ? path.dirname(path.resolve(manifestFile)) : '';
  const certification = manifest.certification && typeof manifest.certification === 'object'
    && !Array.isArray(manifest.certification) ? manifest.certification : {};
  const certificationReview = evidenceRoot ? inspectSignedReview(evidenceRoot, certification, {
    role: 'wechat_subject_owner',
    allowlist: subjectReviewerAllowlist,
    attestedContentSha256
  }) : { ok: false };
  const certificationValid = certification.status === 'approved' && certificationReview.ok === true;
  if (!certificationValid) issues.push('certification_review_invalid');

  const configurationReview = manifest.configurationReview && typeof manifest.configurationReview === 'object'
    && !Array.isArray(manifest.configurationReview) ? manifest.configurationReview : {};
  const releaseReview = evidenceRoot ? inspectSignedReview(evidenceRoot, configurationReview, {
    role: 'platform_release_reviewer',
    allowlist: releaseReviewerAllowlist,
    attestedContentSha256
  }) : { ok: false };
  const independentReviewers = Boolean(certificationReview.reviewedBy
    && releaseReview.reviewedBy
    && certificationReview.reviewedBy !== releaseReview.reviewedBy);
  const configurationReviewValid = releaseReview.ok === true && independentReviewers;
  if (!configurationReviewValid) issues.push('configuration_review_invalid');
  if (!independentReviewers) issues.push('independent_reviewers_required');

  const evidenceFiles = manifestFileRecord
    ? inspectEvidenceFiles(path.dirname(path.resolve(manifestFile)), manifest.evidenceFiles)
    : {};
  const evidencePaths = Object.keys(REQUIRED_EVIDENCE_FILES)
    .map((name) => text(manifest.evidenceFiles?.[name]?.path))
    .filter(Boolean);
  const evidencePathsUnique = evidencePaths.length === Object.keys(REQUIRED_EVIDENCE_FILES).length
    && new Set(evidencePaths).size === evidencePaths.length;
  const evidenceFilesValid = Object.keys(REQUIRED_EVIDENCE_FILES)
    .every((name) => evidenceFiles[name]?.ok === true) && evidencePathsUnique;
  if (!evidencePathsUnique) issues.push('evidence_paths_not_unique');
  if (!evidenceFilesValid) issues.push('evidence_files_invalid');

  return {
    ok: issues.length === 0,
    code: issues[0] || 'verified',
    issues: [...new Set(issues)],
    manifestVersion: Number(manifest.manifestVersion) || 0,
    evidenceClass: text(manifest.evidenceClass),
    manifestSha256: actualManifestSha256,
    manifestHashMatches: Boolean(actualManifestSha256 && actualManifestSha256 === expectedManifestSha256),
    appIdMatches,
    hostBindingsMatch,
    legalDomainsValid,
    certificationValid,
    configurationReviewValid,
    attestedContentSha256,
    certificationReview,
    releaseReview,
    independentReviewers,
    evidenceFiles,
    evidencePathsUnique,
    evidenceFilesValid,
    reviewedBy: text(configurationReview.reviewedBy),
    reviewedAt: text(configurationReview.reviewedAt)
  };
}

module.exports = {
  inspectWechatProductionEvidence,
  normalizeHttpsOrigin,
  wechatEvidenceContentSha256
};
