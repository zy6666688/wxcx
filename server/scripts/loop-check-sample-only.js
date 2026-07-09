'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const checks = [
  ['test/auth-tenant-boundary.test.js'],
  ['test/admin-cookie-csrf.test.js'],
  ['test/control-center-self-access.test.js'],
  ['test/runtime-config.test.js'],
  ['test/provider-disabled.test.js'],
  ['test/platform-governance.test.js'],
  ['test/onboarding-flow.test.js'],
  ['test/sample-edit-payload.test.js'],
  ['test/invoice-sample-lifecycle.test.js'],
  ['test/sample-only-surface.test.js'],
  ['test/sample-only-client-routes.test.js'],
  ['test/sample-only-issuer-route-surface.test.js'],
  ['test/sample-only-admin-route-surface.test.js'],
  ['test/sample-only-runtime-module-graph.test.js'],
  ['test/sample-only-invoice-memory.test.js'],
  ['test/sample-only-batch-runtime.test.js'],
  ['test/sample-only-request-editability.test.js'],
  ['test/miniprogram-sample-only-package.test.js'],
  ['test/issuer-sample-artifact.test.js'],
  ['test/official-sample-asset-install.test.js'],
  ['test/cors-production-surface.test.js'],
  ['scripts/build-issuer.js', 'sample_only']
];

if (!process.env.MINIPROGRAM_API_BASE_URL) {
  console.error('MINIPROGRAM_API_BASE_URL is required for the sample-only loop gate');
  process.exit(1);
}
if (!/^wx[a-zA-Z0-9]{16}$/.test(String(process.env.WECHAT_APP_ID || '').trim())) {
  console.error('WECHAT_APP_ID is required for the sample-only loop gate');
  process.exit(1);
}
const miniProgramOutput = process.env.MINIPROGRAM_OUTPUT_DIR
  || path.resolve(process.env.TEMP || process.env.TMPDIR || root, 'quchuang-miniprogram-sample-only');
process.env.MINIPROGRAM_OUTPUT_DIR = miniProgramOutput;
checks.push([
  'scripts/build-miniprogram-sample-only.js',
  `--output=${miniProgramOutput}`,
  `--api-base-url=${process.env.MINIPROGRAM_API_BASE_URL}`,
  `--wechat-app-id=${process.env.WECHAT_APP_ID}`,
  `--generated-at=${process.env.SAMPLE_ARTIFACT_GENERATED_AT || '1970-01-01T00:00:00.000Z'}`
]);
checks.push(['scripts/audit-sample-only-artifacts.js']);

for (const [script, ...args] of checks) {
  const result = spawnSync(process.execPath, [path.resolve(root, script), ...args], {
    cwd: root,
    env: process.env,
    stdio: 'inherit'
  });
  if (result.status !== 0) process.exit(result.status || 1);
}

console.log(JSON.stringify({
  ok: true,
  profile: 'sample_only_fast',
  miniprogramArtifactChecked: true
}, null, 2));
