'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const mode = process.argv[2] === 'sample_only' ? 'sample_only' : 'full';
const vite = path.resolve(__dirname, '..', 'node_modules', 'vite', 'bin', 'vite.js');
const result = spawnSync(process.execPath, [vite, 'build', '--config', 'issuer-ui/vite.config.js'], {
  cwd: path.resolve(__dirname, '..'),
  env: { ...process.env, ISSUER_BUILD_MODE: mode },
  stdio: 'inherit'
});
if (result.status !== 0) process.exit(result.status || 1);
if (mode === 'sample_only') {
  const audit = spawnSync(process.execPath, [path.resolve(__dirname, 'audit-issuer-sample-only.js'), '--write'], {
    cwd: path.resolve(__dirname, '..'),
    env: process.env,
    stdio: 'inherit'
  });
  if (audit.status !== 0) process.exit(audit.status || 1);
}
