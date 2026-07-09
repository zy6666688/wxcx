'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  attestationContentSha256,
  coordinatesIndexSha256,
  expectedCapabilities,
  expectedTemplateVariants,
  resolveOfficialEvidenceFile
} = require('../src/sample-template-service');
const { assertManifestEnvelope, assertSignedApprovalText } = require('../scripts/pack-sample-evidence');

const HASH = 'a'.repeat(64);

function manifestFixture() {
  const capabilities = expectedCapabilities().map((item) => ({
    coverageKey: item.coverageKey,
    coverage: item.coverage,
    templateVariants: item.templateVariants
  }));
  const variants = expectedTemplateVariants();
  const manifest = {
    schemaVersion: 2,
    evidenceClass: 'official_signed',
    fieldCrosswalkFile: 'official/contracts/field-crosswalk.json',
    fieldCrosswalkSha256: HASH,
    signedApprovalFile: 'official/contracts/signed-approval.pdf',
    signedApprovalSha256: HASH,
    capabilities,
    templates: variants.map((item, index) => ({
      templateKey: item.templateKey,
      variantKey: item.variantKey,
      coverage: item.coverage,
      attachmentUrl: 'https://www.chinatax.gov.cn/official/sample.pdf',
      officialFile: `official/${index}.pdf`,
      officialSha256: HASH,
      renderedImage: `official/rendered/${index}.png`,
      renderedSha256: HASH,
      coordinatesFile: `official/coordinates/${index}.json`,
      coordinatesSha256: HASH,
      renderVerificationFile: `official/render-verification/${index}.json`,
      renderVerificationSha256: HASH,
      downloadEvidenceFile: `official/download-evidence/${index}.json`,
      downloadEvidenceSha256: HASH,
      contractSha256: HASH
    })),
    acceptanceFixtures: variants.map((item) => ({
      templateKey: item.templateKey,
      variantKey: item.variantKey,
      coverage: item.coverage,
      values: {
        [item.template.fields[0].fieldPath]: 'X',
        'form.invoiceNumber': 'X'
      }
    }))
  };
  manifest.humanAttestation = {
    kind: 'tax_owner_hash_attestation',
    signedBy: 'tax-owner-a',
    signedAt: '2026-07-20T08:00:00.000Z',
    attestedContentSha256: attestationContentSha256(manifest),
    fieldCrosswalkSha256: manifest.fieldCrosswalkSha256,
    coordinatesIndexSha256: coordinatesIndexSha256(manifest),
    signedApprovalSha256: manifest.signedApprovalSha256
  };
  return manifest;
}

function rejects(change, pattern) {
  const manifest = manifestFixture();
  change(manifest);
  assert.throws(() => assertManifestEnvelope(manifest), pattern);
}

const valid = manifestFixture();
const before = JSON.stringify(valid);
assert.equal(assertManifestEnvelope(valid), valid);
assert.equal(JSON.stringify(valid), before, '结构预检不得改写或创造证据');
assert.equal(valid.capabilities.length, 35);
assert.equal(valid.templates.length, 36);
assert.equal(valid.acceptanceFixtures.length, 36);
assert.equal(assertSignedApprovalText([
  valid.humanAttestation.attestedContentSha256,
  valid.humanAttestation.fieldCrosswalkSha256,
  valid.humanAttestation.coordinatesIndexSha256,
  valid.humanAttestation.signedBy,
  valid.humanAttestation.signedAt
].join('\n'), valid), true);
assert.throws(
  () => assertSignedApprovalText(valid.humanAttestation.attestedContentSha256, valid),
  /fieldCrosswalkSha256/
);

rejects((manifest) => { manifest.schemaVersion = '2'; }, /严格为数字 2/);
rejects((manifest) => { delete manifest.evidenceClass; }, /evidenceClass/);
rejects((manifest) => {
  manifest.artifactKind = 'sample_evidence_candidate';
  manifest.candidateVersion = 1;
  manifest.status = 'unsigned';
}, /候选证据格式/);
rejects((manifest) => { manifest.capabilities[34] = manifest.capabilities[0]; }, /存在重复项/);
rejects((manifest) => { manifest.templates[35] = manifest.templates[0]; }, /存在重复项/);
rejects((manifest) => { manifest.acceptanceFixtures[0].values = {}; }, /不能为空/);
rejects((manifest) => { manifest.templates[0].officialFile = 'C:\\outside.pdf'; }, /official\/ 前缀/);
rejects((manifest) => { manifest.templates[0].renderedImage = 'rendered/0.png'; }, /official\/ 前缀/);
rejects((manifest) => { manifest.templates[0].renderedImage = 'official/candidate/0.png'; }, /candidate/);
rejects((manifest) => { manifest.templates[0].renderedImage = 'official/0.candidate.png'; }, /candidate/);
rejects((manifest) => { manifest.signedApprovalSha256 = 'not-a-hash'; }, /64 位 SHA-256/);
rejects((manifest) => { delete manifest.humanAttestation; }, /humanAttestation.kind/);
rejects((manifest) => { manifest.humanAttestation.kind = 'human'; }, /tax_owner_hash_attestation/);
rejects((manifest) => { manifest.humanAttestation.signedBy = ''; }, /signedBy/);
rejects((manifest) => { manifest.humanAttestation.signedAt = 'not-a-date'; }, /signedAt/);
rejects((manifest) => {
  manifest.templates[0].coordinatesSha256 = 'b'.repeat(64);
  manifest.humanAttestation.attestedContentSha256 = attestationContentSha256(manifest);
}, /coordinatesIndexSha256/);
rejects((manifest) => { manifest.releaseNote = 'tampered'; }, /attestedContentSha256/);
rejects((manifest) => { manifest.humanAttestation.signedApprovalSha256 = 'b'.repeat(64); }, /signedApprovalSha256/);

const symlinkRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sample-evidence-root-'));
const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sample-evidence-outside-'));
try {
  fs.mkdirSync(path.join(symlinkRoot, 'official'), { recursive: true });
  fs.writeFileSync(path.join(outsideRoot, 'escaped.json'), '{}');
  fs.symlinkSync(outsideRoot, path.join(symlinkRoot, 'official', 'escaped'), 'junction');
  assert.equal(
    resolveOfficialEvidenceFile(symlinkRoot, 'official/escaped/escaped.json'),
    '',
    '证据路径不得通过符号链接逃出证据根目录'
  );
} finally {
  fs.rmSync(symlinkRoot, { recursive: true, force: true });
  fs.rmSync(outsideRoot, { recursive: true, force: true });
}

const layoutRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sample-layout-artifacts-'));
try {
  const manifest = manifestFixture();
  const backgroundFile = path.join(layoutRoot, 'official', 'background.png');
  fs.mkdirSync(path.dirname(backgroundFile), { recursive: true });
  fs.writeFileSync(backgroundFile, Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  ));
  manifest.templates.forEach((template) => {
    template.renderedImage = 'official/background.png';
    template.renderProfile = { outputSize: { width: 256, height: 128 } };
  });
  const manifestFile = path.join(layoutRoot, 'manifest.json');
  const artifactsDir = path.join(layoutRoot, 'artifacts');
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const script = path.join(__dirname, '..', 'scripts', 'verify-sample-fixture-layout.js');
  const result = spawnSync(process.execPath, [
    script,
    `--manifest=${manifestFile}`,
    `--artifacts-dir=${artifactsDir}`
  ], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readdirSync(artifactsDir).filter((file) => file.endsWith('.png')).length, 36);
  const report = JSON.parse(fs.readFileSync(path.join(artifactsDir, 'layout-report.json'), 'utf8'));
  assert.equal(report.ok, true);
  assert.equal(report.fixtureCount, 36);
  assert.equal(report.reports.length, 36);

  const relative = spawnSync(process.execPath, [
    script,
    `--manifest=${manifestFile}`,
    '--artifacts-dir=relative-artifacts'
  ], { encoding: 'utf8' });
  assert.notEqual(relative.status, 0);
  assert.match(relative.stderr, /绝对外部路径/);

  const internal = spawnSync(process.execPath, [
    script,
    `--manifest=${manifestFile}`,
    `--artifacts-dir=${path.join(__dirname, 'layout-artifacts')}`
  ], { encoding: 'utf8' });
  assert.notEqual(internal.status, 0);
  assert.match(internal.stderr, /代码仓库外/);
} finally {
  fs.rmSync(layoutRoot, { recursive: true, force: true });
}

console.log('sample evidence packer test passed');
