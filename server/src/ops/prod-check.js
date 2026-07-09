const { getProductionReadiness } = require('../production-readiness-service');
const { closeRedisClients } = require('../redis-health');

async function main() {
  const profile = process.argv[2] || process.env.PROD_CHECK_PROFILE || 'final';
  const strict = ['infrastructure', 'sample_only', 'final'].includes(profile)
    || process.env.PROD_CHECK_STRICT === '1'
    || process.env.NODE_ENV === 'production';
  const report = await getProductionReadiness({ strict, profile });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok || (strict && !report.productionReady)) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(closeRedisClients);
