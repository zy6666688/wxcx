const config = require('../config');
const { recordOpsReport } = require('../ops-report-service');
const {
  enforceCriticalReadinessPause,
  enforceStaleUnknownResultPauses
} = require('../automation-runtime-service');

const DEFAULT_TIMEOUT_MS = 5000;

function baseUrl() {
  return process.env.MONITOR_BASE_URL || `http://127.0.0.1:${config.port}`;
}

async function fetchJson(pathname, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(options.timeoutMs || DEFAULT_TIMEOUT_MS));
  try {
    const response = await fetch(`${baseUrl()}${pathname}`, {
      headers: options.headers || {},
      signal: controller.signal
    });
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function notify(report) {
  if (!config.alertWebhookUrl || report.ok) return;
  await fetch(config.alertWebhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(report)
  }).catch(() => {});
}

async function run() {
  const adminHeaders = process.env.MONITOR_ADMIN_TOKEN
    ? { Authorization: `Bearer ${process.env.MONITOR_ADMIN_TOKEN}` }
    : (process.env.MONITOR_ADMIN_KEY ? { 'X-Admin-Key': process.env.MONITOR_ADMIN_KEY } : {});
  const checks = [];
  checks.push({ name: 'health', ...(await fetchJson('/health')) });
  if (Object.keys(adminHeaders).length) {
    checks.push({ name: 'storage_health', ...(await fetchJson('/admin/api/system/storage-health', { headers: adminHeaders })) });
    checks.push({ name: 'data_integrity', ...(await fetchJson('/admin/api/system/data-integrity', { headers: adminHeaders })) });
    checks.push({ name: 'production_readiness', ...(await fetchJson('/admin/api/system/production-readiness?strict=1', { headers: adminHeaders })) });
  } else {
    checks.push({
      name: 'admin_checks',
      ok: false,
      status: 0,
      data: { message: 'MONITOR_ADMIN_TOKEN 或 MONITOR_ADMIN_KEY 未配置，无法检查后台接口' }
    });
  }
  const failed = checks.filter((check) => !check.ok || check.data.ok === false);
  const unknownResultGuard = await enforceStaleUnknownResultPauses().catch((error) => ({ error: error.message }));
  const readinessCheck = checks.find((check) => check.name === 'production_readiness');
  const criticalPause = readinessCheck && readinessCheck.data
    ? await enforceCriticalReadinessPause(readinessCheck.data).catch((error) => ({ error: error.message }))
    : { paused: false, failures: [] };
  const report = {
    ok: failed.length === 0,
    generatedAt: new Date().toISOString(),
    baseUrl: baseUrl(),
    checks,
    safetyActions: { unknownResultGuard, criticalPause },
    errors: failed.map((check) => `${check.name}: ${check.status} ${check.data.message || check.data.errors || ''}`)
  };
  await recordOpsReport({ accountId: 'monitor' }, {
    type: 'monitor',
    status: report.ok ? 'pass' : 'fail',
    summary: report.ok ? '监控检查通过' : `监控检查失败：${report.errors.join('; ')}`,
    detail: report
  }).catch(() => {});
  await notify(report);
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

run().catch((error) => {
  console.error(JSON.stringify({
    ok: false,
    code: error.code || 'MONITOR_FAILED',
    message: error.message
  }, null, 2));
  process.exitCode = 1;
});
