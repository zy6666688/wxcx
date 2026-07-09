'use strict';

const { readBusinessState } = require('../repositories/business-repository');
const { inspectPlatformAccountProvisioning } = require('../production-readiness-service');

const FORBIDDEN_COLLECTIONS = Object.freeze([
  'attachments',
  'automationJobs',
  'executionPermits',
  'invoiceFiles',
  'invoiceJobs',
  'invoiceRequests',
  'opsRunReports',
  'sellerProfiles',
  'taxTerminals',
  'vmAgents',
  'vmPool'
]);

async function main() {
  if (process.env.NODE_ENV !== 'production' || process.env.PRODUCT_MODE !== 'sample_only') {
    throw Object.assign(new Error('平台账号 bootstrap 校验仅允许正式 sample-only 环境'), {
      code: 'PLATFORM_BOOTSTRAP_ENV_INVALID'
    });
  }
  const store = await readBusinessState();
  const provisioning = inspectPlatformAccountProvisioning(store);
  const tenantIds = Object.keys(store.tenants || {});
  const forbiddenCounts = Object.fromEntries(FORBIDDEN_COLLECTIONS.map((name) => {
    const value = store[name];
    return [name, Array.isArray(value) ? value.length : Object.keys(value || {}).length];
  }));
  const nonEmpty = Object.entries(forbiddenCounts).filter(([, count]) => count !== 0);
  const ok = provisioning.ok === true
    && tenantIds.length === 1
    && tenantIds[0] === 'platform'
    && nonEmpty.length === 0;
  const report = { ok, tenantIds, provisioning, forbiddenCounts };
  console.log(JSON.stringify(report, null, 2));
  if (!ok) {
    throw Object.assign(new Error('生产 bootstrap 后必须仅存在两个隔离的平台账号'), {
      code: 'PLATFORM_BOOTSTRAP_INVARIANT_FAILED'
    });
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(JSON.stringify({ ok: false, code: error.code || 'PLATFORM_BOOTSTRAP_FAILED', message: error.message }, null, 2));
    process.exitCode = 1;
  });
}

module.exports = { FORBIDDEN_COLLECTIONS, main };
