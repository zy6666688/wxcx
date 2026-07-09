const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Blob } = require('node:buffer');

const temporaryDirectory = path.join(os.tmpdir(), `p0-entry-control-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.STORAGE_BACKEND = 'json';
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';
process.env.AGENT_TOKEN = 'test-agent-token';
process.env.VM_PROVIDER = 'mock';
process.env.TAX_PORTAL_SECRET_KEY = Buffer.alloc(32, 3).toString('base64');

const { createServer } = require('../src/server');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

function jsonHeaders(extra = {}) {
  return { 'Content-Type': 'application/json', ...extra };
}

async function clientLogin(baseUrl) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({
      deviceId: 'p0_entry_device_12345678',
      legacyAccountId: 'demo_shared_pilot'
    })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return {
    token: result.data.token,
    headers: jsonHeaders({ Authorization: `Bearer ${result.data.token}` }),
    tenantId: result.data.account.tenantId
  };
}

async function saveSellerProfile(baseUrl, tenantId) {
  const result = await request(baseUrl, '/admin/api/tenant/seller-profile', {
    method: 'PUT',
    headers: jsonHeaders({ 'X-Admin-Key': 'test-admin-key' }),
    body: JSON.stringify({
      tenantId,
      companyName: '趣创闭环销售方有限公司',
      taxNumber: '913205940000000001',
      address: '苏州市工业园区闭环路 1 号',
      phone: '0512-88886666',
      bankName: '招商银行苏州分行',
      bankAccount: '6214830210000000000',
      payee: '闭环收款人',
      reviewer: '闭环复核人',
      drawer: '闭环开票人',
      taxpayerType: 'general',
      industry: '现代服务',
      taxRegion: '江苏苏州',
      taxMethod: 'general',
      defaultInvoiceMedium: 'digital',
      defaultInvoiceKind: 'normal',
      defaultBusinessScenario: 'normal',
      taxPortalLogin: {
        account: 'tenant-tax-account',
        region: 'jiangsu-suzhou',
        loginMode: 'password_sms',
        portalUrl: 'https://tax.example.test/login',
        password: 'tenant-tax-password'
      }
    })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
}

function invoiceInput(suffix, sourceChannel, sourceScene = '') {
  const amount = 106 + suffix;
  return {
    invoiceType: '增值税电子普通发票',
    invoiceMedium: 'digital',
    invoiceKind: 'normal',
    businessScenario: 'normal',
    includeTax: true,
    sourceChannel,
    sourceScene,
    buyer: {
      companyName: `趣创闭环客户${suffix}有限公司`,
      taxNumber: `91320595000000${String(suffix).padStart(4, '0')}`
    },
    buyerMeta: {
      headerType: 'company',
      verified: true,
      selectedCompanyId: `91320595000000${String(suffix).padStart(4, '0')}`,
      sourceLabel: sourceScene ? '扫码入口测试' : '手工填开测试'
    },
    items: [{
      name: '*现代服务*技术服务费',
      unit: '项',
      quantity: 1,
      unitPrice: amount,
      taxRate: '6%'
    }],
    totalAmount: amount.toFixed(2),
    submissionChecks: [{
      key: 'buyer_identity',
      title: '购买方企业核验',
      status: 'passed',
      detail: '闭环测试已确认购买方全称和税号。'
    }],
    submissionSummary: { blockingCount: 0, warningCount: 0, passedCount: 1, allPassed: true }
  };
}

async function createClientRequest(baseUrl, headers, input) {
  const result = await request(baseUrl, '/v1/invoice-requests', {
    method: 'POST',
    headers,
    body: JSON.stringify(input)
  });
  assert.equal(result.response.status, 201, JSON.stringify(result.data));
  return result.data.request;
}

async function assertInControlCenter(baseUrl, requestRecord, expected) {
  const issuerList = await request(baseUrl, `/issuer/api/requests?keyword=${encodeURIComponent(requestRecord.requestNo)}`, {
    headers: { 'X-Admin-Key': 'test-admin-key' }
  });
  assert.equal(issuerList.response.status, 200, JSON.stringify(issuerList.data));
  assert.equal(issuerList.data.requests.length, 1);
  assert.equal(issuerList.data.requests[0].sourceChannel, expected.sourceChannel);
  assert.equal(issuerList.data.requests[0].status, expected.status || 'pending');

  const tasks = await request(baseUrl, `/issuer/api/control-center/tasks?keyword=${encodeURIComponent(requestRecord.requestNo)}`, {
    headers: { 'X-Admin-Key': 'test-admin-key' }
  });
  assert.equal(tasks.response.status, 200, JSON.stringify(tasks.data));
  assert.equal(tasks.data.tasks.length, 1);
  assert.equal(tasks.data.tasks[0].lane, expected.lane || 'new');
  return issuerList.data.requests[0];
}

async function approveAndSetStatus(baseUrl, requestId, status) {
  const approved = await request(baseUrl, `/issuer/api/compliance/reviews/${requestId}/approve`, {
    method: 'POST',
    headers: jsonHeaders({ 'X-Admin-Key': 'test-admin-key' }),
    body: JSON.stringify({ operator: '闭环会计' })
  });
  assert.equal(approved.response.status, 200, JSON.stringify(approved.data));
  const updated = await request(baseUrl, `/issuer/api/requests/${requestId}`, {
    method: 'PATCH',
    headers: jsonHeaders({ 'X-Admin-Key': 'test-admin-key' }),
    body: JSON.stringify({
      operator: '闭环开票员',
      status,
      formalInvoiceNumber: status === 'issued' ? `BLUE-${Date.now()}` : '',
      formalInvoiceUrl: status === 'issued' ? 'https://example.test/blue.pdf' : ''
    })
  });
  assert.equal(updated.response.status, 200, JSON.stringify(updated.data));
  return updated.data.request;
}

async function rollbackForSupplement(baseUrl, requestId) {
  const claimed = await request(baseUrl, `/issuer/api/requests/${requestId}`, {
    method: 'PATCH',
    headers: jsonHeaders({ 'X-Admin-Key': 'test-admin-key' }),
    body: JSON.stringify({ operator: '闭环会计', status: 'claimed', action: 'claim' })
  });
  assert.equal(claimed.response.status, 200, JSON.stringify(claimed.data));
  const reviewing = await request(baseUrl, `/issuer/api/requests/${requestId}`, {
    method: 'PATCH',
    headers: jsonHeaders({ 'X-Admin-Key': 'test-admin-key' }),
    body: JSON.stringify({ operator: '闭环会计', status: 'reviewing', action: 'status_changed' })
  });
  assert.equal(reviewing.response.status, 200, JSON.stringify(reviewing.data));
  const result = await request(baseUrl, `/issuer/api/requests/${requestId}/rollback`, {
    method: 'POST',
    headers: jsonHeaders({ 'X-Admin-Key': 'test-admin-key' }),
    body: JSON.stringify({
      operator: '闭环会计',
      reason: '请补充合同附件',
      customerMessage: '请上传合同附件后重新提交',
      missingTypes: ['attachment'],
      nextStatus: 'needs_customer_info'
    })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.request.status, 'needs_customer_info');
  assert.equal(result.data.request.rollbackInfo.customerMessage, '请上传合同附件后重新提交');
  return result.data.request;
}

async function uploadClientAttachment(baseUrl, headers) {
  const result = await request(baseUrl, '/v1/attachments', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      fileName: '补充合同.pdf',
      mimeType: 'application/pdf',
      contentBase64: Buffer.from('%PDF-1.4 p0 supplement', 'utf8').toString('base64'),
      note: '补资料闭环附件'
    })
  });
  assert.equal(result.response.status, 201, JSON.stringify(result.data));
  return result.data.attachment;
}

async function clientSupplementAndResubmit(baseUrl, headers, requestId, attachmentId) {
  const supplemented = await request(baseUrl, `/v1/invoice-requests/${requestId}/supplement`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ attachmentIds: [attachmentId] })
  });
  assert.equal(supplemented.response.status, 200, JSON.stringify(supplemented.data));
  assert.equal(supplemented.data.request.status, 'needs_customer_info');
  assert.equal(supplemented.data.request.attachmentIds.includes(attachmentId), true);

  const resubmitted = await request(baseUrl, `/v1/invoice-requests/${requestId}/resubmit`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ attachmentIds: [attachmentId], remark: '客户已补充合同附件' })
  });
  assert.equal(resubmitted.response.status, 200, JSON.stringify(resubmitted.data));
  assert.equal(resubmitted.data.request.status, 'pending');
  assert.ok(resubmitted.data.request.samplePreview || resubmitted.data.request.sampleSnapshot);
  return resubmitted.data.request;
}

async function uploadFormalInvoiceFile(baseUrl, requestId) {
  const uploaded = await request(baseUrl, `/issuer/api/requests/${requestId}/files`, {
    method: 'POST',
    headers: jsonHeaders({ 'X-Admin-Key': 'test-admin-key' }),
    body: JSON.stringify({
      role: 'formal_invoice_pdf',
      fileName: '正式发票.pdf',
      mimeType: 'application/pdf',
      contentBase64: Buffer.from('%PDF-1.4 p0 official invoice', 'utf8').toString('base64')
    })
  });
  assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data));
  return uploaded.data.file;
}

async function markIssuedWithFile(baseUrl, requestId, fileId) {
  await approveAndSetStatus(baseUrl, requestId, 'ready_to_issue');
  const issued = await request(baseUrl, `/issuer/api/requests/${requestId}`, {
    method: 'PATCH',
    headers: jsonHeaders({ 'X-Admin-Key': 'test-admin-key' }),
    body: JSON.stringify({
      operator: '闭环开票员',
      status: 'issued',
      formalInvoiceNumber: `P0-${Date.now()}`,
      formalInvoiceFileId: fileId
    })
  });
  assert.equal(issued.response.status, 200, JSON.stringify(issued.data));
  assert.equal(issued.data.request.status, 'issued');
  assert.ok(issued.data.request.formalInvoiceUrl);
  return issued.data.request;
}

async function importCsvBatch(baseUrl, token) {
  const csv = [
    ['发票序号', '购买方全称', '信用代码', '项目名称', '单位', '数量', '单价', '税率'],
    ['P0-1', '趣创批量闭环客户有限公司', '913205940000009001', '*现代服务*咨询服务费', '项', '1', '106', '6%']
  ].map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'p0-batch.csv');
  const imported = await fetch(`${baseUrl}/v1/batches/import`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form
  });
  const importData = await imported.json();
  assert.equal(imported.status, 201, JSON.stringify(importData));
  assert.equal(importData.batch.invalidCount, 0);
  return importData.batch;
}

async function submitBatch(baseUrl, headers, batchId) {
  const submitted = await request(baseUrl, `/v1/batches/${batchId}/confirm`, {
    method: 'POST',
    headers,
    body: JSON.stringify({})
  });
  assert.equal(submitted.response.status, 200, JSON.stringify(submitted.data));
  assert.equal(submitted.data.submitted, true);
  assert.equal(submitted.data.payment, null);
  assert.equal(submitted.data.invoiceRequests.length, 1);
  assert.equal(submitted.data.batch.tasks[0].invoiceRequestId, submitted.data.invoiceRequests[0].id);
  assert.equal(submitted.data.batch.tasks[0].requestNo, submitted.data.invoiceRequests[0].requestNo);
  return submitted.data;
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const client = await clientLogin(baseUrl);
    await saveSellerProfile(baseUrl, client.tenantId);

    const manual = await createClientRequest(baseUrl, client.headers, invoiceInput(1, 'manual'));
    await assertInControlCenter(baseUrl, manual, { sourceChannel: 'manual' });

    const scan = await createClientRequest(baseUrl, client.headers, invoiceInput(2, 'mini_program_code', 'source=invoice'));
    assert.equal(scan.sourceScene, 'source=invoice');
    await assertInControlCenter(baseUrl, scan, { sourceChannel: 'mini_program_code' });

    const batch = await importCsvBatch(baseUrl, client.token);
    const submittedBatch = await submitBatch(baseUrl, client.headers, batch.id);
    const batchRequest = submittedBatch.invoiceRequests[0];
    assert.equal(batchRequest.sourceChannel, 'batch');
    await assertInControlCenter(baseUrl, batchRequest, { sourceChannel: 'batch' });
    const issuerBatchResults = await request(baseUrl, `/issuer/api/batches/${batch.id}/results`, {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(issuerBatchResults.response.status, 200, JSON.stringify(issuerBatchResults.data));
    assert.equal(issuerBatchResults.data.results[0].requestNo, batchRequest.requestNo);

    const blue = await createClientRequest(baseUrl, client.headers, invoiceInput(3, 'manual'));
    await approveAndSetStatus(baseUrl, blue.id, 'issued');
    const red = await request(baseUrl, `/v1/invoice-requests/${blue.id}/red-letter-request`, {
      method: 'POST',
      headers: client.headers,
      body: JSON.stringify({ reason: 'invoice_error', buyerConfirmationStatus: 'not_confirmed', note: '闭环测试冲红' })
    });
    assert.equal(red.response.status, 201, JSON.stringify(red.data));
    assert.equal(red.data.request.sourceChannel, 'red_letter');
    assert.equal(red.data.request.special.originalInvoiceRequestId, blue.id);
    assert.match(red.data.request.totalAmount, /^-/);
    await assertInControlCenter(baseUrl, red.data.request, { sourceChannel: 'red_letter' });

    const supplement = await createClientRequest(baseUrl, client.headers, invoiceInput(4, 'manual'));
    await rollbackForSupplement(baseUrl, supplement.id);
    await assertInControlCenter(baseUrl, supplement, { sourceChannel: 'manual', status: 'needs_customer_info' });
    const attachment = await uploadClientAttachment(baseUrl, client.headers);
    const resubmitted = await clientSupplementAndResubmit(baseUrl, client.headers, supplement.id, attachment.id);
    await assertInControlCenter(baseUrl, resubmitted, { sourceChannel: 'manual', status: 'pending' });
    const formalFile = await uploadFormalInvoiceFile(baseUrl, supplement.id);
    const issued = await markIssuedWithFile(baseUrl, supplement.id, formalFile.id);
    const clientFiles = await request(baseUrl, `/v1/invoice-requests/${supplement.id}/files`, {
      headers: client.headers
    });
    assert.equal(clientFiles.response.status, 200, JSON.stringify(clientFiles.data));
    assert.equal(clientFiles.data.files.some((file) => file.id === formalFile.id), true);
    const clientList = await request(baseUrl, `/v1/invoice-requests?keyword=${encodeURIComponent(issued.requestNo)}`, {
      headers: client.headers
    });
    assert.equal(clientList.response.status, 200, JSON.stringify(clientList.data));
    assert.equal(clientList.data.requests[0].status, 'issued');
    assert.ok(clientList.data.requests[0].samplePreview || clientList.data.requests[0].sampleSnapshot);

    console.log('p0-entry-control-center-closure.test.js passed');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
