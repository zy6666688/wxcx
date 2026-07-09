'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const repositoryRoot = path.resolve(__dirname, '..', '..');
const serverRoot = path.join(repositoryRoot, 'server');
const outputRoot = path.resolve(process.argv[2] || path.join(repositoryRoot, 'dist', 'server-sample-only'));

const explicitRuntimeFiles = [
  'server/src/db/migrate.js',
  'server/src/db/seed-admin.js',
  'server/src/ops/assert-empty-production.js',
  'server/src/ops/deploy-check.js',
  'server/src/ops/prod-check.js',
  'server/src/ops/sample-validate.js',
  'server/src/ops/test-clamav.js',
  'server/src/ops/test-postgres.js',
  'server/src/ops/test-redis.js',
  'server/src/ops/test-s3.js'
];

const forbiddenRuntimePath = /(?:^|\/)(?:test|research|automation|agent|vm|full)(?:\/|\.|-)|(?:^|\/)(?:import-json|import-app-state)(?:\.|$)/i;
const forbiddenRuntimeModule = /(?:automation-|execution-permit|invoice-job|invoice-lifecycle|invoice-inventory|payment-service|tax-reporting|tax-control|tax-terminal|tax-portal|vm-|control-center-command|invoice-issuer-adapter|issuance-events|subscription-message)/i;
const forbiddenRuntimeBasenames = new Set([
  'subscription-billing-service.js',
  'seller-profile-service.js',
  'client-message-service.js',
  'knowledge-routes.js',
  'invoice-request-builder.js',
  'tenant-ops-service.js',
  'batch-service.js',
  'invoice-request-decorator.js'
]);

function normalize(relative) {
  return String(relative || '').replace(/\\/g, '/').replace(/^\.\//, '');
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function assertInsideRepository(file) {
  const relative = path.relative(repositoryRoot, file);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`runtime source escaped repository: ${file}`);
  }
  return normalize(relative);
}

function copyFile(relative) {
  const normalized = normalize(relative);
  const approvedProbe = /^server\/src\/ops\/test-(?:clamav|postgres|redis|s3)\.js$/.test(normalized);
  if ((!approvedProbe && forbiddenRuntimePath.test(normalized))
    || forbiddenRuntimeModule.test(path.basename(normalized))
    || forbiddenRuntimeBasenames.has(path.basename(normalized).toLowerCase())) {
    throw new Error(`forbidden sample-only runtime file: ${normalized}`);
  }
  const source = path.join(repositoryRoot, ...normalized.split('/'));
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`runtime source must be a regular file: ${normalized}`);
  const destination = path.join(outputRoot, ...normalized.split('/'));
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

function copyDirectory(relativeDirectory) {
  const root = path.join(repositoryRoot, ...normalize(relativeDirectory).split('/'));
  if (!fs.existsSync(root)) return;
  const walk = (current) => {
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error(`runtime directory contains symlink: ${current}`);
    if (stat.isDirectory()) {
      fs.readdirSync(current).sort().forEach((entry) => walk(path.join(current, entry)));
      return;
    }
    copyFile(assertInsideRepository(current));
  };
  walk(root);
}

function listFiles(root) {
  const result = [];
  const walk = (current) => {
    const stat = fs.lstatSync(current);
    if (stat.isDirectory()) {
      fs.readdirSync(current).sort().forEach((entry) => walk(path.join(current, entry)));
      return;
    }
    result.push(normalize(path.relative(root, current)));
  };
  walk(root);
  return result.sort();
}

function main() {
  if (outputRoot === repositoryRoot || !path.isAbsolute(outputRoot)) throw new Error('unsafe runtime output path');
  fs.rmSync(outputRoot, { recursive: true, force: true });
  fs.mkdirSync(outputRoot, { recursive: true });

  process.env.BUILD_CHANNEL = 'production_sample_only';
  process.env.PRODUCT_MODE = 'sample_only';
  process.env.NODE_ENV = 'development';
  require(path.join(serverRoot, 'src', 'server.js'));

  const loadedProjectFiles = Object.keys(require.cache)
    .filter((file) => file.startsWith(`${path.join(serverRoot, 'src')}${path.sep}`)
      || file.startsWith(`${path.join(repositoryRoot, 'utils')}${path.sep}`))
    .filter((file) => !file.includes(`${path.sep}node_modules${path.sep}`))
    .map(assertInsideRepository);
  const runtimeFiles = new Set([
    ...loadedProjectFiles,
    ...explicitRuntimeFiles,
    'server/package.runtime-sample-only.json',
    'server/sample-only-surface-contract.json'
  ]);
  [...runtimeFiles].sort().forEach(copyFile);
  copyDirectory('server/public/issuer-app');
  // Generated sample backgrounds are a visual-only runtime surface. Formal
  // evidence and failed official crop candidates remain outside this directory.
  copyDirectory('server/public/assets/invoice-samples/generated');
  copyDirectory('server/production-evidence');

  const runtimePackage = path.join(outputRoot, 'server', 'package.runtime-sample-only.json');
  fs.renameSync(runtimePackage, path.join(outputRoot, 'server', 'package.json'));
  const records = listFiles(path.join(outputRoot, 'server')).map((relative) => {
    const file = path.join(outputRoot, 'server', ...relative.split('/'));
    return { path: relative, size: fs.statSync(file).size, sha256: sha256(file) };
  });
  const utilsOutputRoot = path.join(outputRoot, 'utils');
  const utilityRecords = fs.existsSync(utilsOutputRoot)
    ? listFiles(utilsOutputRoot).map((relative) => {
      const file = path.join(utilsOutputRoot, ...relative.split('/'));
      return { path: relative, size: fs.statSync(file).size, sha256: sha256(file) };
    })
    : [];
  const remainingRisks = [
    {
      code: 'SHARED_FULL_REQUEST_FACTORY',
      module: 'src/invoice-request-factory.js',
      reason: 'shared request construction still carries full-mode result and credential compatibility fields'
    },
    {
      code: 'SHARED_FULL_INVOICE_MEMORY',
      module: 'src/invoice-memory-service.js',
      reason: 'shared history memory still recognizes full issuance lifecycle statuses'
    }
  ].filter((risk) => records.some((record) => record.path === risk.module));
  const manifest = {
    schemaVersion: 1,
    artifactKind: 'server_runtime_sample_only',
    buildChannel: 'production_sample_only',
    productMode: 'sample_only',
    files: records,
    externalFiles: {
      utils: utilityRecords
    },
    remainingRisks
  };
  const encoded = `${JSON.stringify(manifest, null, 2)}\n`;
  const manifestFile = path.join(outputRoot, 'server', 'runtime-file-manifest.json');
  fs.writeFileSync(manifestFile, encoded, 'utf8');
  fs.writeFileSync(
    path.join(outputRoot, 'server', 'runtime-file-manifest.sha256'),
    `${crypto.createHash('sha256').update(encoded).digest('hex')}  runtime-file-manifest.json\n`,
    'utf8'
  );
  console.log(JSON.stringify({
    ok: true,
    artifact: 'server_runtime_sample_only',
    loadedEntryFiles: loadedProjectFiles.length,
    fileCount: records.length,
    remainingRiskCount: remainingRisks.length,
    outputRoot
  }, null, 2));
}

main();
