const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-automation-sample-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';
process.env.AGENT_TOKEN = 'test-agent-token';
process.env.VM_PROVIDER = 'mock';
process.env.RPA_MODE = 'precheck_only';
process.env.REAL_TAX_SUBMIT_ENABLED = '0';
process.env.AUTOMATION_TEST_BYPASS_OWNER_APPROVAL = '1';

const { createServer } = require('../src/server');
const { parseInvoicePdfText } = require('../src/automation-sample-service');

const SAMPLE_TEXT = [
  '电子发票（增值税专用发票）',
  '发票号码：26322000004886005216',
  '开票日期：2026年06月17日',
  '购 名称：苏州衡玻包装有限公司 销 名称：苏州企孵宝企业服务有限公司',
  '统一社会信用代码/纳税人识别号：91320594MA1WGLKU54 统一社会信用代码/纳税人识别号：91320506MA21EH7A0U',
  '*生产生活服务*代帐费 项 1 4950.49504950495 4950.50 1% 49.50',
  '合 计 ¥4950.50 ¥49.50',
  '价税合计（大写） 伍仟圆整 （小写）¥5000.00'
].join('\n');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function run() {
  const parsed = parseInvoicePdfText(SAMPLE_TEXT, 'sample.pdf');
  assert.equal(parsed.invoiceType, '增值税专用发票');
  assert.equal(parsed.buyer.companyName, '苏州衡玻包装有限公司');
  assert.equal(parsed.seller.companyName, '苏州企孵宝企业服务有限公司');
  assert.equal(parsed.item.taxRate, '1%');
  assert.equal(parsed.totalAmount, '5000.00');

  const pdfPath = 'C:\\Users\\13742\\Desktop\\dzfp_26322000004886005216_苏州衡玻包装有限公司_20260617174313.pdf';
  await fs.access(pdfPath);

  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const issuerHeaders = { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' };
  const agentHeaders = { 'X-Agent-Token': 'test-agent-token', 'Content-Type': 'application/json' };

  try {
    const imported = await request(baseUrl, '/issuer/api/automation-samples/pdf', {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({ pdfPath, operator: 'PDF样本测试' })
    });
    assert.equal(imported.response.status, 201, JSON.stringify(imported.data));
    assert.equal(imported.data.request.status, 'pending');
    assert.equal(imported.data.request.sourceChannel, 'pdf_reverse_sample');
    assert.notEqual(imported.data.request.special.simulation, true);
    assert.equal(imported.data.request.special.originalInvoiceNumber, '26322000004886005216');
    assert.equal(imported.data.canStartAutomation, false);
    assert.equal(imported.data.missingFields.length, 0);
    assert.equal(imported.data.request.buyer.address || '', '');

    const complianceApproved = await request(baseUrl, `/issuer/api/compliance/reviews/${imported.data.request.id}/approve`, {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: '样本会计复核' })
    });
    assert.equal(complianceApproved.response.status, 200, JSON.stringify(complianceApproved.data));

    const ready = await request(baseUrl, `/issuer/api/requests/${imported.data.request.id}`, {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({
        operator: 'PDF样本测试',
        action: 'status_changed',
        status: 'ready_to_issue'
      })
    });
    assert.equal(ready.response.status, 200, JSON.stringify(ready.data));

    const started = await request(baseUrl, `/issuer/api/requests/${imported.data.request.id}/automation-jobs`, {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: 'PDF样本测试', region: 'jiangsu-suzhou' })
    });
    assert.equal(started.response.status, 201, JSON.stringify(started.data));
    assert.equal(started.data.job.status, 'waiting_owner_approval');
    assert.equal(started.data.approval.channel, 'local');
    assert.equal(started.data.approval.status, 'created');

    const approved = await request(baseUrl, `/automation/approvals/${started.data.approval.token}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: '老板A' })
    });
    assert.equal(approved.response.status, 200);
    assert.equal(approved.data.job.status, 'approved');

    const claimed = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'sample-agent-1', region: 'jiangsu-suzhou' })
    });
    assert.equal(claimed.response.status, 200, JSON.stringify(claimed.data));
    assert.equal(claimed.data.job.id, started.data.job.id);
    assert.equal(claimed.data.payload.sourceChannel, 'pdf_reverse_sample');
    assert.notEqual(claimed.data.payload.special.simulation, true);
    assert.ok(claimed.data.payload.automationFields.some((field) => field.fieldKey === 'buyer.companyName'));

    const busyClaim = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'sample-agent-1', region: 'jiangsu-suzhou' })
    });
    assert.equal(busyClaim.response.status, 200);
    assert.equal(busyClaim.data.job, null);

    const waiting = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/events`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'sample-agent-1',
        status: 'waiting_tax_auth',
        step: 'login_waiting',
        screenshotPath: 'C:\\tmp\\real-login.png'
      })
    });
    assert.equal(waiting.response.status, 200);

    const filling = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/events`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'sample-agent-1',
        status: 'filling',
        step: 'tax_auth_passed',
        taxAuthPassed: true
      })
    });
    assert.equal(filling.response.status, 200);

    const precheck = await request(baseUrl, `/agent/api/jobs/${claimed.data.job.id}/events`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'sample-agent-1',
        status: 'precheck_waiting_confirm',
        step: 'precheck',
        screenshotPath: 'C:\\tmp\\real-precheck.png',
        fieldComparisonPassed: true
      })
    });
    assert.equal(precheck.response.status, 200, JSON.stringify(precheck.data));
    assert.equal(precheck.data.job.status, 'precheck_waiting_confirm');

    const evidence = await request(baseUrl, `/issuer/api/automation-jobs/${claimed.data.job.id}/evidence`, {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(evidence.response.status, 200);
    assert.ok(evidence.data.fieldSnapshot.some((field) => field.fieldKey === 'seller.companyName'));
    assert.equal(evidence.data.fieldComparison.passed, true);
    assert.ok(evidence.data.evidence.some((item) => item.screenshotPath === 'C:\\tmp\\real-precheck.png'));

    console.log('PDF 样本真实预检链路测试通过：企业记忆补字段、老板授权、Agent 领取和 evidence 均正常。');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
