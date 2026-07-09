'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { assertManifestEnvelope } = require('./pack-sample-evidence');
const {
  evidenceBundleSha256,
  expectedTemplateVariants,
  resolveOfficialEvidenceFile
} = require('../src/sample-template-service');

const SHA256 = /^[a-f0-9]{64}$/i;

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function variantId(value = {}) {
  return `${String(value.templateKey || '').trim()}::${String(value.variantKey || '').trim()}`;
}

function resolveRuntimeDestination(publicRoot, imagePath) {
  const relative = String(imagePath || '').replace(/^[/\\]+/, '').replace(/\\/g, '/');
  if (!/^assets\/invoice-samples\/official\/[a-z0-9][a-z0-9._-]*\.png$/i.test(relative)) {
    throw new Error(`运行底图必须位于 /assets/invoice-samples/official/*.png：${imagePath}`);
  }
  const root = path.resolve(publicRoot);
  const destination = path.resolve(root, ...relative.split('/'));
  if (!destination.startsWith(`${root}${path.sep}`)) throw new Error(`运行底图路径越界：${imagePath}`);
  return destination;
}

function buildInstallPlan({ manifest, expectedVariants, evidenceRoot, publicRoot }) {
  const entries = new Map((manifest.templates || []).map((item) => [variantId(item), item]));
  const destinations = new Map();
  const plan = [];
  for (const expected of expectedVariants) {
    const id = variantId(expected);
    const entry = entries.get(id);
    if (!entry) throw new Error(`正式证据缺少模板变体：${id}`);
    const source = resolveOfficialEvidenceFile(evidenceRoot, entry.renderedImage);
    if (!source || !fs.existsSync(source) || !fs.statSync(source).isFile()) {
      throw new Error(`正式规范化 PNG 不存在或路径不可信：${id}`);
    }
    const expectedSha256 = String(entry.renderedSha256 || '').toLowerCase();
    if (!SHA256.test(expectedSha256) || sha256File(source) !== expectedSha256) {
      throw new Error(`正式规范化 PNG 哈希不匹配：${id}`);
    }
    const destination = resolveRuntimeDestination(publicRoot, expected.template?.imagePath);
    const previous = destinations.get(destination.toLowerCase());
    if (previous && previous.sha256 !== expectedSha256) {
      throw new Error(`多个变体为同一运行底图声明了不同内容：${previous.id} / ${id}`);
    }
    if (!previous) {
      const record = { id, source, destination, sha256: expectedSha256 };
      destinations.set(destination.toLowerCase(), record);
      plan.push(record);
    }
  }
  if (entries.size !== expectedVariants.length) {
    throw new Error(`正式证据模板数量不匹配：期望 ${expectedVariants.length}，实际 ${entries.size}`);
  }
  return plan.sort((left, right) => left.destination.localeCompare(right.destination));
}

function installAssets({ manifestFile, publicRoot, trustAnchor = process.env.OFFICIAL_SAMPLE_BUNDLE_SHA256 }) {
  const absoluteManifest = path.resolve(manifestFile);
  const manifest = assertManifestEnvelope(JSON.parse(fs.readFileSync(absoluteManifest, 'utf8')));
  const actualBundleSha256 = evidenceBundleSha256(manifest);
  if (!SHA256.test(String(trustAnchor || '')) || actualBundleSha256 !== String(trustAnchor).toLowerCase()) {
    throw new Error('正式样票证据包与包外 OFFICIAL_SAMPLE_BUNDLE_SHA256 不一致');
  }
  const plan = buildInstallPlan({
    manifest,
    expectedVariants: expectedTemplateVariants(),
    evidenceRoot: path.dirname(absoluteManifest),
    publicRoot
  });
  const officialRoot = path.resolve(publicRoot, 'assets', 'invoice-samples', 'official');
  fs.rmSync(officialRoot, { recursive: true, force: true });
  fs.mkdirSync(officialRoot, { recursive: true });
  for (const item of plan) {
    fs.mkdirSync(path.dirname(item.destination), { recursive: true });
    fs.copyFileSync(item.source, item.destination, fs.constants.COPYFILE_EXCL);
    if (sha256File(item.destination) !== item.sha256) throw new Error(`运行底图复制后哈希不一致：${item.id}`);
  }
  const inventory = {
    schemaVersion: 1,
    artifactKind: 'official_sample_runtime_assets',
    evidenceBundleSha256: actualBundleSha256,
    assets: plan.map(({ id, destination, sha256 }) => ({
      variant: id,
      path: `/${path.relative(path.resolve(publicRoot), destination).replace(/\\/g, '/')}`,
      sha256
    }))
  };
  fs.writeFileSync(
    path.join(officialRoot, 'runtime-assets-manifest.json'),
    `${JSON.stringify(inventory, null, 2)}\n`,
    'utf8'
  );
  return inventory;
}

function option(name) {
  const prefix = `--${name}=`;
  return String(process.argv.slice(2).find((item) => item.startsWith(prefix)) || '').slice(prefix.length);
}

function main() {
  const manifestFile = option('manifest');
  const publicRoot = option('public-root');
  if (!path.isAbsolute(manifestFile) || !path.isAbsolute(publicRoot)) {
    throw new Error('必须传入绝对路径 --manifest=<v2 manifest> --public-root=<server/public>');
  }
  const result = installAssets({ manifestFile, publicRoot });
  console.log(JSON.stringify({ ok: true, assetCount: result.assets.length, evidenceBundleSha256: result.evidenceBundleSha256 }, null, 2));
}

if (require.main === module) main();

module.exports = { buildInstallPlan, installAssets, resolveRuntimeDestination };
