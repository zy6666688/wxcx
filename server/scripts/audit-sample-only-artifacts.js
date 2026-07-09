'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const serverRoot = path.resolve(__dirname, '..');
const miniRoot = process.env.MINIPROGRAM_OUTPUT_DIR
  ? path.resolve(process.env.MINIPROGRAM_OUTPUT_DIR)
  : path.resolve(serverRoot, '..', 'dist', 'miniprogram-sample-only');
const commands = [
  [path.resolve(__dirname, 'audit-miniprogram-sample-only.js'), `--input=${miniRoot}`],
  [path.resolve(__dirname, 'audit-issuer-sample-only.js')]
];

for (const [script, ...args] of commands) {
  if (!fs.existsSync(script)) throw new Error(`artifact auditor missing: ${script}`);
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: serverRoot,
    env: process.env,
    stdio: 'inherit'
  });
  if (result.status !== 0) process.exit(result.status || 1);
}

console.log(JSON.stringify({ ok: true, artifactSet: 'sample_only', miniRoot }, null, 2));
