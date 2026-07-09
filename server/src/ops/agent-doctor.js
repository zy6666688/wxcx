'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function run() {
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ name, ok, detail });
  const major = Number(process.versions.node.split('.')[0]);
  add('node_22', major >= 22, process.version);
  add('windows', process.platform === 'win32', process.platform);
  add('interactive_session', !/^services$/i.test(process.env.SESSIONNAME || ''), process.env.SESSIONNAME || 'unknown');
  ['SERVER_BASE_URL', 'AGENT_ID', 'AGENT_TOKEN', 'TERMINAL_ID', 'SELLER_TAX_NUMBER', 'ECS_INSTANCE_ID', 'AGENT_USER_DATA_DIR']
    .forEach((key) => add(key.toLowerCase(), Boolean(String(process.env[key] || '').trim()), process.env[key] ? 'configured' : 'missing'));
  add('headful_browser', process.env.HEADLESS !== '1', `HEADLESS=${process.env.HEADLESS || '0'}`);

  const profile = process.env.AGENT_USER_DATA_DIR;
  if (profile) {
    await fs.mkdir(profile, { recursive: true });
    const probe = path.join(profile, `.write-${process.pid}`);
    await fs.writeFile(probe, 'ok');
    await fs.rm(probe, { force: true });
    add('profile_writable', true, profile);
  }

  try {
    const response = await fetch(`${String(process.env.SERVER_BASE_URL || '').replace(/\/+$/, '')}/health`, { signal: AbortSignal.timeout(10000) });
    add('server_health', response.ok, `HTTP ${response.status}`);
  } catch (error) {
    add('server_health', false, error.message);
  }

  try {
    const { chromium } = require('playwright');
    const tempProfile = await fs.mkdtemp(path.join(os.tmpdir(), 'invoice-agent-doctor-'));
    const context = await chromium.launchPersistentContext(tempProfile, { headless: false });
    await context.close();
    await fs.rm(tempProfile, { recursive: true, force: true });
    add('playwright_browser', true, chromium.executablePath());
  } catch (error) {
    add('playwright_browser', false, error.message);
  }

  const failed = checks.filter((check) => !check.ok);
  console.log(JSON.stringify({ ok: failed.length === 0, checks }, null, 2));
  if (failed.length) process.exitCode = 1;
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
