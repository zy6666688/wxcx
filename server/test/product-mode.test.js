'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const testDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'invoice-product-mode-test-'));
process.env.NODE_ENV = 'development';
process.env.PRODUCT_MODE = 'sample_only';
process.env.PAYMENT_MODE = 'disabled';
process.env.RPA_MODE = 'precheck_only';
process.env.REAL_TAX_SUBMIT_ENABLED = '0';
process.env.VM_PROVISION_ENABLED = '0';
process.env.TAX_CONTROL_REPORT_ENABLED = '0';
process.env.ADMIN_KEY = 'product-mode-test';
process.env.STORAGE_BACKEND = 'json';
process.env.DATA_FILE = path.join(testDirectory, 'store.json');
process.env.FILE_STORAGE_PROVIDER = 'local';
process.env.LOCAL_STORAGE_DIR = path.join(testDirectory, 'objects');

const { assertRequestCanIssueInStore } = require('../src/compliance-service');
const { assertRealIssuanceAllowed } = require('../src/product-mode');
const { createInvoiceRequest, createRedLetterRequest, updateIssuerRequest } = require('../src/invoice-request-service');
const { createInvoiceInventoryOperation } = require('../src/invoice-inventory-service');
const { createTaxReportingRecord } = require('../src/tax-reporting-service');
const { saveSellerProfileInStore, saveTaxPortalBinding } = require('../src/seller-profile-service');
const { saveTaxTerminal } = require('../src/tax-terminal-service');
const { registerAgent } = require('../src/automation-job-service');
const { provisionVmPool } = require('../src/vm-orchestrator');
const { activateSubscriptionInStore, settleInvoiceQuotaInStore } = require('../src/subscription-billing-service');
const { reserveExecutionPermitInStore } = require('../src/execution-permit-service');
const { requestTenantAutomationPolicyApproval } = require('../src/automation-policy-approval-service');
const { updateAutomationCapabilityState } = require('../src/automation-capability-registry-service');
const { uploadAttachment } = require('../src/attachment-service');
const { runTaxControlAutoReport } = require('../src/tax-control-device-service');
const {
  createIssueJob,
  manualCompleteIssueJob,
  retryIssueJob,
  syncIssueJob
} = require('../src/invoice-job-service');
const {
  applyIssuerProviderCallback,
  applyProviderResult,
  reconcileIssuerProviderRequests,
  submitIssuerProviderRequest,
  syncIssuerProviderRequest
} = require('../src/invoice-issuer-adapter');
const {
  applyIssuerAutomationResult,
  getIssuerAutomationPayload
} = require('../src/invoice-request-automation-payload');
const {
  assignAutomationJobVm,
  classifyAutomationJobError,
  completeAgentJob,
  confirmAutomationSubmit,
  controlAutomationJob,
  createAutomationJob,
  decideAutomationByToken,
  markAutomationManualRequired,
  moveAutomationQueueJob,
  pauseAutomationJob,
  pauseAutomationVm,
  resolveUnknownAutomationResult,
  resumeAutomationJob,
  resumeAutomationVm,
  retryAutomationJob,
  switchAutomationJobVm
} = require('../src/automation-job-service');
const {
  assertRealSubmitEnabled,
  markAgentOnline,
  setAutomationRuntime
} = require('../src/automation-runtime-service');
const { recordIssuanceEvidence, recordStageAClosure } = require('../src/ops-report-service');
const { createAutomationSampleFromPdf } = require('../src/automation-sample-service');
const { getIssuerBatchResults } = require('../src/batch-service');
const { updateStore } = require('../src/store');
const { validateRuntimeConfig } = require('../src/runtime-config');
const { createServer, shouldAcquireRuntimeLock } = require('../src/server');
const { closeRedisClients } = require('../src/redis-health');
const { createMessageInStore } = require('../src/client-message-service');
const { getProductionReadiness } = require('../src/production-readiness-service');

function assertSampleOnlyError(action) {
  assert.throws(action, (error) => error.statusCode === 403 && error.code === 'PRODUCT_SAMPLE_ONLY');
}

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  return { status: response.status, data: await response.json() };
}

async function run() {
  assert.equal(shouldAcquireRuntimeLock({ storageBackend: 'sqlite', deploymentTarget: 'self_hosted' }), true);
  assert.equal(shouldAcquireRuntimeLock({ storageBackend: 'postgres', deploymentTarget: 'self_hosted' }), false);
  assert.equal(shouldAcquireRuntimeLock({ storageBackend: 'sqlite', deploymentTarget: 'wechat_cloudrun' }), false);
  const runtime = validateRuntimeConfig();
  assert.equal(runtime.ok, true, runtime.errors.join('\n'));
  assert.equal(runtime.modes.product, 'sample_only');
  assertSampleOnlyError(() => assertRealIssuanceAllowed());
  assertSampleOnlyError(() => assertRequestCanIssueInStore({}, {}));
  assertSampleOnlyError(() => activateSubscriptionInStore({}, {}));
  assertSampleOnlyError(() => reserveExecutionPermitInStore({}, { productMode: 'sample_only' }));
  assertSampleOnlyError(() => settleInvoiceQuotaInStore({}, { outcome: 'issued' }));
  assertSampleOnlyError(() => saveSellerProfileInStore({}, 'tenant-direct', { taxPortalLogin: { account: 'forbidden' } }));
  assertSampleOnlyError(() => createMessageInStore(
    { clientMessages: [], notificationLogs: [] },
    { id: 'request-direct', tenantId: 'tenant-direct', accountId: 'account-direct', productMode: 'sample_only' },
    { type: 'issued', title: '发票已开具', content: '正式票号 FAKE-001' }
  ));
  for (const directWrite of [
    () => createInvoiceRequest(
      { tenantId: 'tenant-direct', accountId: 'account-direct' },
      { entryMode: 'red_letter', sourceChannel: 'red_letter', special: { redLetter: true } }
    ),
    () => createRedLetterRequest({ tenantId: 'tenant-direct' }, 'request-direct', {}),
    () => createInvoiceInventoryOperation({ tenantId: 'tenant-direct' }, {}),
    () => createTaxReportingRecord({ tenantId: 'tenant-direct' }, {}),
    () => runTaxControlAutoReport({ tenantId: 'tenant-direct' }, {}),
    () => saveTaxPortalBinding('tenant-direct', {}, 'test'),
    () => uploadAttachment({ tenantId: 'tenant-direct', accountId: 'account-direct' }, { role: 'formal_invoice_pdf' }),
    () => saveTaxTerminal({ tenantId: 'tenant-direct' }, {}),
    () => registerAgent({ agentId: 'agent-direct', tenantId: 'tenant-direct' }),
    () => provisionVmPool({ allTenants: true }, { size: 1 }),
    () => requestTenantAutomationPolicyApproval({ tenantId: 'tenant-direct' }, {}),
    () => updateAutomationCapabilityState({ allTenants: true }, {}),
    () => updateIssuerRequest('request-direct', { status: 'issued' }, { tenantId: 'tenant-direct' }),
    () => createIssueJob({ tenantId: 'tenant-direct' }, 'request-direct', {}),
    () => syncIssueJob({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    () => retryIssueJob({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    () => manualCompleteIssueJob({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    async () => applyProviderResult({}, { productMode: 'sample_only' }, {}, 'test', 'callback'),
    () => submitIssuerProviderRequest({ tenantId: 'tenant-direct' }, 'request-direct', {}),
    () => syncIssuerProviderRequest({ tenantId: 'tenant-direct' }, 'request-direct', {}),
    () => reconcileIssuerProviderRequests({ tenantId: 'tenant-direct' }, {}),
    () => applyIssuerProviderCallback({ requestId: 'request-direct' }),
    () => getIssuerAutomationPayload('request-direct', { tenantId: 'tenant-direct' }),
    () => applyIssuerAutomationResult('request-direct', { success: true }, { tenantId: 'tenant-direct' }),
    () => createAutomationJob({ tenantId: 'tenant-direct' }, 'request-direct', {}),
    () => decideAutomationByToken('token-direct', { decision: 'approve' }),
    () => markAutomationManualRequired({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    () => controlAutomationJob({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    () => classifyAutomationJobError({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    () => retryAutomationJob({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    () => confirmAutomationSubmit({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    () => completeAgentJob('job-direct', {}),
    () => resolveUnknownAutomationResult({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    () => moveAutomationQueueJob({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    () => pauseAutomationJob({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    () => resumeAutomationJob({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    () => assignAutomationJobVm({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    () => switchAutomationJobVm({ tenantId: 'tenant-direct' }, 'job-direct', {}),
    () => pauseAutomationVm({ tenantId: 'tenant-direct' }, 'vm-direct', {}),
    () => resumeAutomationVm({ tenantId: 'tenant-direct' }, 'vm-direct', {}),
    () => assertRealSubmitEnabled('tenant-direct'),
    () => setAutomationRuntime({ allTenants: true }, { scope: 'global', paused: false, reason: 'forbidden' }),
    () => markAgentOnline({ id: 'agent-direct' }),
    () => recordIssuanceEvidence({ allTenants: true }, {}),
    () => recordStageAClosure({ allTenants: true }, {}),
    () => createAutomationSampleFromPdf({ tenantId: 'tenant-direct' }, {})
  ]) {
    await assert.rejects(directWrite, (error) => error.statusCode === 403 && error.code === 'PRODUCT_SAMPLE_ONLY');
  }

  await updateStore((store) => {
    store.batches = store.batches || [];
    store.invoiceRequests = store.invoiceRequests || [];
    store.vmAgents = [{ id: 'legacy-offline-agent', status: 'offline' }];
    store.taxTerminals = [{ id: 'legacy-offline-terminal', status: 'offline' }];
    store.vmPool = [{ id: 'legacy-destroyed-vm', status: 'destroyed' }];
    store.automationJobs = [{ id: 'legacy-failed-automation-job', status: 'failed' }];
    store.invoiceJobs = [{ id: 'legacy-failed-issue-job', status: 'failed' }];
    store.executionPermits = [{ id: 'legacy-released-permit', status: 'released' }];
    store.batches.push({
      id: 'batch-historical-formal',
      tenantId: 'tenant-direct',
      accountId: 'account-direct',
      name: '历史正式结果',
      status: 'submitted',
      taskCount: 1,
      tasks: [{ id: 'task-historical-formal', sequence: 1, buyerName: '测试购方', totalAmount: '100.00', status: 'submitted' }]
    });
    store.invoiceRequests.push({
      id: 'request-historical-formal',
      tenantId: 'tenant-direct',
      sourceBatchId: 'batch-historical-formal',
      sourceTaskId: 'task-historical-formal',
      status: 'issued',
      formalInvoiceNumber: 'HISTORICAL-001',
      formalInvoiceUrl: 'https://example.test/formal.pdf',
      formalInvoiceFileId: 'formal-file-1'
    });
    return true;
  });
  const historicalBatch = await getIssuerBatchResults({ allTenants: true }, 'batch-historical-formal');
  assert.equal(historicalBatch.results[0].formalInvoiceNumber, '');
  assert.equal(historicalBatch.results[0].formalInvoiceUrl, '');
  assert.equal(historicalBatch.results[0].formalInvoiceFileId, '');
  const historicalReadiness = await getProductionReadiness({ strict: true, profile: 'sample_only' });
  const frozenModeCheck = historicalReadiness.checks.find((check) => check.name === 'request_product_modes_frozen');
  assert.equal(frozenModeCheck.status, 'fail');
  assert.equal(frozenModeCheck.invalidCount, 1);
  assert.deepEqual(frozenModeCheck.requestIds, ['request-historical-formal']);
  assert.equal(historicalReadiness.checks.find((check) => check.name === 'sample_request_statuses').status, 'fail');
  assert.equal(historicalReadiness.checks.find((check) => check.name === 'agent_credentials').configuredCount, 1);
  assert.equal(historicalReadiness.checks.find((check) => check.name === 'tax_terminal_binding').configuredCount, 1);
  assert.equal(historicalReadiness.checks.find((check) => check.name === 'vm_pool_inactive').configuredCount, 1);
  assert.equal(historicalReadiness.checks.find((check) => check.name === 'automation_jobs_inactive').configuredCount, 3);

  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await request(baseUrl, '/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.data, {
      ok: true,
      probe: 'readiness',
      modes: { product: 'sample_only' }
    });
    const healthz = await request(baseUrl, '/healthz');
    assert.equal(healthz.status, 200);
    assert.deepEqual(healthz.data, { ok: true, probe: 'liveness' });
    const readyz = await request(baseUrl, '/readyz');
    assert.equal(readyz.status, 200);
    assert.deepEqual(readyz.data, { ok: true, probe: 'readiness' });
    const removedAnonymousCode = await request(baseUrl, '/v1/wechat/miniprogram-code/legacy.png');
    assert.notEqual(removedAnonymousCode.status, 200);

    for (const [method, pathname] of [
      ['GET', '/v1/plans'],
      ['POST', '/v1/payments/wechat/notify'],
      ['POST', '/v1/invoice-requests/source/red-letter-request'],
      ['GET', '/agent/api/jobs/job-1'],
      ['POST', '/issuer-provider/callback'],
      ['POST', '/issuer/api/issue-jobs/job-1/manual-complete'],
      ['GET', '/issuer/api/requests/request-1/files'],
      ['POST', '/issuer/api/requests/request-1/files'],
      ['GET', '/issuer/api/invoice-files/file-1/download'],
      ['GET', '/admin/api/tenant/subscription'],
      ['PUT', '/admin/api/tenant/settings'],
      ['PUT', '/admin/api/tenant/seller-profile']
    ]) {
      const result = await request(baseUrl, pathname, { method });
      assert.equal(result.status, 403, `${method} ${pathname}`);
      assert.equal(result.data.code, 'PRODUCT_SAMPLE_ONLY', `${method} ${pathname}`);
    }

    const forgedFormalResult = await request(baseUrl, '/issuer/api/requests/request-1', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ formalInvoiceNumber: 'FAKE-001' })
    });
    assert.equal(forgedFormalResult.status, 403);
    assert.equal(forgedFormalResult.data.code, 'PRODUCT_SAMPLE_ONLY');

    const sampleEdit = await request(baseUrl, '/issuer/api/requests/request-1/sample', { method: 'PATCH' });
    assert.equal(sampleEdit.status, 401);
    assert.notEqual(sampleEdit.data.code, 'PRODUCT_SAMPLE_ONLY');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await closeRedisClients();
  }

  const modulePath = path.join(__dirname, '..', 'src', 'product-mode.js');
  const frozenSample = spawnSync(process.execPath, ['-e', `try{require(${JSON.stringify(modulePath)}).assertRealIssuanceAllowed({productMode:'sample_only'})}catch(e){console.log(JSON.stringify({statusCode:e.statusCode,code:e.code}))}`], {
    encoding: 'utf8',
    env: { ...process.env, PRODUCT_MODE: 'full', PAYMENT_MODE: 'demo' }
  });
  assert.deepEqual(JSON.parse(frozenSample.stdout.trim()), { statusCode: 403, code: 'PRODUCT_SAMPLE_ONLY' });

  const fullModeFailClosed = spawnSync(process.execPath, ['-e', `const guard=require(${JSON.stringify(modulePath)}).assertRealIssuanceAllowed;const check=(request,provided=true)=>{try{provided?guard(request):guard();return {ok:true}}catch(e){return {statusCode:e.statusCode,code:e.code}}};console.log(JSON.stringify([check({},true),check({productMode:'legacy'},true),check({productMode:'full'},true),check(undefined,false)]))`], {
    encoding: 'utf8',
    env: { ...process.env, PRODUCT_MODE: 'full', PAYMENT_MODE: 'demo' }
  });
  assert.deepEqual(JSON.parse(fullModeFailClosed.stdout.trim()), [
    { statusCode: 409, code: 'REQUEST_PRODUCT_MODE_NOT_FULL' },
    { statusCode: 409, code: 'REQUEST_PRODUCT_MODE_NOT_FULL' },
    { ok: true },
    { ok: true }
  ]);

  const sampleOnlyServerPath = path.join(__dirname, '..', 'src', 'server.js');
  const sampleOnlyModuleGraph = spawnSync(process.execPath, ['-e', `const Module=require('node:module');const original=Module._load;const forbidden=${JSON.stringify([
    './automation-capability-registry-service',
    './execution-permit-service',
    './automation-policy-service',
    './automation-policy-approval-service',
    './routes/automation-routes',
    './routes/issuer-request-routes',
    './routes/admin-routes',
    './vm-orchestrator',
    './automation-agent-service',
    './agent/vm-agent'
  ])};Module._load=function(request,parent,isMain){if(forbidden.includes(request))throw new Error('forbidden module loaded: '+request+' via '+(parent&&parent.filename));return original.call(this,request,parent,isMain)};require(${JSON.stringify(sampleOnlyServerPath)});console.log('SAMPLE_ONLY_MODULE_GRAPH_OK')`], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'development',
      BUILD_CHANNEL: 'production_sample_only',
      PRODUCT_MODE: 'sample_only',
      PAYMENT_MODE: 'disabled',
      RPA_MODE: 'precheck_only',
      REAL_TAX_SUBMIT_ENABLED: '0',
      VM_PROVISION_ENABLED: '0',
      TAX_CONTROL_REPORT_ENABLED: '0'
    }
  });
  assert.equal(sampleOnlyModuleGraph.status, 0, sampleOnlyModuleGraph.stderr);
  assert.match(sampleOnlyModuleGraph.stdout, /SAMPLE_ONLY_MODULE_GRAPH_OK/);

  const configPath = path.join(__dirname, '..', 'src', 'runtime-config.js');
  const missingProductionMode = spawnSync(process.execPath, ['-e', `console.log(JSON.stringify(require(${JSON.stringify(configPath)}).validateRuntimeConfig()))`], {
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production', PRODUCT_MODE: '', PAYMENT_MODE: 'disabled', ADMIN_KEY: '' }
  });
  const missingModeReport = JSON.parse(missingProductionMode.stdout.trim());
  assert.ok(missingModeReport.errors.some((message) => message.includes('显式配置 PRODUCT_MODE')));

  const openSampleSwitches = spawnSync(process.execPath, ['-e', `console.log(JSON.stringify(require(${JSON.stringify(configPath)}).validateRuntimeConfig()))`], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PRODUCT_MODE: 'sample_only',
      PAYMENT_MODE: 'wechat',
      RPA_MODE: 'real_submit',
      REAL_TAX_SUBMIT_ENABLED: '1',
      VM_PROVISION_ENABLED: '1',
      TAX_CONTROL_REPORT_ENABLED: '1'
    }
  });
  const openSwitchReport = JSON.parse(openSampleSwitches.stdout.trim());
  ['PAYMENT_MODE=disabled', 'RPA_MODE=precheck_only', 'REAL_TAX_SUBMIT_ENABLED=0', 'VM_PROVISION_ENABLED=0', 'TAX_CONTROL_REPORT_ENABLED=0']
    .forEach((message) => assert.ok(openSwitchReport.errors.some((error) => error.includes(message)), message));

  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'invoice-sample-only-readiness-'));
  const prodCheckPath = path.join(__dirname, '..', 'src', 'ops', 'prod-check.js');
  const unknownProfile = spawnSync(process.execPath, [prodCheckPath, 'unknown'], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    env: { ...process.env, PRODUCT_MODE: 'full', PAYMENT_MODE: 'demo' }
  });
  assert.equal(unknownProfile.status, 1);
  assert.match(unknownProfile.stderr, /PROD_CHECK_PROFILE_INVALID/);

  const readiness = spawnSync(process.execPath, [prodCheckPath, 'sample_only'], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PRODUCT_MODE: 'sample_only',
      PAYMENT_MODE: 'disabled',
      AUTH_MODE: 'wechat',
      WECHAT_APP_ID: 'sample-app',
      WECHAT_APP_SECRET: 'sample-secret',
      ADMIN_KEY: '',
      AGENT_TOKEN: '',
      STORAGE_BACKEND: 'sqlite',
      SQLITE_DB_FILE: path.join(temporaryDirectory, 'store.sqlite'),
      DATA_FILE: path.join(temporaryDirectory, 'legacy-store-not-present.json'),
      FILE_STORAGE_PROVIDER: 'local',
      LOCAL_STORAGE_DIR: path.join(temporaryDirectory, 'objects')
    }
  });
  const readinessReport = JSON.parse(readiness.stdout.trim());
  assert.equal(readiness.status, 1);
  assert.equal(readinessReport.profile, 'sample_only');
  assert.equal(readinessReport.strict, true);
  assert.equal(readinessReport.modes.product, 'sample_only');
  assert.equal(readinessReport.checks.find((check) => check.name === 'sample_only_runtime').status, 'pass');
  assert.equal(readinessReport.checks.find((check) => check.name === 'subscription_plan_table').status, 'pass');
  assert.equal(readinessReport.checks.find((check) => check.name === 'automation_stage_a').status, 'pass');
  assert.equal(readinessReport.checks.find((check) => check.name === 'request_product_modes_frozen').status, 'pass');
  assert.equal(readinessReport.checks.find((check) => check.name === 'formal_results_absent').status, 'pass');
  assert.equal(readinessReport.checks.some((check) => check.name === 'real_blue_evidence'), false);
  assert.equal(readinessReport.checks.find((check) => check.name === 'redis').status, 'fail');
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  fs.rmSync(testDirectory, { recursive: true, force: true });

  console.log('样票产品模式测试通过：真实签发、支付、红冲和自动化接口均由服务端硬阻断。');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
