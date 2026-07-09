const config = require('./config');
const fs = require('node:fs');
const { readBusinessState } = require('./repositories/business-repository');
const { inspectVmEnvironment } = require('./vm-orchestrator');
const { validateAutomationFlowByRegion } = require('./automation-flow-service');

function check(name, ok, detail = {}, severity = 'error') {
  return { ...detail, name, ok: Boolean(ok), severity };
}

function inspectPlaywrightBrowser() {
  try {
    const { chromium } = require('playwright');
    const executablePath = chromium.executablePath();
    return { ok: fs.existsSync(executablePath), executablePath };
  } catch (error) {
    return { ok: false, executablePath: '', error: error.message };
  }
}

async function getAutomationPreflight(region = config.automationDefaultRegion) {
  const store = await readBusinessState();
  const vmEnvironment = await inspectVmEnvironment();
  const needsRealVm = config.rpaMode === 'real_submit' || config.vmProvisionEnabled;
  const playwrightBrowser = inspectPlaywrightBrowser();
  const flowResult = await validateAutomationFlowByRegion(region).catch((error) => ({
    file: '',
    flow: null,
    validation: { ok: false, issues: [{ code: 'FLOW_READ_FAILED', message: error.message }] }
  }));
  const agents = store.vmAgents || [];
  const liveAgents = agents.filter((agent) => {
    const lastSeen = Date.parse(agent.lastSeenAt || '');
    return lastSeen && Date.now() - lastSeen < 2 * 60 * 1000;
  });
  const checks = [
    check('rpa_mode', ['mock', 'dry_run', 'precheck_only', 'real_submit'].includes(config.rpaMode), {
      mode: config.rpaMode
    }),
    check('real_submit_gate', config.rpaMode !== 'real_submit' || config.realTaxSubmitEnabled, {
      rpaMode: config.rpaMode,
      realTaxSubmitEnabled: config.realTaxSubmitEnabled
    }),
    check('vm_environment', vmEnvironment.ok || config.vmProvider === 'mock' || !needsRealVm, {
      provider: vmEnvironment.provider,
      errors: vmEnvironment.errors || [],
      warnings: vmEnvironment.warnings || [],
      required: needsRealVm
    }, needsRealVm ? 'error' : 'warning'),
    check('vm_pool', (store.vmPool || []).length > 0 || config.vmProvider === 'mock', {
      count: (store.vmPool || []).length
    }, 'warning'),
    check('vm_agent', liveAgents.length > 0 || config.vmProvider === 'mock', {
      liveAgents: liveAgents.length,
      totalAgents: agents.length
    }, 'warning'),
    check('playwright_browser', config.vmProvider === 'agent'
      ? liveAgents.some((agent) => agent.browserVersion && agent.ecsInstanceId)
      : (playwrightBrowser.ok || config.vmProvider === 'mock'), config.vmProvider === 'agent'
      ? { remote: true, agents: liveAgents.filter((agent) => agent.browserVersion && agent.ecsInstanceId).map((agent) => ({ agentId: agent.id, browserVersion: agent.browserVersion, ecsInstanceId: agent.ecsInstanceId })) }
      : playwrightBrowser),
    check('wecom', Boolean(config.publicBaseUrl && config.wecomCorpId && config.wecomAgentId && config.wecomSecret && config.wecomOwnerUserId), {
      configured: Boolean(config.wecomCorpId && config.wecomAgentId && config.wecomSecret && config.wecomOwnerUserId),
      publicBaseUrl: Boolean(config.publicBaseUrl)
    }, 'warning'),
    check('ocr', config.ocrProvider === 'demo' || Boolean(config.ocrEndpoint), {
      provider: config.ocrProvider,
      endpoint: config.ocrEndpoint || ''
    }, 'warning'),
    check('flow', flowResult.validation.ok, {
      file: flowResult.file,
      version: flowResult.flow && flowResult.flow.version || '',
      issues: flowResult.validation.issues
    })
  ];
  return {
    ok: checks.every((item) => item.ok || item.severity === 'warning'),
    region,
    generatedAt: new Date().toISOString(),
    checks
  };
}

module.exports = {
  getAutomationPreflight
};
