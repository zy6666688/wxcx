const { getAutomationPreflight } = require('../automation-preflight-service');

async function run() {
  const result = await getAutomationPreflight(process.env.TAX_PORTAL_REGION || 'jiangsu-suzhou');
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
