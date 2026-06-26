const { getProductionReadiness } = require('../production-readiness-service');

async function main() {
  const strict = process.env.PROD_CHECK_STRICT === '1' || process.env.NODE_ENV === 'production';
  const report = await getProductionReadiness({ strict });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok || (strict && !report.productionReady)) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
