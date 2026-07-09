'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { expectedTemplateVariants } = require('../src/sample-template-service');

const SHA256 = /^[a-f0-9]{64}$/i;

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function option(name) {
  const prefix = `--${name}=`;
  return String(process.argv.slice(2).find((item) => item.startsWith(prefix)) || '').slice(prefix.length);
}

function regularFileInside(root, relativePath) {
  const absoluteRoot = path.resolve(root);
  const absolute = path.resolve(absoluteRoot, ...String(relativePath || '').replace(/\\/g, '/').split('/'));
  if (!absolute.startsWith(`${absoluteRoot}${path.sep}`)) throw new Error(`候选文件路径越界：${relativePath}`);
  const stat = fs.lstatSync(absolute);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`候选文件不是普通文件：${relativePath}`);
  return absolute;
}

function installGeneratedAssets({ inventoryFile, publicRoot }) {
  const absoluteInventory = path.resolve(inventoryFile);
  const inventoryRoot = path.dirname(absoluteInventory);
  const inventory = JSON.parse(fs.readFileSync(absoluteInventory, 'utf8'));
  const assets = Array.isArray(inventory.assets) ? inventory.assets : [];
  if (inventory.artifactKind !== 'sample_ai_candidate_inventory'
    || inventory.status !== 'unsigned'
    || Number(inventory.uniqueCandidateAssetCount) !== 33
    || assets.length !== 33) {
    throw new Error('生成样票候选清单必须明确为 unsigned，且精确包含 33 张资产');
  }

  const expected = new Map();
  for (const variant of expectedTemplateVariants()) {
    const imagePath = String(variant.template?.imagePath || '');
    if (!/^\/assets\/invoice-samples\/generated\/[a-z0-9][a-z0-9._-]*\.png$/i.test(imagePath)) {
      throw new Error(`运行模板不是 generated_visual_only 路径：${imagePath}`);
    }
    const name = path.basename(imagePath);
    if (!expected.has(name)) expected.set(name, []);
    expected.get(name).push(variant.variantKey);
  }
  if (expected.size !== 33) throw new Error(`运行模板应引用 33 张生成底图，实际 ${expected.size}`);

  const generatedRoot = path.resolve(publicRoot, 'assets', 'invoice-samples', 'generated');
  fs.rmSync(generatedRoot, { recursive: true, force: true });
  fs.mkdirSync(generatedRoot, { recursive: true });
  const installed = [];
  for (const asset of assets) {
    const name = path.basename(String(asset.expectedOfficialPath || ''));
    if (!expected.has(name) || !/^[a-z0-9][a-z0-9._-]*\.png$/i.test(name)) {
      throw new Error(`候选资产不属于当前 33 张运行底图：${name}`);
    }
    if (installed.some((item) => item.name === name)) throw new Error(`候选资产文件名重复：${name}`);
    const source = regularFileInside(inventoryRoot, asset.candidateFile);
    const expectedSha256 = String(asset.candidateSha256 || '').toLowerCase();
    if (!SHA256.test(expectedSha256) || sha256File(source) !== expectedSha256) {
      throw new Error(`候选资产哈希不匹配：${name}`);
    }
    const destination = path.join(generatedRoot, name);
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    installed.push({
      name,
      path: `/assets/invoice-samples/generated/${name}`,
      sha256: expectedSha256,
      sourceCandidateSha256: expectedSha256,
      variantKeys: [...expected.get(name)]
    });
  }
  const missing = [...expected.keys()].filter((name) => !installed.some((item) => item.name === name));
  if (missing.length) throw new Error(`生成底图缺失：${missing.join(', ')}`);

  const runtimeManifest = {
    schemaVersion: 1,
    artifactKind: 'generated_sample_runtime_assets',
    evidenceClass: 'visual_only',
    officialEvidence: false,
    sourceInventorySha256: sha256File(absoluteInventory),
    sourceArtifactKind: inventory.artifactKind,
    sourceGeneratedAt: inventory.generatedAt || '',
    warning: '生成底图仅用于样票视觉展示，不是税务机关官方票样或正式1:1证据。',
    assets: installed.sort((left, right) => left.name.localeCompare(right.name))
  };
  fs.writeFileSync(
    path.join(generatedRoot, 'runtime-assets-manifest.json'),
    `${JSON.stringify(runtimeManifest, null, 2)}\n`,
    'utf8'
  );
  return runtimeManifest;
}

function verifyGeneratedAssets({ publicRoot }) {
  const generatedRoot = path.resolve(publicRoot, 'assets', 'invoice-samples', 'generated');
  const manifestFile = path.join(generatedRoot, 'runtime-assets-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const assets = Array.isArray(manifest.assets) ? manifest.assets : [];
  if (manifest.artifactKind !== 'generated_sample_runtime_assets'
    || manifest.evidenceClass !== 'visual_only'
    || manifest.officialEvidence !== false
    || assets.length !== 33) {
    throw new Error('生成样票运行资产清单无效');
  }
  const expectedNames = new Set(expectedTemplateVariants().map((variant) => path.basename(
    String(variant.template?.imagePath || '')
  )));
  const names = new Set();
  for (const asset of assets) {
    const name = path.basename(String(asset.path || ''));
    if (names.has(name) || !expectedNames.has(name) || !SHA256.test(String(asset.sha256 || ''))) {
      throw new Error(`生成样票运行资产记录无效：${name}`);
    }
    names.add(name);
    const file = regularFileInside(generatedRoot, name);
    if (sha256File(file) !== String(asset.sha256).toLowerCase()) {
      throw new Error(`生成样票运行资产哈希不匹配：${name}`);
    }
  }
  if (names.size !== expectedNames.size || [...expectedNames].some((name) => !names.has(name))) {
    throw new Error('生成样票运行资产未精确覆盖当前 33 张模板底图');
  }
  const officialRoot = path.resolve(publicRoot, 'assets', 'invoice-samples', 'official');
  if (fs.existsSync(officialRoot) && fs.readdirSync(officialRoot).length) {
    throw new Error('当前 generated_visual_only 生产面不得混入 official 运行资产');
  }
  return { assetCount: names.size, manifestFile, officialEvidence: false, evidenceClass: 'visual_only' };
}

function main() {
  const inventoryFile = option('inventory');
  const publicRoot = option('public-root') || path.resolve(__dirname, '..', 'public');
  if (option('verify-only') === '1') {
    const result = verifyGeneratedAssets({ publicRoot });
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
    return;
  }
  if (!path.isAbsolute(inventoryFile) || !path.isAbsolute(publicRoot)) {
    throw new Error('必须传入绝对路径 --inventory=<candidate-inventory.json> --public-root=<server/public>');
  }
  const result = installGeneratedAssets({ inventoryFile, publicRoot });
  console.log(JSON.stringify({
    ok: true,
    evidenceClass: result.evidenceClass,
    officialEvidence: result.officialEvidence,
    assetCount: result.assets.length,
    publicRoot
  }, null, 2));
}

if (require.main === module) main();

module.exports = { installGeneratedAssets, verifyGeneratedAssets };
