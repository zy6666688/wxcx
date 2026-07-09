const { spawnSync } = require('node:child_process');
const path = require('node:path');
const config = require('../config');
const { getProductionReadiness } = require('../production-readiness-service');
const { closeRedisClients } = require('../redis-health');
const { closePostgresStore } = require('../db/postgres-store');

function readinessProfileForProductMode(productMode) {
  if (productMode === 'sample_only') return 'sample_only';
  if (productMode === 'full') return 'final';
  throw Object.assign(new Error('部署检查要求显式配置 PRODUCT_MODE=sample_only 或 full'), {
    code: 'PRODUCT_MODE_REQUIRED'
  });
}

function deployCheckPhase(value) {
  const phase = String(value || 'published').trim();
  if (['prepublish', 'published'].includes(phase)) return phase;
  throw Object.assign(new Error('DEPLOY_CHECK_PHASE 仅支持 prepublish 或 published'), {
    code: 'DEPLOY_CHECK_PHASE_INVALID'
  });
}

function inspectPublishedHealth({ responseOk, status, body, productMode }) {
  const actualMode = String(body && body.modes && body.modes.product || '').trim();
  const serviceReady = responseOk === true && body && body.ok === true && body.probe === 'readiness';
  const modeMatches = actualMode === productMode;
  return {
    ok: serviceReady && modeMatches,
    status,
    serviceReady,
    modeMatches,
    expectedMode: productMode,
    actualMode,
    code: !serviceReady
      ? 'PUBLIC_READINESS_FAILED'
      : !modeMatches
        ? 'PUBLIC_PRODUCT_MODE_MISMATCH'
        : 'PUBLIC_READINESS_OK'
  };
}

async function probePublishedHealth(publicBaseUrl, productMode) {
  if (!publicBaseUrl || !/^https:\/\//i.test(publicBaseUrl)) {
    return {
      ok: false,
      skipped: true,
      code: 'PUBLIC_HTTPS_URL_REQUIRED',
      message: 'PUBLIC_BASE_URL 未配置为 HTTPS'
    };
  }
  try {
    const response = await fetch(`${publicBaseUrl.replace(/\/+$/, '')}/health`, {
      signal: AbortSignal.timeout(8000)
    });
    const body = await response.json().catch(() => null);
    return inspectPublishedHealth({
      responseOk: response.ok,
      status: response.status,
      body,
      productMode
    });
  } catch (error) {
    return { ok: false, code: 'PUBLIC_READINESS_UNAVAILABLE', error: error.message };
  }
}

async function main() {
  const productMode = String(process.env.PRODUCT_MODE || '').trim();
  const phase = deployCheckPhase(process.env.DEPLOY_CHECK_PHASE);
  const readinessProfile = readinessProfileForProductMode(productMode);
  const serverRoot = path.resolve(__dirname, '..', '..');
  const runProbe = (script) => {
    const result = spawnSync(process.execPath, [path.join(serverRoot, 'src', 'ops', script)], {
      cwd: serverRoot,
      encoding: 'utf8',
      env: { ...process.env, REQUIRE_EXTERNAL_TESTS: '1' }
    });
    let detail = {};
    try { detail = JSON.parse(result.stdout); } catch (_) { detail = { stdout: result.stdout, stderr: result.stderr }; }
    return { ok: result.status === 0 && detail.ok !== false, status: result.status, detail };
  };
  const dependencies = {
    postgres: runProbe('test-postgres.js'),
    redis: runProbe('test-redis.js'),
    objectStorage: runProbe('test-s3.js'),
    clamav: runProbe('test-clamav.js')
  };
  const readiness = await getProductionReadiness({
    strict: true,
    profile: readinessProfile
  });
  let https = phase === 'prepublish'
    ? { ok: true, skipped: true, message: '预发布阶段尚未启动公网反向代理' }
    : { ok: false, skipped: true, message: 'PUBLIC_BASE_URL 未配置为 HTTPS' };
  if (phase === 'published') https = await probePublishedHealth(config.publicBaseUrl, productMode);
  const dependenciesOk = Object.values(dependencies).every((item) => item.ok);
  const report = {
    ok: readiness.productionReady && dependenciesOk && https.ok,
    generatedAt: new Date().toISOString(),
    phase,
    dependencies,
    https,
    readiness
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

/*
 * Compose syntax is validated on the host before startup. This check runs inside
 * the app container so it can exercise the same VPC routes and credentials used
 * by the production process.
 */

if (require.main === module) {
  main().catch((error) => {
    console.error(JSON.stringify({ ok: false, code: error.code || 'DEPLOY_CHECK_FAILED', message: error.message }, null, 2));
    process.exitCode = 1;
  }).finally(() => Promise.all([closeRedisClients(), closePostgresStore()]));
}

module.exports = {
  deployCheckPhase,
  inspectPublishedHealth,
  main,
  probePublishedHealth,
  readinessProfileForProductMode
};
