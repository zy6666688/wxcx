'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const outputRoot = path.resolve(__dirname, '..', 'public', 'issuer-app');
const viteManifest = path.join(outputRoot, '.vite', 'manifest.json');
const artifactManifest = path.join(outputRoot, 'artifact-manifest.json');
const digestFile = path.join(outputRoot, 'artifact-manifest.sha256');
const surfaceContractFile = path.resolve(__dirname, '..', 'sample-only-surface-contract.json');
const writeMode = process.argv.includes('--write');
const banned = [
  '/issuer/events',
  '/issuer/api/automation-',
  '/issuer/api/vm-',
  '/issuer/api/agent',
  '/issuer/api/invoice-inventory',
  '/issuer/api/tax-reporting',
  '/issuer/api/provider-reconcile',
  '/provider-submit',
  '/manual-complete',
  '/lifecycle-actions',
  '/issue-jobs',
  'X-Admin-Key',
  'issuerAdminSession',
  'issuerSampleOnlySession',
  'localStorage',
  'Authorization',
  'Bearer ',
  'formalInvoiceNumber',
  'formalInvoiceUrl'
];

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function listFiles(root) {
  const files = [];
  const walk = (current) => {
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error(`issuer artifact contains symlink: ${current}`);
    if (stat.isDirectory()) {
      fs.readdirSync(current).sort().forEach((name) => walk(path.join(current, name)));
      return;
    }
    files.push(path.relative(root, current).replace(/\\/g, '/'));
  };
  walk(root);
  return files;
}

function fail(message, details = {}) {
  const error = new Error(message);
  error.details = details;
  throw error;
}

function normalizeRoute(value) {
  let route = String(value || '').replace(/\$\{[^{}]*\}/g, ':param');
  route = route.split(/[?#]/)[0].replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  return route || '/';
}

function routeAllowed(candidate, pattern) {
  const actual = normalizeRoute(candidate).split('/').filter(Boolean);
  const expected = normalizeRoute(pattern).split('/').filter(Boolean);
  for (let index = 0; index < expected.length; index += 1) {
    if (expected[index] === '**') return true;
    if (actual[index] === undefined) return false;
    if (expected[index].startsWith(':') || actual[index].startsWith(':')) continue;
    if (expected[index] !== actual[index]) return false;
  }
  return actual.length === expected.length;
}

function extractProtectedRoutes(text) {
  let source = String(text || '');
  for (let pass = 0; pass < 8 && /\$\{/.test(source); pass += 1) {
    const next = source.replace(/\$\{[^{}]*\}/g, ':param');
    if (next === source) break;
    source = next;
  }
  const apiRoutes = source.match(/\/(?:admin|issuer)\/(?:api|auth)\/[A-Za-z0-9_.:\/-]*/g) || [];
  const healthRoutes = source.match(/\/(?:healthz|readyz|health)\b/g) || [];
  return [...new Set([...apiRoutes, ...healthRoutes].map(normalizeRoute))];
}

function main() {
  if (!fs.existsSync(viteManifest)) fail('sample-only issuer Vite manifest missing');
  const manifest = JSON.parse(fs.readFileSync(viteManifest, 'utf8'));
  const entry = manifest['index.html'];
  if (!entry?.isEntry || !entry.file) fail('sample-only issuer entry missing');
  const surfaceContractBuffer = fs.readFileSync(surfaceContractFile);
  const surfaceContract = JSON.parse(surfaceContractBuffer);
  const allowedRoutes = (surfaceContract.routes || [])
    .filter((route) => ['admin', 'shared'].includes(route.hostClass))
    .map((route) => route.path);
  const allFiles = listFiles(outputRoot)
    .filter((name) => !['artifact-manifest.json', 'artifact-manifest.sha256'].includes(name));
  const issues = [];
  const allowedExtensions = new Set(['.js', '.html', '.css', '.json']);
  for (const relative of allFiles) {
    const extension = path.extname(relative).toLowerCase();
    if (!allowedExtensions.has(extension)) {
      issues.push({ file: relative, marker: 'unclassified_artifact_type' });
      continue;
    }
    const text = fs.readFileSync(path.join(outputRoot, ...relative.split('/')), 'utf8');
    for (const marker of banned) {
      if (text.includes(marker)) issues.push({ file: relative, marker });
    }
    for (const route of extractProtectedRoutes(text)) {
      if (!allowedRoutes.some((pattern) => routeAllowed(route, pattern))) {
        issues.push({ file: relative, marker: 'route_not_in_surface_contract', route });
      }
    }
  }
  const forbiddenFiles = allFiles.filter((name) => /(?:tdesign|icons|xlsx)-vendor/i.test(name));
  if (forbiddenFiles.length) issues.push(...forbiddenFiles.map((file) => ({ file, marker: 'full_ui_vendor' })));
  if (issues.length) fail('sample-only issuer artifact contains full-mode code', { issues });

  const records = allFiles.map((relative) => {
    const file = path.join(outputRoot, ...relative.split('/'));
    const buffer = fs.readFileSync(file);
    return { path: relative, size: buffer.length, sha256: sha256(buffer) };
  });
  const payload = {
    schemaVersion: 1,
    artifactKind: 'issuer_sample_only',
    buildChannel: 'production_sample_only',
    productMode: 'sample_only',
    surfaceContractSha256: sha256(surfaceContractBuffer),
    entry: entry.file,
    files: records
  };
  const encoded = `${JSON.stringify(payload, null, 2)}\n`;
  const digest = sha256(Buffer.from(encoded));
  if (writeMode) {
    fs.writeFileSync(artifactManifest, encoded, 'utf8');
    fs.writeFileSync(digestFile, `${digest}  artifact-manifest.json\n`, 'utf8');
  } else {
    if (!fs.existsSync(artifactManifest) || !fs.existsSync(digestFile)) fail('issuer artifact hash manifest missing');
    const existing = fs.readFileSync(artifactManifest, 'utf8');
    const expected = fs.readFileSync(digestFile, 'utf8').trim().split(/\s+/)[0];
    if (existing !== encoded || expected !== digest) fail('issuer artifact hash manifest mismatch');
  }
  console.log(JSON.stringify({ ok: true, artifact: 'issuer_sample_only', fileCount: records.length, sha256: digest }, null, 2));
}

try {
  main();
} catch (error) {
  console.error(JSON.stringify({ ok: false, message: error.message, details: error.details || {} }, null, 2));
  process.exitCode = 1;
}
