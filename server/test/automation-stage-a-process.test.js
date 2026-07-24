'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-stage-a-${Date.now()}`);
const realSubmitFixture = process.env.STAGE_B_FIXTURE === '1';
const redFixture = process.env.STAGE_RED_FIXTURE === '1';
const localVmAssert = process.env.LOCAL_VM_ASSERT === '1';
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'objects');
process.env.ADMIN_KEY = 'stage-a-admin';
process.env.AGENT_TOKEN = 'stage-a-bootstrap';
process.env.RPA_MODE = realSubmitFixture ? 'real_submit' : 'precheck_only';
process.env.REAL_TAX_SUBMIT_ENABLED = realSubmitFixture ? '1' : '0';
if (localVmAssert) process.env.VM_PROVIDER = 'agent';
process.env.TAX_PORTAL_SECRET_KEY = Buffer.alloc(32, 9).toString('base64');

const { createServer } = require('../src/server');

async function json(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

function issuerHeaders() {
  return { 'X-Admin-Key': 'stage-a-admin', 'Content-Type': 'application/json' };
}

async function waitFor(check, timeoutMs = 45000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('阶段 A 跨进程闭环等待超时');
}

async function run() {
  await fs.mkdir(temporaryDirectory, { recursive: true });
  let labels = [];
  const taxPortal = http.createServer((request, response) => {
    if (request.url === '/formal.pdf') {
      response.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="fixture-blue.pdf"' });
      response.end(Buffer.from(redFixture ? '%PDF-1.4 fixture-red' : '%PDF-1.4 fixture-blue'));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    const fields = labels.map((label, index) => `<label>${String(label).replace(/[<>&]/g, '')}<input id="field-${index}"></label>`).join('');
    const issuedNumber = redFixture ? 'FIXTURE-RED-001' : 'FIXTURE-BLUE-001';
    const issued = `<main data-issue-success="true"><div data-formal-invoice-number>${issuedNumber}</div><a data-download-pdf download href="/formal.pdf">下载 PDF</a></main>`;
    const redAttributes = redFixture ? 'data-red-invoice-page-ready="true" data-red-confirmation-page-ready="true"' : 'data-invoice-page-ready="true"';
    const redControls = redFixture ? '<button data-red-confirmation-submit>创建确认单</button><div data-counterparty-status="confirmed">confirmed</div>' : '';
    const authenticated = `<main data-tax-login-success="true" ${redAttributes}><div data-seller-tax-number>91320594MA21TE5TA1</div>${fields}${redControls}<button data-final-submit>提交</button></main>`;
    response.end(`<!doctype html><html><body><h1>江苏税局测试入口</h1><div id="login-decoy">登录说明中的销售方税号：91320594MA21TE5TA1</div><label>账号<input></label><label>密码<input type="password"></label><button id="login">登录</button><script>document.querySelector('#login').addEventListener('click',()=>{setTimeout(()=>{document.body.innerHTML=${JSON.stringify(authenticated)};const redButton=document.querySelector('[data-red-confirmation-submit]');if(redButton)redButton.addEventListener('click',()=>{const number=document.createElement('div');number.setAttribute('data-red-confirmation-number','');number.textContent='FIXTURE-RC-001';document.body.appendChild(number)});document.querySelector('[data-final-submit]').addEventListener('click',()=>{document.body.innerHTML=${JSON.stringify(issued)}})},${localVmAssert ? 1200 : 0})})</script></body></html>`);
  });
  const app = createServer();
  await Promise.all([
    new Promise((resolve) => taxPortal.listen(0, '127.0.0.1', resolve)),
    new Promise((resolve) => app.listen(0, '127.0.0.1', resolve))
  ]);
  const baseUrl = `http://127.0.0.1:${app.address().port}`;
  const portalUrl = `http://127.0.0.1:${taxPortal.address().port}`;
  const agentId = localVmAssert ? 'local-vm-agent-001' : 'stage-a-agent';
  const vmId = localVmAssert ? 'local-vm-runtime-001' : agentId;
  const terminalId = localVmAssert ? 'local-vm-terminal-001' : 'stage-a-terminal';
  let agent;
  try {
    const login = await json(baseUrl, '/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: 'stage_a_device_12345678', legacyAccountId: 'stage_a_client' })
    });
    assert.equal(login.response.status, 200, JSON.stringify(login.data));
    const clientHeaders = { Authorization: `Bearer ${login.data.token}`, 'Content-Type': 'application/json' };
    const preferences = await json(baseUrl, '/v1/tenant/preferences', { headers: clientHeaders });
    assert.equal(preferences.response.status, 200, JSON.stringify(preferences.data));
    const tenantId = login.data.account.tenantId;
    assert.equal(preferences.data.account.tenantId, tenantId);
    const seller = await json(baseUrl, '/admin/api/tenant/seller-profile', {
      method: 'PUT', headers: issuerHeaders(), body: JSON.stringify({
        tenantId,
        companyName: '阶段A销售方有限公司', taxNumber: '91320594MA21TE5TA1', address: '苏州市测试路1号', phone: '0512-88889999',
        bankName: '测试银行', bankAccount: '6214000000000000000', payee: '收款人', reviewer: '复核人', drawer: '开票人',
        taxpayerType: 'general', industry: '现代服务', taxRegion: '江苏苏州', taxMethod: 'general',
        defaultInvoiceMedium: 'digital', defaultInvoiceKind: 'normal', defaultBusinessScenario: 'normal'
      })
    });
    assert.equal(seller.response.status, 200, JSON.stringify(seller.data));
    const binding = await json(baseUrl, '/issuer/api/tax-portal-binding', {
      method: 'PUT', headers: issuerHeaders(), body: JSON.stringify({ tenantId, account: 'stage-a-tax', portalUrl, loginMode: 'password_sms', password: 'stage-a-password' })
    });
    assert.equal(binding.response.status, 200, JSON.stringify(binding.data));
    assert.equal(binding.data.taxPortalLogin.hasPassword, true);
    assert.equal(binding.data.taxPortalLogin.password, undefined);
    let created = await json(baseUrl, '/v1/invoice-requests', {
      method: 'POST', headers: clientHeaders, body: JSON.stringify({
        invoiceType: '数电票（普通）', invoiceMedium: 'digital', invoiceKind: 'normal',
        businessScenario: 'normal', entryMode: 'manual', includeTax: true,
        buyer: { companyName: '阶段A购买方有限公司', taxNumber: '91320594MA21BUY001' },
        items: [{
          name: '*现代服务*阶段A测试费', unit: '项', quantity: 1, unitPrice: 106, taxRate: '6%',
          taxClassificationCode: '3040603990000000000', taxClassificationName: '生产生活服务'
        }],
        totalAmount: '106.00',
        buyerMeta: { verified: true, selectedCompanyId: '91320594MA21BUY001', sourceLabel: '测试企业查询', matchStatus: '已选择', verifiedAt: new Date().toISOString() }
      })
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    if (redFixture) {
      const blueId = created.data.request.id;
      await json(baseUrl, `/issuer/api/compliance/reviews/${blueId}/approve`, {
        method: 'POST', headers: issuerHeaders(), body: JSON.stringify({ operator: '红字会计' })
      });
      const blueIssued = await json(baseUrl, `/issuer/api/requests/${blueId}`, {
        method: 'PATCH', headers: issuerHeaders(), body: JSON.stringify({
          operator: '红字开票员', status: 'issued', formalInvoiceNumber: 'FIXTURE-BLUE-SOURCE', formalInvoiceUrl: 'https://example.test/source.pdf'
        })
      });
      assert.equal(blueIssued.response.status, 200, JSON.stringify(blueIssued.data));
      created = await json(baseUrl, `/v1/invoice-requests/${blueId}/red-letter-request`, {
        method: 'POST', headers: clientHeaders, body: JSON.stringify({ reason: 'sales_return', mode: 'full', buyerConfirmationStatus: 'not_confirmed' })
      });
      assert.equal(created.response.status, 201, JSON.stringify(created.data));
    }
    const requestId = created.data.request.id;
    await json(baseUrl, `/issuer/api/compliance/reviews/${requestId}/approve`, {
      method: 'POST', headers: issuerHeaders(), body: JSON.stringify({ operator: '阶段A会计' })
    });
    const ready = await json(baseUrl, `/issuer/api/requests/${requestId}`, {
      method: 'PATCH', headers: issuerHeaders(), body: JSON.stringify({ operator: '阶段A开票员', action: 'status_changed', status: 'ready_to_issue' })
    });
    assert.equal(ready.response.status, 200, JSON.stringify(ready.data));
    const payload = await json(baseUrl, `/issuer/api/requests/${requestId}/automation-payload`, { headers: issuerHeaders() });
    labels = (payload.data.payload.automationFields || []).map((field) => field.label).filter(Boolean);
    const started = await json(baseUrl, `/issuer/api/requests/${requestId}/automation-jobs`, {
      method: 'POST', headers: issuerHeaders(), body: JSON.stringify({ operator: '阶段A开票员', region: 'jiangsu-suzhou' })
    });
    assert.equal(started.response.status, 201, JSON.stringify(started.data));
    const decided = await json(baseUrl, `/automation/approvals/${started.data.approval.token}/decision`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'approve' })
    });
    assert.equal(decided.response.status, 200, JSON.stringify(decided.data));
    const credential = await json(baseUrl, `/issuer/api/vm-agents/${encodeURIComponent(agentId)}/credential`, {
      method: 'POST', headers: issuerHeaders(), body: JSON.stringify({ tenantId, terminalId, vmId, expiresInDays: 1 })
    });
    assert.equal(credential.response.status, 201, JSON.stringify(credential.data));
    agent = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'agent', 'vm-agent.js')], {
      env: {
        ...process.env,
        SERVER_BASE_URL: baseUrl,
        AGENT_ID: agentId,
        AGENT_TOKEN: credential.data.token,
        VM_ID: vmId,
        TERMINAL_ID: terminalId,
        SELLER_TAX_NUMBER: '91320594MA21TE5TA1',
        HEADLESS: '1',
        AGENT_POLL_MS: '200',
        AGENT_HEARTBEAT_MS: '1000',
        TAX_AUTH_TIMEOUT_MS: '10000',
        TAX_LOGIN_SUBMIT_SELECTOR: '#login',
        RPA_LOCATOR_TIMEOUT_MS: '500',
        AGENT_USER_DATA_DIR: path.join(temporaryDirectory, 'browser-profile')
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let agentOutput = '';
    agent.stdout.on('data', (data) => { agentOutput += data; });
    agent.stderr.on('data', (data) => { agentOutput += data; });
    if (localVmAssert) {
      const running = await waitFor(async () => {
        const vmState = await json(baseUrl, '/issuer/api/automation-vms', { headers: issuerHeaders() });
        const vm = vmState.data.vms && vmState.data.vms.find((item) => item.id === vmId);
        return vm && vm.status === 'busy' && vm.agentStatus === 'busy' && vm.currentJobId === started.data.job.id ? vm : null;
      });
      assert.equal(running.agentId, agentId);
    }
    let completed = await waitFor(async () => {
      const jobs = await json(baseUrl, `/issuer/api/requests/${requestId}/automation-jobs`, { headers: issuerHeaders() });
      const job = jobs.data.jobs && jobs.data.jobs[0];
      if (job && job.status === 'manual_required') throw new Error(`${job.lastErrorCode}: ${job.lastErrorMessage}\n${agentOutput}`);
      return job && job.status === (realSubmitFixture ? 'precheck_waiting_confirm' : 'precheck_completed') ? job : null;
    });
    if (realSubmitFixture) {
      const confirmed = await json(baseUrl, `/issuer/api/automation-jobs/${completed.id}/confirm-submit`, {
        method: 'POST', headers: issuerHeaders(), body: JSON.stringify({ operator: '阶段B开票员' })
      });
      assert.equal(confirmed.response.status, 200, JSON.stringify(confirmed.data));
      completed = await waitFor(async () => {
        const jobs = await json(baseUrl, `/issuer/api/requests/${requestId}/automation-jobs`, { headers: issuerHeaders() });
        const job = jobs.data.jobs && jobs.data.jobs[0];
        if (job && ['manual_required', 'result_unknown'].includes(job.status)) throw new Error(`${job.lastErrorCode}: ${job.lastErrorMessage}\n${agentOutput}`);
        return job && job.status === 'issued' ? job : null;
      });
      assert.equal(completed.result.formalInvoiceNumber, redFixture ? 'FIXTURE-RED-001' : 'FIXTURE-BLUE-001');
      assert.ok(completed.result.formalInvoiceFileId);
      const downloaded = await fetch(`${baseUrl}/v1/invoice-files/${encodeURIComponent(completed.result.formalInvoiceFileId)}/download`, { headers: clientHeaders });
      assert.equal(downloaded.status, 200);
      assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), Buffer.from(redFixture ? '%PDF-1.4 fixture-red' : '%PDF-1.4 fixture-blue'));
      if (localVmAssert) {
        const vmState = await json(baseUrl, '/issuer/api/automation-vms', { headers: issuerHeaders() });
        const vm = vmState.data.vms.find((item) => item.id === vmId);
        assert.equal(vm.status, 'idle');
        assert.equal(vm.currentJobId, '');
      }
      console.log(redFixture ? 'automation-red-process.test.js passed' : 'automation-stage-b-process.test.js passed');
      return;
    }
    assert.equal(completed.agentId, agentId);
    const evidence = await json(baseUrl, `/issuer/api/automation-jobs/${completed.id}/evidence`, { headers: issuerHeaders() });
    assert.equal(evidence.response.status, 200, JSON.stringify(evidence.data));
    assert.ok(evidence.data.evidence.some((item) => item.type === 'automation_precheck_evidence' && item.file?.sha256));
    const clientList = await json(baseUrl, '/v1/invoice-requests', { headers: clientHeaders });
    assert.equal(clientList.data.requests.find((item) => item.id === requestId).executionSummary.status, 'precheck_completed');
    const vmState = await json(baseUrl, '/issuer/api/automation-vms', { headers: issuerHeaders() });
    assert.equal(vmState.data.vms.find((vm) => vm.agentId === agentId).currentJobId, '');
    const recorded = await json(baseUrl, '/admin/api/ops/stage-a-runs', {
      method: 'POST', headers: issuerHeaders(), body: JSON.stringify({ jobId: completed.id, runKind: 'fixture' })
    });
    assert.equal(recorded.response.status, 201, JSON.stringify(recorded.data));
    assert.equal(recorded.data.report.status, 'pass');
    console.log('automation-stage-a-process.test.js passed');
  } finally {
    if (agent && agent.exitCode === null) {
      agent.kill();
      await Promise.race([
        new Promise((resolve) => agent.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 3000))
      ]);
    }
    await Promise.all([
      new Promise((resolve) => app.close(resolve)),
      new Promise((resolve) => taxPortal.close(resolve))
    ]);
    await fs.rm(temporaryDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
