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

async function uploadPdf(baseUrl, pdfPath) {
  const login = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: 'automation_bypass_pdf_device', legacyAccountId: 'automation_bypass_pdf' })
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.data));
  const uploaded = await request(baseUrl, '/v1/attachments', {
    method: 'POST',
    headers: { Authorization: `Bearer ${login.data.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: path.basename(pdfPath),
      mimeType: 'application/pdf',
      contentBase64: (await fs.readFile(pdfPath)).toString('base64'),
      source: 'automation-bypass-test'
    })
  });
  assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data));
  return uploaded.data.attachment.id;
}

async function run() {
  const pdfPath = process.env.AUTOMATION_SAMPLE_PDF
    || 'C:\\Users\\13742\\Desktop\\dzfp_26322000004886005216_苏州衡玻包装有限公司_20260617174313.pdf';
  try {
    await fs.access(pdfPath);
  } catch (_) {
    console.log('未配置 AUTOMATION_SAMPLE_PDF，跳过 PDF 样本授权安全测试。');
    return;
  }

  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const issuerHeaders = { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' };

  try {
    const fileId = await uploadPdf(baseUrl, pdfPath);
    const imported = await request(baseUrl, '/issuer/api/automation-samples/pdf', {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({ fileId, operator: 'PDF样本测试' })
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

    const uploadedPrecheck = await request(baseUrl, `/agent/api/jobs/${started.data.job.id}/files`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'agent-001',
        role: 'precheck_evidence',
        fileName: 'real-precheck.png',
        mimeType: 'image/png',
        contentBase64: Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.from('real-precheck-evidence')
        ]).toString('base64')
      })
    });
    assert.equal(uploadedPrecheck.response.status, 201, JSON.stringify(uploadedPrecheck.data));
    const eventBodies = [
      { status: 'waiting_tax_auth', step: 'open_tax_portal', screenshotPath: 'C:\\tmp\\real-login.png' },
      { status: 'filling', step: 'tax_auth_passed', taxAuthPassed: true },
      {
        status: 'precheck_waiting_confirm',
        step: 'precheck',
        evidenceFileId: uploadedPrecheck.data.file.id,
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

    const agentView = await request(baseUrl, `/agent/api/jobs/${started.data.job.id}?agentId=agent-001`, {
      headers: agentHeaders
    });
    assert.equal(agentView.response.status, 200, JSON.stringify(agentView.data));
    assert.ok(agentView.data.submitAuthorization.submitPermitId);
    const resultEvidence = await request(baseUrl, `/agent/api/jobs/${started.data.job.id}/files`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'agent-001',
        role: 'result_evidence',
        fileName: 'issued.png',
        mimeType: 'image/png',
        contentBase64: Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.from('issued-result-evidence')
        ]).toString('base64')
      })
    });
    assert.equal(resultEvidence.response.status, 201, JSON.stringify(resultEvidence.data));
    const formalFile = await request(baseUrl, `/agent/api/jobs/${started.data.job.id}/files`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'agent-001',
        role: 'formal_invoice_pdf',
        fileName: 'issued.pdf',
        mimeType: 'application/pdf',
        contentBase64: Buffer.from('%PDF-1.4 issued-test').toString('base64')
      })
    });
    assert.equal(formalFile.response.status, 201, JSON.stringify(formalFile.data));
    const reusedOriginalNumber = await request(baseUrl, `/agent/api/jobs/${started.data.job.id}/result`, {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        agentId: 'agent-001',
        success: true,
        submitPermitId: agentView.data.submitAuthorization.submitPermitId,
        formalInvoiceNumber: imported.data.request.special.originalInvoiceNumber,
        formalInvoiceFileIds: [formalFile.data.file.id],
        resultEvidenceFileId: resultEvidence.data.file.id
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
