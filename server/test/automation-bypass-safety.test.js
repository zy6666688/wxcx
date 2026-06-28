const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-automation-bypass-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';
process.env.AGENT_TOKEN = 'test-agent-token';
process.env.VM_PROVIDER = 'mock';
process.env.RPA_MODE = 'real_submit';
process.env.REAL_TAX_SUBMIT_ENABLED = '1';
process.env.AUTOMATION_TEST_BYPASS_OWNER_APPROVAL = '1';

const { createServer } = require('../src/server');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function run() {
  const pdfPath = 'C:\\Users\\13742\\Desktop\\dzfp_26322000004886005216_苏州衡玻包装有限公司_20260617174313.pdf';
  await fs.access(pdfPath);

  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const issuerHeaders = { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' };

  try {
    const imported = await request(baseUrl, '/issuer/api/automation-samples/pdf', {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({ pdfPath, operator: 'PDF样本测试' })
    });
    assert.equal(imported.response.status, 201, JSON.stringify(imported.data));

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

    const token = started.data.approval.approvalUrl.split('/').pop();
    const approved = await request(baseUrl, `/automation/approvals/${encodeURIComponent(token)}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ approvedBy: 'owner-test' })
    });
    assert.equal(approved.response.status, 200, JSON.stringify(approved.data));

    const agentHeaders = {
      'X-Agent-Token': 'test-agent-token',
      'Content-Type': 'application/json'
    };
    const claimed = await request(baseUrl, '/agent/api/jobs/claim', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({ agentId: 'agent-001', vmId: 'vm-001', region: 'jiangsu-suzhou' })
    });
    assert.equal(claimed.response.status, 200, JSON.stringify(claimed.data));
    assert.equal(claimed.data.job.id, started.data.job.id);

    const eventBodies = [
      { status: 'waiting_tax_auth', step: 'open_tax_portal', screenshotPath: 'C:\\tmp\\real-login.png' },
      { status: 'filling', step: 'tax_auth_passed', taxAuthPassed: true },
      {
        status: 'precheck_waiting_confirm',
        step: 'precheck',
        screenshotPath: 'C:\\tmp\\real-precheck.png',
        fieldComparisonPassed: true
      }
    ];
    for (const body of eventBodies) {
      const recorded = await request(baseUrl, `/agent/api/jobs/${started.data.job.id}/events`, {
        method: 'POST',
        headers: agentHeaders,
        body: JSON.stringify({ agentId: 'agent-001', ...body })
      });
      assert.equal(recorded.response.status, 200, JSON.stringify(recorded.data));
    }

    const submitComplianceApproved = await request(baseUrl, `/issuer/api/compliance/reviews/${imported.data.request.id}/approve`, {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: 'accountant-test' })
    });
    assert.equal(submitComplianceApproved.response.status, 200, JSON.stringify(submitComplianceApproved.data));

    const confirmed = await request(baseUrl, `/issuer/api/automation-jobs/${started.data.job.id}/confirm-submit`, {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: 'issuer-test' })
    });
    assert.equal(confirmed.response.status, 200, JSON.stringify(confirmed.data));

    const reusedOriginalNumber = await request(baseUrl, `/agent/api/jobs/${started.data.job.id}/result`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'agent-001',
        success: true,
        formalInvoiceNumber: imported.data.request.special.originalInvoiceNumber,
        formalInvoiceUrl: 'https://etax.example.invalid/invoice',
        screenshotPath: 'C:\\tmp\\issued.png'
      })
    });
    assert.equal(reusedOriginalNumber.response.status, 409, JSON.stringify(reusedOriginalNumber.data));
    assert.equal(reusedOriginalNumber.data.code, 'ORIGINAL_INVOICE_NUMBER_REUSE_FORBIDDEN');

    console.log('PDF 样本授权安全测试通过：real_submit 模式不走测试旁路，且拒绝复用 PDF 原票号。');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
