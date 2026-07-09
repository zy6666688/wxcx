'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tax-catalog-test-'));
const searchCatalogFile = path.join(root, 'search-catalog.json');
process.env.TAX_CLASSIFICATION_CATALOG_FILE = searchCatalogFile;
fs.writeFileSync(searchCatalogFile, JSON.stringify({
  metadata: {
    version: 'test',
    importedAt: '2026-07-10T00:00:00.000Z',
    sourceType: 'public_candidate',
    sourceUrl: 'https://example.com/public-candidate.xlsx'
  },
  items: [
    { code: '3010100000000000000', name: '陆路运输服务', shortName: '运输服务', description: '道路货物运输' },
    { code: '3040303020000000000', name: '广告代理服务', description: '广告媒介安排', taxRate: '6%' },
    { code: '3050100000000000000', name: '工程服务', shortName: '建筑服务', description: '建筑施工' }
  ]
}), 'utf8');

const {
  inspectTaxClassificationCatalog,
  inspectTaxClassificationEvidence,
  searchTaxClassificationCatalog,
  searchTaxClassificationCatalogPage,
  taxCatalogEvidenceContentSha256
} = require('../src/tax-classification-catalog');
assert.equal(searchTaxClassificationCatalog('运输')[0].taxClassificationCode, '3010100000000000000');
assert.equal(searchTaxClassificationCatalog('建筑')[0].taxClassificationCode, '3050100000000000000');
assert.equal(searchTaxClassificationCatalog('3010100000000000000')[0].mappingConfidence, 1);
assert.equal(searchTaxClassificationCatalog('运输')[0].catalogSourceType, 'public_candidate');
assert.match(searchTaxClassificationCatalog('运输')[0].riskNote, /公共候选目录/);
assert.equal(searchTaxClassificationCatalog('广告代理服务')[0].defaultTaxRate, '6%');
const fullCatalogPage = searchTaxClassificationCatalogPage('', { limit: 1 });
assert.equal(fullCatalogPage.results.length, 1);
assert.equal(fullCatalogPage.total, 3);
assert.equal(fullCatalogPage.hasMore, true);
assert.equal(searchTaxClassificationCatalogPage('30101', { limit: 10 }).results[0].taxClassificationCode, '3010100000000000000');

const importer = path.join(__dirname, '..', 'scripts', 'import-tax-classification-catalog.js');
const screenshot = path.join(root, 'platform-version.png');
fs.writeFileSync(screenshot, Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XvZ9AAAAAElFTkSuQmCC',
  'base64'
));
const jpegScreenshot = path.join(root, 'platform-version.jpg');
const pdfScreenshot = path.join(root, 'platform-version.pdf');
const invalidScreenshot = path.join(root, 'platform-version-invalid.png');
fs.writeFileSync(jpegScreenshot, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
fs.writeFileSync(pdfScreenshot, Buffer.from('%PDF-1.4\n%%EOF\n'));
fs.writeFileSync(invalidScreenshot, Buffer.from('not an image'));

function catalogCsv(count, extraRows = []) {
  return [
    '税收分类编码,商品和服务名称,简称',
    ...Array.from({ length: count }, (_, index) => (
      `3${String(index + 1).padStart(18, '0')},测试服务${index + 1},测试服务`
    )),
    ...extraRows
  ].join('\n');
}

function importCatalog(name, options = {}) {
  const source = path.join(root, `${name}.csv`);
  const output = path.join(root, `${name}.candidate.json`);
  const manifest = path.join(root, `${name}.evidence.json`);
  fs.writeFileSync(source, options.content || catalogCsv(options.count ?? 1001), 'utf8');
  const args = [importer, source];
  if (options.includeVersion !== false) args.push(`--version=${options.version || 'test-version'}`);
  if (options.sourceType) args.push(`--source-type=${options.sourceType}`);
  args.push(
    `--source-url=${options.sourceUrl || 'https://qingdao.chinatax.gov.cn/official/catalog'}`,
    `--exported-at=${options.exportedAt || new Date(Date.now() - 60_000).toISOString()}`,
    `--operator=${options.operator || '测试税务经办人'}`,
    `--version-screenshot=${options.versionScreenshot || screenshot}`,
    `--evidence-manifest=${manifest}`
  );
  const result = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env: { ...process.env, TAX_CLASSIFICATION_CATALOG_FILE: output }
  });
  return { result, source, output, manifest };
}

const imported = importCatalog('valid');
assert.equal(imported.result.status, 0, imported.result.stderr);
const importedCatalog = JSON.parse(fs.readFileSync(imported.output, 'utf8'));
assert.equal(importedCatalog.metadata.itemCount, 1001);
assert.equal(importedCatalog.metadata.sourceRowCount, 1001);
assert.equal(importedCatalog.metadata.acceptedCount, 1001);
assert.equal(importedCatalog.metadata.rejectedCount, 0);
assert.equal(importedCatalog.metadata.duplicateCount, 0);
assert.equal(importedCatalog.items[0].code, '3000000000000000001');
assert.match(importedCatalog.metadata.sourceSha256, /^[a-f0-9]{64}$/);
assert.match(importedCatalog.metadata.catalogSha256, /^[a-f0-9]{64}$/);
assert.equal(inspectTaxClassificationCatalog(importedCatalog).ok, true);
assert.equal(inspectTaxClassificationEvidence(importedCatalog, {
  catalogFile: imported.output,
  manifestFile: imported.manifest
}).ok, true);

assert.equal(inspectTaxClassificationEvidence(importedCatalog, {
  catalogFile: imported.output,
  manifestFile: imported.manifest,
  nodeEnv: 'production',
  productMode: 'sample_only',
  expectedManifestSha256: '0'.repeat(64),
  ownerAllowlist: ['tax-owner-a']
}).ok, false, 'production must reject unsigned v1 catalog evidence');

const unsignedManifestContent = fs.readFileSync(imported.manifest, 'utf8');
const formalManifest = JSON.parse(unsignedManifestContent);
formalManifest.manifestVersion = 2;
const taxOwnerPdf = path.join(root, 'tax-catalog-owner-approval.pdf');
fs.writeFileSync(taxOwnerPdf, Buffer.from('%PDF-1.4\n%%EOF\n'));
formalManifest.attestedContentSha256 = taxCatalogEvidenceContentSha256(formalManifest);
formalManifest.taxOwnerAttestation = {
  role: 'tax_catalog_owner',
  reference: 'TAX-CATALOG-2026-001',
  approvedBy: 'tax-owner-a',
  approvedAt: new Date(Date.now() - 30_000).toISOString(),
  attestedContentSha256: formalManifest.attestedContentSha256,
  signedApprovalFile: path.basename(taxOwnerPdf),
  signedApprovalSha256: crypto.createHash('sha256').update(fs.readFileSync(taxOwnerPdf)).digest('hex')
};
fs.writeFileSync(imported.manifest, `${JSON.stringify(formalManifest, null, 2)}\n`);
const formalManifestSha256 = crypto.createHash('sha256').update(fs.readFileSync(imported.manifest)).digest('hex');
const formalOptions = {
  catalogFile: imported.output,
  manifestFile: imported.manifest,
  nodeEnv: 'production',
  productMode: 'sample_only',
  expectedManifestSha256: formalManifestSha256,
  ownerAllowlist: ['tax-owner-a']
};
assert.equal(inspectTaxClassificationEvidence(importedCatalog, formalOptions).ok, true);
assert.equal(inspectTaxClassificationEvidence(importedCatalog, {
  ...formalOptions, expectedManifestSha256: '0'.repeat(64)
}).ok, false, 'package-internal hashes cannot replace the external manifest anchor');
assert.equal(inspectTaxClassificationEvidence(importedCatalog, {
  ...formalOptions, ownerAllowlist: ['different-tax-owner']
}).ok, false, 'tax owner must be independently allowlisted');
fs.writeFileSync(imported.manifest, unsignedManifestContent);

for (const [name, versionScreenshot] of [['jpeg-screenshot', jpegScreenshot], ['pdf-screenshot', pdfScreenshot]]) {
  const formatImport = importCatalog(name, { versionScreenshot });
  assert.equal(formatImport.result.status, 0, formatImport.result.stderr);
}

const badScreenshotImport = importCatalog('bad-screenshot', { versionScreenshot: invalidScreenshot });
assert.notEqual(badScreenshotImport.result.status, 0);
assert.match(badScreenshotImport.result.stderr, /PNG、JPEG 或 PDF/);
assert.equal(fs.existsSync(badScreenshotImport.output), false);
assert.equal(fs.existsSync(badScreenshotImport.manifest), false);

const relativeSource = path.join(root, 'relative-source.csv');
const relativeOutput = path.join(root, 'relative-source.candidate.json');
const relativeManifest = path.join(root, 'relative-source.evidence.json');
fs.writeFileSync(relativeSource, catalogCsv(1001), 'utf8');
const relativeImport = spawnSync(process.execPath, [
  importer,
  path.basename(relativeSource),
  '--version=test-version',
  '--source-url=https://qingdao.chinatax.gov.cn/official/catalog',
  `--exported-at=${new Date(Date.now() - 60_000).toISOString()}`,
  '--operator=测试税务经办人',
  `--version-screenshot=${screenshot}`,
  `--evidence-manifest=${relativeManifest}`
], {
  cwd: root,
  encoding: 'utf8',
  env: { ...process.env, TAX_CLASSIFICATION_CATALOG_FILE: relativeOutput }
});
assert.notEqual(relativeImport.status, 0);
assert.match(relativeImport.stderr, /原始导出文件必须使用仓库外绝对路径/);

const undersizedCatalog = importCatalog('undersized', { count: 1000 });
assert.notEqual(undersizedCatalog.result.status, 0);
assert.match(undersizedCatalog.result.stderr, /至少需要 1001 条/);
assert.equal(fs.existsSync(undersizedCatalog.output), false);
assert.equal(fs.existsSync(undersizedCatalog.manifest), false);

const invalidCatalog = importCatalog('invalid', {
  content: `${catalogCsv(1001)}\n123,无效服务,无效服务`
});
assert.notEqual(invalidCatalog.result.status, 0);
assert.match(invalidCatalog.result.stderr, /存在 1 条无效数据/);
assert.equal(fs.existsSync(invalidCatalog.output), false);
assert.equal(fs.existsSync(invalidCatalog.manifest), false);

const conflictingDuplicate = importCatalog('conflicting-duplicate', {
  content: `${catalogCsv(1001)}\n3000000000000000001,冲突名称,测试服务`
});
assert.notEqual(conflictingDuplicate.result.status, 0);
assert.match(conflictingDuplicate.result.stderr, /内容不一致的重复记录/);
assert.equal(fs.existsSync(conflictingDuplicate.output), false);
assert.equal(fs.existsSync(conflictingDuplicate.manifest), false);

const identicalDuplicate = importCatalog('identical-duplicate', {
  content: `${catalogCsv(1001)}\n3000000000000000001,测试服务1,测试服务`
});
assert.equal(identicalDuplicate.result.status, 0, identicalDuplicate.result.stderr);
const identicalCatalog = JSON.parse(fs.readFileSync(identicalDuplicate.output, 'utf8'));
assert.equal(identicalCatalog.metadata.itemCount, 1001);
assert.equal(identicalCatalog.metadata.sourceRowCount, 1002);
assert.equal(identicalCatalog.metadata.acceptedCount, 1001);
assert.equal(identicalCatalog.metadata.duplicateCount, 1);

const missingVersion = importCatalog('missing-version', { includeVersion: false });
assert.notEqual(missingVersion.result.status, 0);
assert.match(missingVersion.result.stderr, /必须填写 --version/);
assert.equal(fs.existsSync(missingVersion.output), false);
assert.equal(fs.existsSync(missingVersion.manifest), false);

const invalidSource = importCatalog('invalid-source', { sourceUrl: 'https://example.com/catalog' });
assert.notEqual(invalidSource.result.status, 0);
assert.match(invalidSource.result.stderr, /chinatax\.gov\.cn/);
assert.equal(fs.existsSync(invalidSource.output), false);
assert.equal(fs.existsSync(invalidSource.manifest), false);

const publicCandidate = importCatalog('public-candidate', {
  sourceType: 'public_candidate',
  sourceUrl: 'https://example.com/catalog.xlsx',
  content: [
    '税收分类编码,商品和服务名称,简称,编码状态,汇总项',
    ...Array.from({ length: 1001 }, (_, index) => (
      `3${String(index + 1).padStart(18, '0')},测试服务${index + 1},测试服务,Y,N`
    )),
    '3999999999999999998,停用服务,停用服务,N,N',
    '3999999999999999999,汇总服务,汇总服务,Y,Y'
  ].join('\n')
});
assert.equal(publicCandidate.result.status, 0, publicCandidate.result.stderr);
const publicCatalog = JSON.parse(fs.readFileSync(publicCandidate.output, 'utf8'));
assert.equal(publicCatalog.metadata.sourceType, 'public_candidate');
assert.equal(publicCatalog.metadata.itemCount, 1001);
assert.equal(publicCatalog.metadata.rawRowCount, 1003);
assert.equal(publicCatalog.metadata.skippedInactiveCount, 1);
assert.equal(publicCatalog.metadata.skippedSummaryCount, 1);
assert.equal(inspectTaxClassificationCatalog(publicCatalog).usable, true);
assert.equal(inspectTaxClassificationCatalog(publicCatalog).ok, false);
assert.equal(inspectTaxClassificationCatalog(publicCatalog).trustLevel, 'public_candidate');

const platformHeaderCatalog = importCatalog('platform-header', {
  content: [
    'Sphfwssflhbbm,Hwhlwmc,Sm,Zzsslhzzsl,Zt,Sfhzx',
    ...Array.from({ length: 1001 }, (_, index) => (
      `3${String(index + 1).padStart(18, '0')},平台服务${index + 1},平台说明,6%,Y,N`
    ))
  ].join('\n')
});
assert.equal(platformHeaderCatalog.result.status, 0, platformHeaderCatalog.result.stderr);
const platformCatalog = JSON.parse(fs.readFileSync(platformHeaderCatalog.output, 'utf8'));
assert.equal(platformCatalog.metadata.itemCount, 1001);
assert.equal(platformCatalog.items[0].name, '平台服务1');
assert.equal(platformCatalog.items[0].description, '平台说明');
assert.equal(platformCatalog.items[0].taxRate, '6%');

for (const [field, value] of [
  ['version', 'changed-version'],
  ['sourceSha256', 'b'.repeat(64)],
  ['catalogSha256', 'c'.repeat(64)]
]) {
  const changed = JSON.parse(JSON.stringify(importedCatalog));
  changed.metadata[field] = value;
  assert.equal(inspectTaxClassificationEvidence(changed, {
    catalogFile: imported.output,
    manifestFile: imported.manifest
  }).ok, false, `${field} binding changes must fail`);
}

const originalManifestContent = fs.readFileSync(imported.manifest, 'utf8');
for (const [field, value] of [['operator', ''], ['exportedAt', 'not-an-iso-time']]) {
  const changedManifest = JSON.parse(originalManifestContent);
  changedManifest[field] = value;
  fs.writeFileSync(imported.manifest, JSON.stringify(changedManifest));
  assert.equal(inspectTaxClassificationEvidence(importedCatalog, {
    catalogFile: imported.output,
    manifestFile: imported.manifest
  }).ok, false, `${field} evidence is required`);
}
fs.writeFileSync(imported.manifest, originalManifestContent);

const originalSourceContent = fs.readFileSync(imported.source);
fs.appendFileSync(imported.source, Buffer.from('tampered'));
assert.equal(inspectTaxClassificationEvidence(importedCatalog, {
  catalogFile: imported.output,
  manifestFile: imported.manifest
}).ok, false, 'source export hash must be recalculated from the actual file');
fs.writeFileSync(imported.source, originalSourceContent);

const originalCatalogContent = fs.readFileSync(imported.output);
fs.appendFileSync(imported.output, Buffer.from(' '));
assert.equal(inspectTaxClassificationEvidence(importedCatalog, {
  catalogFile: imported.output,
  manifestFile: imported.manifest
}).ok, false, 'candidate catalog hash must be recalculated from the actual file');
fs.writeFileSync(imported.output, originalCatalogContent);

fs.appendFileSync(screenshot, Buffer.from('tampered'));
assert.equal(inspectTaxClassificationEvidence(importedCatalog, {
  catalogFile: imported.output,
  manifestFile: imported.manifest
}).ok, false, 'version screenshot hash must be recalculated from the actual file');

const invalidMagicManifest = JSON.parse(originalManifestContent);
fs.writeFileSync(screenshot, Buffer.from('still-not-an-image'));
invalidMagicManifest.files.versionScreenshot.sha256 = crypto.createHash('sha256')
  .update(fs.readFileSync(screenshot))
  .digest('hex');
fs.writeFileSync(imported.manifest, JSON.stringify(invalidMagicManifest));
const invalidMagicEvidence = inspectTaxClassificationEvidence(importedCatalog, {
  catalogFile: imported.output,
  manifestFile: imported.manifest
});
assert.equal(invalidMagicEvidence.ok, false, 'matching hash cannot make a non-image screenshot valid');
assert.equal(invalidMagicEvidence.versionEvidence.ok, false);

fs.rmSync(root, { recursive: true, force: true });
console.log('tax classification catalog test passed');
