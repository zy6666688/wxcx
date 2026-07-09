const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');

const temporaryDirectory = path.join(os.tmpdir(), `tax-terminal-dispatch-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.STORAGE_BACKEND = 'json';
process.env.ADMIN_KEY = 'test-admin-key';
process.env.AGENT_TOKEN = 'test-agent-token';
process.env.VM_PROVIDER = 'mock';
process.env.RPA_MODE = 'real_submit';
process.env.REAL_TAX_SUBMIT_ENABLED = '1';
process.env.TAX_PORTAL_SECRET_KEY = Buffer.alloc(32, 8).toString('base64');

const { createServer } = require('../src/server');
const { readBusinessState, updateBusinessState } = require('../src/repositories/business-repository');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function clientLogin(baseUrl) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId: 'terminal_dispatch_device',
      legacyAccountId: 'terminal_dispatch_account'
    })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return {
    Authorization: `Bearer ${result.data.token}`,
    'Content-Type': 'application/json'
  };
}

async function issuerLogin(baseUrl, tenantId, accountId) {
  const result = await request(baseUrl, '/admin/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ adminKey: 'test-admin-key', tenantId, accountId })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return adminHeaders(adminSessionFromLogin(result), 'POST', { 'Content-Type': 'application/json' });
}

async function saveSeller(baseUrl, headers) {
  const preferences = await request(baseUrl, '/v1/tenant/preferences', { headers });
  assert.equal(preferences.response.status, 200, JSON.stringify(preferences.data));
  const saved = await request(baseUrl, '/admin/api/tenant/seller-profile', {
    method: 'PUT',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tenantId: preferences.data.account.tenantId,
      companyName: '终端调度销售方有限公司',
      taxNumber: '91320594MA21TERM01',
      address: '苏州市终端路1号',
      phone: '0512-88889999',
      bankName: '招商银行苏州分行',
      bankAccount: '6214830210000000000',
      payee: '终端收款人',
      reviewer: '终端复核人',
      drawer: '终端开票人',
      taxpayerType: 'general',
      industry: '现代服务',
      taxRegion: '江苏苏州',
      taxMethod: 'general',
      defaultInvoiceMedium: 'digital',
      defaultInvoiceKind: 'normal',
      defaultBusinessScenario: 'normal',
      taxPortalLogin: {
        account: 'terminal-tax-account',
        region: 'jiangsu-suzhou',
        loginMode: 'password_sms',
        portalUrl: 'https://tax.example.test/login',
        password: 'terminal-tax-password'
      }
    })
  });
  assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
  return preferences.data.account.tenantId;
}

async function createReadyRequest(baseUrl, headers, suffix) {
  const created = await request(baseUrl, '/v1/invoice-requests', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      invoiceType: '数电票（普通）',
      includeTax: true,
      buyer: {
        companyName: `终端调度客户${suffix}有限公司`,
        taxNumber: `91320594MA21BUY${suffix}1`
      },
      items: [{
        name: '*生产生活服务*终端调度测试费',
        unit: '项',
        quantity: 1,
        unitPrice: 106 + suffix,
        taxRate: '6%',
        taxClassificationCode: '3040603990000000000',
        taxClassificationName: '生产生活服务'
      }],
      totalAmount: (106 + suffix).toFixed(2),
      buyerMeta: {
        headerType: 'company',
        verified: true,
        selectedCompanyId: `91320594MA21BUY${suffix}1`,
        sourceLabel: '测试企业查询',
        matchStatus: '已选择',
        verifiedAt: '2026-07-03T00:00:00.000Z'
      }
    })
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  const approved = await request(baseUrl, `/issuer/api/compliance/reviews/${created.data.request.id}/approve`, {
    method: 'POST',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ operator: '终端会计' })
  });
  assert.equal(approved.response.status, 200, JSON.stringify(approved.data));
  const ready = await request(baseUrl, `/issuer/api/requests/${created.data.request.id}`, {
    method: 'PATCH',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ operator: '终端开票员', status: 'ready_to_issue' })
  });
  assert.equal(ready.response.status, 200, JSON.stringify(ready.data));
  return ready.data.request;
}

async function createTerminal(baseUrl, id, agentId, tenantId, headers = { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' }) {
  const created = await request(baseUrl, '/issuer/api/tax-terminals', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      id,
      tenantId,
      sellerTaxNumber: '91320594MA21TERM01',
      sellerCompanyName: '终端调度销售方有限公司',
      agentId,
      vmId: id,
      region: 'jiangsu-suzhou',
      status: 'idle',
      loginState: 'logged_in',
      quotaState: 'ok',
      supportedInvoiceTypes: ['数电票（普通）'],
      supportedInvoiceMediums: ['digital'],
      supportedInvoiceKinds: ['normal'],
      remainingCount: 20,
      remainingAmount: '100000.00'
    })
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  return created.data.terminal;
}

async function startApprovedJob(baseUrl, requestId) {
  const started = await request(baseUrl, `/issuer/api/requests/${requestId}/automation-jobs`, {
    method: 'POST',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ operator: '终端调度员', region: 'jiangsu-suzhou' })
  });
  assert.equal(started.response.status, 201, JSON.stringify(started.data));
  const approved = await request(baseUrl, `/automation/approvals/${started.data.approval.token}/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ approvedBy: 'owner' })
  });
  assert.equal(approved.response.status, 200, JSON.stringify(approved.data));
  return approved.data.job;
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const agentHeaders = { 'X-Agent-Token': 'test-agent-token', 'Content-Type': 'application/json' };

  try {
    const clientHeaders = await clientLogin(baseUrl);
    const tenantId = await saveSeller(baseUrl, clientHeaders);
    const otherTenantId = 'terminal-dispatch-other-tenant';
    const tenantHeaders = await issuerLogin(baseUrl, tenantId, 'terminal-owner-a');
    const otherTenantHeaders = await issuerLogin(baseUrl, otherTenantId, 'terminal-owner-b');

    const identityOwned = await createTerminal(
      baseUrl,
      'terminal-identity-owned',
      'agent-identity-owned',
      otherTenantId,
      tenantHeaders
    );
    assert.equal(identityOwned.tenantId, tenantId);
    const platformSelected = await createTerminal(baseUrl, 'terminal-platform-selected', 'agent-platform', otherTenantId);
    assert.equal(platformSelected.tenantId, otherTenantId);

    const duplicateCreate = await request(baseUrl, '/issuer/api/tax-terminals', {
      method: 'POST',
      headers: otherTenantHeaders,
      body: JSON.stringify({ id: identityOwned.id, tenantId: otherTenantId, status: 'idle' })
    });
    assert.equal(duplicateCreate.response.status, 404, JSON.stringify(duplicateCreate.data));

    await updateBusinessState((store) => {
      const terminal = store.taxTerminals.find((item) => item.id === identityOwned.id);
      terminal.currentJobId = 'foreign-terminal-job';
      terminal.status = 'busy';
      store.taxTerminals.push({
        id: 'terminal-unbound',
        tenantId: '',
        status: 'idle',
        loginState: 'logged_in',
        quotaState: 'ok',
        controlCommands: [{ commandId: 'unbound-audit', command: 'pause_terminal', terminalId: 'terminal-unbound' }]
      });
      store.automationJobs = store.automationJobs || [];
      store.automationJobs.push(
        { id: 'owned-terminal-job', tenantId, terminalId: identityOwned.id, status: 'approved' },
        { id: 'foreign-terminal-job', tenantId: otherTenantId, terminalId: identityOwned.id, status: 'vm_assigned' }
      );
      return true;
    });

    const tenantTerminals = await request(baseUrl, '/issuer/api/tax-terminals', { headers: tenantHeaders });
    assert.equal(tenantTerminals.response.status, 200, JSON.stringify(tenantTerminals.data));
    assert.equal(tenantTerminals.data.terminals.some((item) => item.id === identityOwned.id), true);
    assert.equal(tenantTerminals.data.terminals.some((item) => item.id === platformSelected.id), false);
    assert.equal(tenantTerminals.data.terminals.some((item) => item.id === 'terminal-unbound'), false);

    const ownedJobs = await request(baseUrl, `/issuer/api/tax-terminals/${identityOwned.id}/jobs`, { headers: tenantHeaders });
    assert.equal(ownedJobs.response.status, 200, JSON.stringify(ownedJobs.data));
    assert.deepEqual(ownedJobs.data.jobs.map((item) => item.id), ['owned-terminal-job']);

    const crossTenantRead = await request(baseUrl, `/issuer/api/tax-terminals/${identityOwned.id}/jobs`, { headers: otherTenantHeaders });
    assert.equal(crossTenantRead.response.status, 404, JSON.stringify(crossTenantRead.data));
    const unboundRead = await request(baseUrl, '/issuer/api/tax-terminals/terminal-unbound/audit', { headers: tenantHeaders });
    assert.equal(unboundRead.response.status, 404, JSON.stringify(unboundRead.data));
    const unboundCommandAudit = await request(baseUrl, '/issuer/api/control-center/command-audit?terminalId=terminal-unbound', {
      headers: tenantHeaders
    });
    assert.equal(unboundCommandAudit.response.status, 200, JSON.stringify(unboundCommandAudit.data));
    assert.deepEqual(unboundCommandAudit.data.items, []);

    const crossTenantPatch = await request(baseUrl, `/issuer/api/tax-terminals/${identityOwned.id}`, {
      method: 'PATCH',
      headers: otherTenantHeaders,
      body: JSON.stringify({ status: 'maintenance' })
    });
    assert.equal(crossTenantPatch.response.status, 404, JSON.stringify(crossTenantPatch.data));
    const unboundPatch = await request(baseUrl, '/issuer/api/tax-terminals/terminal-unbound', {
      method: 'PATCH',
      headers: tenantHeaders,
      body: JSON.stringify({ status: 'maintenance' })
    });
    assert.equal(unboundPatch.response.status, 404, JSON.stringify(unboundPatch.data));

    const crossTenantPause = await request(baseUrl, '/issuer/api/control-center/commands', {
      method: 'POST',
      headers: otherTenantHeaders,
      body: JSON.stringify({ command: 'pause_terminal', terminalId: identityOwned.id, reason: 'cross tenant test' })
    });
    assert.equal(crossTenantPause.response.status, 404, JSON.stringify(crossTenantPause.data));
    const ownedPause = await request(baseUrl, '/issuer/api/control-center/commands', {
      method: 'POST',
      headers: tenantHeaders,
      body: JSON.stringify({ command: 'pause_terminal', terminalId: identityOwned.id, reason: 'ownership test' })
    });
    assert.equal(ownedPause.response.status, 200, JSON.stringify(ownedPause.data));
    const stateAfterPause = await readBusinessState();
    assert.equal(stateAfterPause.automationJobs.find((item) => item.id === 'foreign-terminal-job').status, 'vm_assigned');

    const firstRequest = await createReadyRequest(baseUrl, clientHeaders, 1);
    const secondRequest = await createReadyRequest(baseUrl, clientHeaders, 2);
    await createTerminal(baseUrl, 'terminal-001', 'agent-001', tenantId);
    await createTerminal(baseUrl, 'terminal-002', 'agent-002', tenantId);

    const job1 = await startApprovedJob(baseUrl, firstRequest.id);
    const job2 = await startApprovedJob(baseUrl, secondRequest.id);

    await request(baseUrl, '/agent/api/bootstrap', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'agent-001', vmId: 'terminal-001', terminalId: 'terminal-001', status: 'idle' })
    });
    await request(baseUrl, '/agent/api/bootstrap', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'agent-002', vmId: 'terminal-002', terminalId: 'terminal-002', status: 'idle' })
    });

    const firstClaim = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'agent-001', terminalId: 'terminal-001', region: 'jiangsu-suzhou' })
    });
    assert.equal(firstClaim.response.status, 200, JSON.stringify(firstClaim.data));
    assert.equal(firstClaim.data.job.id, job1.id);
    assert.equal(firstClaim.data.job.terminalId, 'terminal-001');

    const serialClaim = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'agent-001', terminalId: 'terminal-001', region: 'jiangsu-suzhou' })
    });
    assert.equal(serialClaim.response.status, 200, JSON.stringify(serialClaim.data));
    assert.equal(serialClaim.data.job, null);

    const parallelClaim = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'agent-002', terminalId: 'terminal-002', region: 'jiangsu-suzhou' })
    });
    assert.equal(parallelClaim.response.status, 200, JSON.stringify(parallelClaim.data));
    assert.equal(parallelClaim.data.job.id, job2.id);
    assert.equal(parallelClaim.data.job.terminalId, 'terminal-002');

    const terminals = await request(baseUrl, '/issuer/api/tax-terminals', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(terminals.response.status, 200, JSON.stringify(terminals.data));
    assert.equal(terminals.data.terminals.find((item) => item.id === 'terminal-001').currentJobId, job1.id);

    const paused = await request(baseUrl, '/issuer/api/control-center/commands', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'pause_terminal', terminalId: 'terminal-001', reason: 'auth_or_vm test' })
    });
    assert.equal(paused.response.status, 200, JSON.stringify(paused.data));
    assert.ok(paused.data.commandId);
    assert.equal(paused.data.terminal.status, 'paused');

    const audit = await request(baseUrl, '/issuer/api/control-center/command-audit?terminalId=terminal-001', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(audit.response.status, 200, JSON.stringify(audit.data));
    assert.equal(audit.data.items.some((item) => item.command === 'pause_terminal'), true);

    const terminalAudit = await request(baseUrl, '/issuer/api/tax-terminals/terminal-001/audit', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(terminalAudit.response.status, 200, JSON.stringify(terminalAudit.data));
    assert.equal(terminalAudit.data.items.some((item) => item.command === 'pause_terminal'), true);

    console.log('tax-terminal-dispatch.test.js passed');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
