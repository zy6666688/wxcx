'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const {
  OFFICIAL_EVIDENCE_CLASS,
  attestationContentSha256,
  collectOfficialCompareStatus,
  coordinatesIndexSha256,
  evidenceBundleSha256,
  expectedCapabilities,
  expectedTemplateVariants,
  isCandidateEvidenceManifest,
  officialEvidenceReference,
  resolveOfficialEvidenceFile
} = require('../src/sample-template-service');

const SHA256 = /^[a-f0-9]{64}$/i;
const CAPABILITY_COUNT = 35;
const TEMPLATE_VARIANT_COUNT = 36;
const TOP_LEVEL_EVIDENCE_FILES = [
  ['fieldCrosswalkFile', 'fieldCrosswalkSha256'],
  ['signedApprovalFile', 'signedApprovalSha256']
];
const TEMPLATE_EVIDENCE_FILES = [
  ['officialFile', 'officialSha256'],
  ['renderedImage', 'renderedSha256'],
  ['coordinatesFile', 'coordinatesSha256'],
  ['renderVerificationFile', 'renderVerificationSha256'],
  ['downloadEvidenceFile', 'downloadEvidenceSha256']
];

const args = process.argv.slice(2);
const option = (name) => String(args.find((arg) => arg.startsWith(`--${name}=`)) || '')
  .slice(name.length + 3)
  .trim();
const repositoryRoot = path.resolve(__dirname, '..', '..');
const rawManifest = option('manifest');
const rawOutput = option('output');
const libreOfficeBin = option('libreoffice-bin') || process.env.SAMPLE_EVIDENCE_LIBREOFFICE_BIN || 'soffice';
const popplerBin = option('poppler-bin') || process.env.SAMPLE_EVIDENCE_POPPLER_BIN || 'pdftoppm';
const pdfTextBin = option('pdftotext-bin') || process.env.SAMPLE_EVIDENCE_PDFTOTEXT_BIN || (() => {
  const extension = path.extname(popplerBin);
  const baseName = path.basename(popplerBin, extension).toLowerCase();
  return baseName === 'pdftoppm'
    ? path.join(path.dirname(popplerBin), `pdftotext${extension}`)
    : 'pdftotext';
})();

function isInside(parent, target) {
  const relative = path.relative(parent, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function coverageKey(input = {}) {
  const invoiceType = String(input.invoiceType || '').trim();
  const businessScenario = String(input.businessScenario || '').trim();
  return invoiceType && businessScenario ? `${invoiceType}::${businessScenario}` : '';
}

function variantKey(input = {}) {
  const templateKey = String(input.templateKey || '').trim();
  const variant = String(input.variantKey || '').trim();
  return templateKey && variant ? `${templateKey}::${variant}` : '';
}

function assertExactUnique(items, expectedKeys, keyOf, label) {
  if (!Array.isArray(items) || items.length !== expectedKeys.length) {
    throw new Error(`${label}必须恰好 ${expectedKeys.length} 项`);
  }
  const keys = items.map(keyOf);
  if (keys.some((key) => !key)) throw new Error(`${label}存在空键`);
  if (new Set(keys).size !== keys.length) throw new Error(`${label}存在重复项`);
  const expected = new Set(expectedKeys);
  const missing = expectedKeys.filter((key) => !keys.includes(key));
  const unexpected = keys.filter((key) => !expected.has(key));
  if (missing.length || unexpected.length) {
    throw new Error(`${label}与产品目录不一致：缺失 ${missing.join(', ') || '(无)'}；多出 ${unexpected.join(', ') || '(无)'}`);
  }
}

function assertRelativeEvidenceFile(owner, fileKey, hashKey, label) {
  const file = String(owner[fileKey] || '').trim();
  if (!officialEvidenceReference(file)) {
    throw new Error(`${label}.${fileKey} 必须使用 official/ 前缀，且不得引用 candidate 或越界路径`);
  }
  if (!SHA256.test(String(owner[hashKey] || ''))) {
    throw new Error(`${label}.${hashKey} 必须是 64 位 SHA-256`);
  }
}

function hasEvidenceValue(value) {
  if (Array.isArray(value)) return value.some(hasEvidenceValue);
  if (value && typeof value === 'object') return Object.values(value).some(hasEvidenceValue);
  return typeof value === 'number'
    || typeof value === 'boolean'
    || String(value == null ? '' : value).trim().length > 0;
}

function fixturePayload(fixture = {}) {
  if (fixture.values && typeof fixture.values === 'object') return fixture.values;
  if (fixture.data && typeof fixture.data === 'object') return fixture.data;
  const { templateKey, variantKey: ignoredVariant, coverage, invoiceType, businessScenario, ...payload } = fixture;
  return payload;
}

function fixtureCoverage(fixture = {}) {
  return fixture.coverage && typeof fixture.coverage === 'object'
    ? fixture.coverage
    : { invoiceType: fixture.invoiceType, businessScenario: fixture.businessScenario };
}

function assertManifestEnvelope(manifest) {
  if (!manifest || Array.isArray(manifest) || typeof manifest !== 'object') {
    throw new Error('v2 manifest 必须是 JSON 对象');
  }
  if (isCandidateEvidenceManifest(manifest)) throw new Error('候选证据格式不得打包为正式证据');
  if (manifest.schemaVersion !== 2) throw new Error('schemaVersion 必须严格为数字 2');
  if (manifest.evidenceClass !== OFFICIAL_EVIDENCE_CLASS) {
    throw new Error(`evidenceClass 必须严格为 ${OFFICIAL_EVIDENCE_CLASS}`);
  }

  const catalogCapabilities = expectedCapabilities();
  const catalogVariants = expectedTemplateVariants();
  if (catalogCapabilities.length !== CAPABILITY_COUNT || catalogVariants.length !== TEMPLATE_VARIANT_COUNT) {
    throw new Error(`产品目录必须反算为 ${CAPABILITY_COUNT} 个能力和 ${TEMPLATE_VARIANT_COUNT} 个变体`);
  }

  const expectedCapabilityKeys = catalogCapabilities.map((item) => item.coverageKey);
  const expectedVariantKeys = catalogVariants.map(variantKey);
  assertExactUnique(manifest.capabilities, expectedCapabilityKeys, (item) => String(item.coverageKey || '').trim(), 'capabilities[]');
  assertExactUnique(manifest.templates, expectedVariantKeys, variantKey, 'templates[]');
  assertExactUnique(manifest.acceptanceFixtures, expectedVariantKeys, variantKey, 'acceptanceFixtures[]');

  const catalogCapabilityMap = new Map(catalogCapabilities.map((item) => [item.coverageKey, item]));
  manifest.capabilities.forEach((item) => {
    const key = String(item.coverageKey || '').trim();
    if (coverageKey(item.coverage) !== key) throw new Error(`能力 coverageKey 与 coverage 不一致：${key}`);
    const expected = catalogCapabilityMap.get(key).templateVariants.map(variantKey);
    assertExactUnique(item.templateVariants, expected, variantKey, `能力 ${key} 的 templateVariants[]`);
  });

  const catalogVariantMap = new Map(catalogVariants.map((item) => [variantKey(item), item]));
  manifest.templates.forEach((entry, index) => {
    const key = variantKey(entry);
    if (coverageKey(entry.coverage) !== coverageKey(catalogVariantMap.get(key).coverage)) {
      throw new Error(`模板变体 coverage 与产品目录不一致：${key}`);
    }
    TEMPLATE_EVIDENCE_FILES.forEach(([fileKey, hashKey]) => (
      assertRelativeEvidenceFile(entry, fileKey, hashKey, `templates[${index}]`)
    ));
    if (entry.approvalDocument || entry.approvalDocumentSha256) {
      assertRelativeEvidenceFile(entry, 'approvalDocument', 'approvalDocumentSha256', `templates[${index}]`);
    }
    if (!SHA256.test(String(entry.contractSha256 || ''))) {
      throw new Error(`templates[${index}].contractSha256 必须是 64 位 SHA-256`);
    }
    if (!/^https:\/\//i.test(String(entry.attachmentUrl || ''))) {
      throw new Error(`templates[${index}].attachmentUrl 必须是主管机构 HTTPS 原件地址`);
    }
  });

  manifest.acceptanceFixtures.forEach((fixture, index) => {
    const key = variantKey(fixture);
    if (coverageKey(fixtureCoverage(fixture)) !== coverageKey(catalogVariantMap.get(key).coverage)) {
      throw new Error(`验收 fixture coverage 与产品目录不一致：${key}`);
    }
    if (!hasEvidenceValue(fixturePayload(fixture))) {
      throw new Error(`acceptanceFixtures[${index}] 不能为空：${key}`);
    }
  });

  TOP_LEVEL_EVIDENCE_FILES.forEach(([fileKey, hashKey]) => (
    assertRelativeEvidenceFile(manifest, fileKey, hashKey, 'manifest')
  ));
  if (manifest.acceptanceFixturesFile || manifest.acceptanceFixturesSha256) {
    assertRelativeEvidenceFile(manifest, 'acceptanceFixturesFile', 'acceptanceFixturesSha256', 'manifest');
  }
  if (!/\.pdf$/i.test(String(manifest.signedApprovalFile || ''))) {
    throw new Error('signedApprovalFile 必须是 PDF 签字原件');
  }

  const attestation = manifest.humanAttestation && typeof manifest.humanAttestation === 'object'
    ? manifest.humanAttestation
    : {};
  if (attestation.kind !== 'tax_owner_hash_attestation') {
    throw new Error('humanAttestation.kind 必须为 tax_owner_hash_attestation');
  }
  if (!String(attestation.signedBy || '').trim()) {
    throw new Error('humanAttestation.signedBy 不能为空');
  }
  if (!Number.isFinite(Date.parse(attestation.signedAt || ''))) {
    throw new Error('humanAttestation.signedAt 必须是有效 ISO-8601 时间');
  }
  const expectedAttestation = {
    attestedContentSha256: attestationContentSha256(manifest),
    fieldCrosswalkSha256: String(manifest.fieldCrosswalkSha256 || ''),
    coordinatesIndexSha256: coordinatesIndexSha256(manifest),
    signedApprovalSha256: String(manifest.signedApprovalSha256 || '')
  };
  Object.entries(expectedAttestation).forEach(([key, expected]) => {
    if (!SHA256.test(String(attestation[key] || '')) || attestation[key] !== expected) {
      throw new Error(`humanAttestation.${key} 与当前证据内容不一致；期望 ${expected}`);
    }
  });
  return manifest;
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function run(binary, args) {
  const result = spawnSync(binary, args, { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) {
    throw new Error(`${binary} 执行失败：${String(result.stderr || result.stdout || '').trim()}`);
  }
  return result;
}

function toolVersion(binary, args) {
  const result = run(binary, args);
  return String(result.stdout || result.stderr || '').trim().split(/\r?\n/)[0];
}

function evidenceFile(root, relativePath) {
  const target = resolveOfficialEvidenceFile(root, relativePath);
  if (!target || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
    throw new Error(`证据文件不存在或越界：${relativePath}`);
  }
  return target;
}

function assertPinnedVersion(actual, expected, label) {
  if (!String(expected || '').trim() || actual !== String(expected).trim()) {
    throw new Error(`${label} 版本不一致：期望 ${expected || '(missing)'}，实际 ${actual || '(missing)'}`);
  }
}

function assertSignedApprovalText(text, manifest = {}) {
  const attestation = manifest.humanAttestation || {};
  const normalized = String(text || '').replace(/\s+/g, ' ').toLowerCase();
  const requiredValues = {
    attestedContentSha256: attestation.attestedContentSha256,
    fieldCrosswalkSha256: attestation.fieldCrosswalkSha256,
    coordinatesIndexSha256: attestation.coordinatesIndexSha256,
    signedBy: attestation.signedBy,
    signedAt: attestation.signedAt
  };
  const missing = Object.entries(requiredValues)
    .filter(([, value]) => !String(value || '').trim() || !normalized.includes(String(value).trim().toLowerCase()))
    .map(([key]) => key);
  if (missing.length) {
    throw new Error(`签字 PDF 文本层未绑定当前证据摘要：${missing.join(', ')}`);
  }
  return true;
}

function verifySignedApprovalText(manifest, evidenceRoot) {
  const pdfFile = evidenceFile(evidenceRoot, manifest.signedApprovalFile);
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sample-evidence-attestation-'));
  const outputFile = path.join(temporaryRoot, 'signed-approval.txt');
  try {
    run(pdfTextBin, ['-enc', 'UTF-8', pdfFile, outputFile]);
    if (!fs.existsSync(outputFile)) throw new Error('pdftotext 未生成签字文本');
    assertSignedApprovalText(fs.readFileSync(outputFile, 'utf8'), manifest);
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

function rerenderOfficialTemplates(manifest, evidenceRoot) {
  const libreOfficeVersion = toolVersion(libreOfficeBin, ['--version']);
  const popplerVersion = toolVersion(popplerBin, ['-v']);
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sample-evidence-render-'));
  try {
    manifest.templates.forEach((entry, index) => {
      const profile = entry.renderProfile || {};
      assertPinnedVersion(libreOfficeVersion, profile.toolchain?.libreOfficeVersion, 'LibreOffice');
      assertPinnedVersion(popplerVersion, profile.toolchain?.popplerVersion, 'Poppler');
      const officialFile = evidenceFile(evidenceRoot, entry.officialFile);
      const expectedPng = evidenceFile(evidenceRoot, entry.renderedImage);
      const variantRoot = path.join(tempRoot, String(index));
      fs.mkdirSync(variantRoot, { recursive: true });
      let pdfFile = officialFile;
      if (path.extname(officialFile).toLowerCase() !== '.pdf') {
        run(libreOfficeBin, ['--headless', '--convert-to', 'pdf', '--outdir', variantRoot, officialFile]);
        pdfFile = path.join(variantRoot, `${path.parse(officialFile).name}.pdf`);
        if (!fs.existsSync(pdfFile)) throw new Error(`LibreOffice 未生成 PDF：${entry.officialFile}`);
      }
      const crop = profile.cropBox || {};
      const output = profile.outputSize || {};
      const outputPrefix = path.join(variantRoot, 'rendered');
      run(popplerBin, [
        '-f', String(profile.page), '-l', String(profile.page),
        '-r', String(profile.dpi),
        '-x', String(crop.x), '-y', String(crop.y),
        '-W', String(crop.width), '-H', String(crop.height),
        '-scale-to-x', String(output.width), '-scale-to-y', String(output.height),
        '-singlefile', '-png', pdfFile, outputPrefix
      ]);
      const actualPng = `${outputPrefix}.png`;
      if (!fs.existsSync(actualPng)) throw new Error(`Poppler 未生成 PNG：${entry.templateKey}/${entry.variantKey}`);
      if (sha256File(actualPng) !== sha256File(expectedPng)) {
        throw new Error(`官方原件重渲染不一致：${entry.templateKey}/${entry.variantKey}`);
      }
    });
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function main() {
  if (!path.isAbsolute(rawManifest)) throw new Error('必须传入绝对路径 --manifest=<待验 v2 manifest>');
  if (!path.isAbsolute(rawOutput)) throw new Error('必须传入绝对路径 --output=<最终 manifest>');

  const manifestFile = path.resolve(rawManifest);
  const outputFile = path.resolve(rawOutput);
  if (manifestFile === outputFile) throw new Error('输入和输出 manifest 不能是同一文件');
  if (path.dirname(manifestFile) !== path.dirname(outputFile)) {
    throw new Error('输入和输出必须位于同一证据目录，打包命令不会复制或改写证据文件');
  }
  if (isInside(repositoryRoot, manifestFile) || isInside(repositoryRoot, outputFile)) {
    throw new Error('正式样票证据不得在代码仓库内打包');
  }
  if (!fs.existsSync(manifestFile) || !fs.statSync(manifestFile).isFile()) {
    throw new Error(`待验 manifest 不存在：${manifestFile}`);
  }
  if (fs.existsSync(outputFile)) throw new Error(`输出文件已存在，拒绝覆盖：${outputFile}`);

  const manifest = assertManifestEnvelope(JSON.parse(fs.readFileSync(manifestFile, 'utf8')));
  const status = collectOfficialCompareStatus({
    manifestPath: manifestFile,
    allowMissingBundleSha256: true,
    skipExternalTrustAnchorForPackaging: true
  });
  if (!status.ok) {
    console.error(JSON.stringify({
      ok: false,
      status: status.status,
      message: status.message,
      capabilityCount: status.manifestEvidence?.capabilities?.capabilityCount || 0,
      templateVariantCount: status.suppliedVariantKeys?.length || 0,
      fixtureCount: status.acceptanceFixtures?.fixtureCount || 0,
      missingVariantKeys: status.missingVariantKeys || [],
      localBackgroundIssues: status.localBackgroundIssues || [],
      variantBackgroundIssues: status.variantBackgroundIssues || [],
      variantBackgroundAssets: status.variantBackgroundAssets || {},
      missingLocalCoordinateCount: status.missingLocalCoordinateCount || 0,
      geometryComplete: status.geometryComplete === true,
      legacyUnverifiedCoordinateCount: status.legacyUnverifiedCoordinateCount || 0,
      candidateCoordinateCount: status.candidateCoordinateCount || 0,
      generatedVisualApprovedCoordinateCount: status.generatedVisualApprovedCoordinateCount || 0,
      agentApprovedCoordinateCount: status.agentApprovedCoordinateCount || 0,
      expectedVisibleCoordinateCount: status.expectedVisibleCoordinateCount || 0,
      officialAttestationPassed: status.officialAttestationPassed === true
    }, null, 2));
    process.exitCode = 1;
    return;
  }

  rerenderOfficialTemplates(manifest, path.dirname(manifestFile));
  verifySignedApprovalText(manifest, path.dirname(manifestFile));
  run(process.execPath, [
    path.join(__dirname, 'verify-sample-fixture-layout.js'),
    `--manifest=${manifestFile}`
  ]);
  const packaged = { ...manifest };
  packaged.evidenceBundleSha256 = evidenceBundleSha256(packaged);
  const temporaryFile = `${outputFile}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(temporaryFile, `${JSON.stringify(packaged, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    const packagedStatus = collectOfficialCompareStatus({
      manifestPath: temporaryFile,
      skipExternalTrustAnchorForPackaging: true
    });
    if (!packagedStatus.ok) throw new Error(`最终证据包复核失败：${packagedStatus.message}`);
    fs.renameSync(temporaryFile, outputFile);
  } catch (error) {
    fs.rmSync(temporaryFile, { force: true });
    throw error;
  }

  console.log(JSON.stringify({
    ok: true,
    outputFile,
    evidenceBundleSha256: packaged.evidenceBundleSha256,
    attestedContentSha256: packaged.humanAttestation.attestedContentSha256,
    coordinatesIndexSha256: packaged.humanAttestation.coordinatesIndexSha256,
    capabilityCount: status.manifestEvidence.capabilities.capabilityCount,
    templateVariantCount: status.suppliedVariantKeys.length,
    fixtureCount: status.acceptanceFixtures.fixtureCount,
    renderVerification: '已使用清单固定版本的 LibreOffice 与 Poppler 从官方原件重新渲染并逐变体核对 SHA-256'
  }, null, 2));
}

if (require.main === module) main();

module.exports = { assertManifestEnvelope, assertSignedApprovalText, main };
