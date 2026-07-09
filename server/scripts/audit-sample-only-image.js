'use strict';

const { spawnSync } = require('node:child_process');

const image = String(process.env.SAMPLE_ONLY_IMAGE || process.argv[2] || '').trim();
if (!image) {
  console.error('SAMPLE_ONLY_IMAGE is required');
  process.exit(1);
}

function run(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0) {
    console.error(result.stdout || '');
    console.error(result.stderr || '');
    process.exit(result.status || 1);
  }
  return result.stdout;
}

const forbiddenPaths = run([
  'run', '--rm', '--entrypoint', 'sh', image, '-c',
  [
    "find /app/server -path '/app/server/node_modules' -prune -o -type f -print",
    "| grep -E '/(test|research|automation|agent|vm|hyper-v|full|import-json|import-app-state)(/|\\.|-)|/(attachment-service|invoice-request-query|file-response|execution-permit|invoice-job|invoice-lifecycle|invoice-inventory|payment-service|tax-reporting|tax-control|tax-terminal|tax-portal|invoice-issuer-adapter|issuance-events|subscription-message|subscription-billing-service|seller-profile-service|client-message-service|knowledge-routes|invoice-request-builder|tenant-ops-service|batch-service|invoice-request-decorator)(\\.js)?$'",
    "| grep -Ev '/src/ops/test-(postgres|redis|s3|clamav)\\.js$'",
    '|| true'
  ].join(' ')
]).trim().split(/\r?\n/).filter(Boolean);

const forbiddenSampleAssets = run([
  'run', '--rm', '--entrypoint', 'sh', image, '-c',
  [
    "find /app/server/public/assets/invoice-samples -type f -print 2>/dev/null",
    "| grep -Ev '/generated/(runtime-assets-manifest\\.json|[a-z0-9][a-z0-9._-]*\\.png)$'",
    '|| true'
  ].join(' ')
]).trim().split(/\r?\n/).filter(Boolean);

const unexpectedOfficialAssets = run([
  'run', '--rm', '--entrypoint', 'sh', image, '-c',
  "find /app/server/public/assets/invoice-samples/official -type f -print 2>/dev/null || true"
]).trim().split(/\r?\n/).filter(Boolean);

const runtimeProbe = String.raw`
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
require('./src/server.js');
const local = Object.keys(require.cache)
  .filter((file) => file.startsWith('/app/server/src/'))
  .map((file) => path.relative('/app/server/src', file).replace(/\\/g, '/'));
const banned = local.filter((name) => /(^|\/)(?:full\/|attachment-service\.js$|invoice-request-query\.js$|file-response\.js$|automation-|execution-permit|invoice-job|invoice-lifecycle|invoice-inventory|payment|tax-reporting|tax-control|tax-terminal|tax-portal|vm-|control-center-command|subscription-billing-service\.js$|seller-profile-service\.js$|client-message-service\.js$|knowledge-routes\.js$|invoice-request-builder\.js$|tenant-ops-service\.js$|batch-service\.js$|invoice-request-decorator\.js$)/.test(name));
const remainingRiskModules = local.filter((name) => /(^|\/)(?:invoice-request-factory\.js|invoice-memory-service\.js)$/.test(name));
const forbiddenDependencies = ['react', 'react-dom', 'vite', 'tdesign-react', 'tdesign-icons-react'].filter((name) => {
  try { require.resolve(name); return true; } catch { return false; }
});
const packageJson = JSON.parse(fs.readFileSync('/app/server/package.json', 'utf8'));
const packageIssues = [];
const artifactContract = require('./src/runtime-artifact-contract');
if (!artifactContract.isImmutableSampleOnlyArtifact()) packageIssues.push('immutable_sample_only_contract');
if (packageJson.quchuangRuntimeArtifact?.artifactKind !== 'server_runtime_sample_only'
  || packageJson.quchuangRuntimeArtifact?.buildChannel !== 'production_sample_only'
  || packageJson.quchuangRuntimeArtifact?.productMode !== 'sample_only') {
  packageIssues.push('runtime_package_contract');
}
if (packageJson.devDependencies) packageIssues.push('devDependencies');
const allowedScripts = new Set(['start', 'db:migrate', 'ready:check']);
for (const script of Object.keys(packageJson.scripts || {})) if (!allowedScripts.has(script)) packageIssues.push('script:' + script);
const immutableConfigIssues = require('./src/runtime-config').validateRuntimeConfig().errors
  .filter((message) => message.includes('production_sample_only') || message.includes('NODE_ENV=production'));
if (!immutableConfigIssues.length) packageIssues.push('sample_build_allows_non_production_node_env');
const rbacSource = fs.readFileSync('/app/server/src/rbac-service.js', 'utf8');
if (/x-admin-key|searchParams\.get\(['"]adminKey['"]\)|input\.adminKey/.test(rbacSource)) packageIssues.push('rbac_admin_key_surface');
const manifestFile = '/app/server/runtime-file-manifest.json';
const digestFile = '/app/server/runtime-file-manifest.sha256';
const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
const digest = crypto.createHash('sha256').update(fs.readFileSync(manifestFile)).digest('hex');
const expectedDigest = fs.readFileSync(digestFile, 'utf8').trim().split(/\s+/)[0];
const integrityIssues = [];
const actualFiles = [];
function collectFiles(current, root, target, skipNodeModules = false) {
  const stat = fs.lstatSync(current);
  if (stat.isSymbolicLink()) {
    integrityIssues.push('symlink:' + path.relative(root, current).replace(/\\/g, '/'));
    return;
  }
  if (stat.isDirectory()) {
    if (skipNodeModules && current === path.join(root, 'node_modules')) return;
    for (const entry of fs.readdirSync(current).sort()) collectFiles(path.join(current, entry), root, target, skipNodeModules);
    return;
  }
  const relative = path.relative(root, current).replace(/\\/g, '/');
  if (!['runtime-file-manifest.json', 'runtime-file-manifest.sha256'].includes(relative)) target.push(relative);
}
collectFiles('/app/server', '/app/server', actualFiles, true);
const manifestFiles = (manifest.files || []).map((entry) => entry.path);
if (new Set(manifestFiles).size !== manifestFiles.length) integrityIssues.push('manifest_duplicate_path');
for (const relative of actualFiles) if (!manifestFiles.includes(relative)) integrityIssues.push('unmanifested:' + relative);
for (const relative of manifestFiles) if (!actualFiles.includes(relative)) integrityIssues.push('unlisted_missing:' + relative);
if (digest !== expectedDigest) integrityIssues.push('manifest_digest');
for (const entry of manifest.files || []) {
  const file = path.join('/app/server', entry.path);
  if (!fs.existsSync(file)) { integrityIssues.push('missing:' + entry.path); continue; }
  const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (actual !== entry.sha256 || fs.statSync(file).size !== Number(entry.size)) integrityIssues.push('hash:' + entry.path);
}
const actualUtilityFiles = [];
collectFiles('/app/utils', '/app/utils', actualUtilityFiles, false);
const manifestUtilityEntries = manifest.externalFiles && Array.isArray(manifest.externalFiles.utils)
  ? manifest.externalFiles.utils
  : [];
const manifestUtilityFiles = manifestUtilityEntries.map((entry) => entry.path);
if (new Set(manifestUtilityFiles).size !== manifestUtilityFiles.length) integrityIssues.push('utils_manifest_duplicate_path');
for (const relative of actualUtilityFiles) if (!manifestUtilityFiles.includes(relative)) integrityIssues.push('utils_unmanifested:' + relative);
for (const relative of manifestUtilityFiles) if (!actualUtilityFiles.includes(relative)) integrityIssues.push('utils_unlisted_missing:' + relative);
for (const entry of manifestUtilityEntries) {
  const file = path.join('/app/utils', entry.path);
  if (!fs.existsSync(file)) { integrityIssues.push('utils_missing:' + entry.path); continue; }
  const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (actual !== entry.sha256 || fs.statSync(file).size !== Number(entry.size)) integrityIssues.push('utils_hash:' + entry.path);
}
console.log(JSON.stringify({ local: [...new Set(local)].sort(), banned, remainingRiskModules, forbiddenDependencies, packageIssues, integrityIssues }));
if (banned.length || forbiddenDependencies.length || packageIssues.length || integrityIssues.length) process.exit(17);
`;
const probe = spawnSync('docker', [
  'run', '--rm', '--entrypoint', 'node',
  '-e', 'NODE_ENV=development',
  '-e', 'PRODUCT_MODE=sample_only',
  '-e', 'BUILD_CHANNEL=production_sample_only',
  image, '-e', runtimeProbe
], { encoding: 'utf8' });

let moduleReport = {};
try {
  moduleReport = JSON.parse((probe.stdout || '').trim().split(/\r?\n/).filter(Boolean).at(-1) || '{}');
} catch {
  moduleReport = { parseError: true, stdout: probe.stdout };
}

const dockerCli = run([
  'run', '--rm', '--entrypoint', 'sh', image, '-c',
  'command -v docker || true'
]).trim();

function immutableModeProbe(environment, expectedError) {
  const source = `
const contract = require('./src/runtime-artifact-contract');
const report = require('./src/runtime-config').validateRuntimeConfig();
const ok = contract.isImmutableSampleOnlyArtifact()
  && contract.isSampleOnlyBuild()
  && report.modes.product === 'sample_only'
  && report.errors.includes(${JSON.stringify(expectedError)});
console.log(JSON.stringify({ ok, errors: report.errors.filter((item) => item.startsWith('IMMUTABLE_')) }));
if (!ok) process.exit(21);
`;
  const args = ['run', '--rm', '--entrypoint', 'node', '-e', 'NODE_ENV=production'];
  for (const [name, value] of Object.entries(environment)) args.push('-e', `${name}=${value}`);
  args.push(image, '-e', source);
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0) return String(result.stderr || result.stdout || '').trim() || 'probe_failed';
  return '';
}

const modeOverrideIssues = [
  immutableModeProbe({ BUILD_CHANNEL: 'production_sample_only', PRODUCT_MODE: 'full' }, 'IMMUTABLE_SAMPLE_ONLY_PRODUCT_MODE_MISMATCH'),
  immutableModeProbe({ BUILD_CHANNEL: 'full', PRODUCT_MODE: 'sample_only' }, 'IMMUTABLE_SAMPLE_ONLY_BUILD_CHANNEL_MISMATCH')
].filter(Boolean);

const issues = {
  forbiddenPaths,
  forbiddenSampleAssets,
  unexpectedOfficialAssets,
  bannedLoadedModules: moduleReport.banned || [],
  forbiddenRuntimeDependencies: moduleReport.forbiddenDependencies || [],
  runtimePackage: moduleReport.packageIssues || [],
  runtimeManifest: moduleReport.integrityIssues || [],
  immutableModeOverride: modeOverrideIssues,
  moduleProbe: probe.status === 0 ? '' : String(probe.stderr || '').trim(),
  dockerCli
};
const remainingRisks = (moduleReport.remainingRiskModules || []).map((module) => ({
  code: module.endsWith('invoice-request-factory.js')
    ? 'SHARED_FULL_REQUEST_FACTORY'
    : 'SHARED_FULL_INVOICE_MEMORY',
  module
}));
const failed = probe.status !== 0 || forbiddenPaths.length || forbiddenSampleAssets.length
  || unexpectedOfficialAssets.length || dockerCli
  || issues.bannedLoadedModules.length || issues.forbiddenRuntimeDependencies.length
  || issues.runtimePackage.length || issues.runtimeManifest.length
  || issues.immutableModeOverride.length || remainingRisks.length;
console.log(JSON.stringify({
  ok: !failed,
  artifact: 'server_image_sample_only',
  image,
  loadedLocalModuleCount: (moduleReport.local || []).length,
  remainingRisks,
  issues
}, null, 2));
if (failed) process.exit(1);
