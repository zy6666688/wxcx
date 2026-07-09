const { validateAutomationFlowByRegion } = require('../automation-flow-service');

async function run() {
  const result = await validateAutomationFlowByRegion(process.argv[2] || process.env.TAX_PORTAL_REGION || 'jiangsu-suzhou');
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.validation.ok ? 0 : 1;
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
