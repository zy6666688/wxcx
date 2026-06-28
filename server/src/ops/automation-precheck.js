process.env.RPA_MODE = process.env.RPA_MODE || 'precheck_only';

const { getAutomationPreflight } = require('../automation-preflight-service');
const { validateAutomationFlowByRegion } = require('../automation-flow-service');

async function run() {
  const region = process.env.TAX_PORTAL_REGION || 'jiangsu-suzhou';
  const [preflight, flow] = await Promise.all([
    getAutomationPreflight(region),
    validateAutomationFlowByRegion(region)
  ]);
  console.log(JSON.stringify({
    ok: preflight.ok && flow.validation.ok,
    mode: process.env.RPA_MODE,
    preflight,
    flow: flow.validation
  }, null, 2));
  process.exitCode = preflight.ok && flow.validation.ok ? 0 : 1;
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
