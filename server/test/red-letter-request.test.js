const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `red-letter-request-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'test-admin-key';

const { createServer } = require('../src/server');
let buyerSequence = 0;

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function clientLogin(baseUrl, suffix) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId: `red_letter_device_${suffix}`,
      legacyAccountId: `red_letter_account_${suffix}`
    })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return {
    Authorization: `Bearer ${result.data.token}`,
    'Content-Type': 'application/json'
  };
}

async function tenantId(baseUrl, headers) {
  const result = await request(baseUrl, '/v1/tenant/preferences', { headers });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return result.data.account.tenantId;
}

async function saveSellerProfile(baseUrl, headers) {
  const seller = await request(baseUrl, '/admin/api/tenant/seller-profile', {
    method: 'PUT',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tenantId: await tenantId(baseUrl, headers),
      companyName: '红字销售方有限公司',
      taxNumber: '91320594MA21RED001',
      address: '苏州市红字路1号',
      phone: '0512-88889999',
      bankName: '招商银行苏州分行',
      bankAccount: '6214830210000000000',
      payee: '红字收款人',
      reviewer: '红字复核人',
      drawer: '红字开票人',
      taxpayerType: 'general',
      industry: '现代服务',
      taxRegion: '江苏苏州',
      taxMethod: 'general',
      defaultInvoiceMedium: 'digital',
      defaultInvoiceKind: 'normal',
      defaultBusinessScenario: 'normal'
    })
  });
  assert.equal(seller.response.status, 200, JSON.stringify(seller.data));
}

async function createInvoice(baseUrl, headers, buyerName) {
  const buyerTaxNumber = `91320594MA21BUY${String(++buyerSequence).padStart(3, '0')}`;
  const created = await request(baseUrl, '/v1/invoice-requests', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      invoiceType: '增值税电子普通发票',
      includeTax: true,
      buyer: { companyName: buyerName, taxNumber: buyerTaxNumber },
      items: [{
        name: '*现代服务*红字测试费',
        unit: '项',
        quantity: 1,
        unitPrice: 106,
        taxRate: '6%',
        taxClassificationCode: '3040603990000000000',
        taxClassificationName: '生产生活服务',
        amountWithoutTax: '100.00',
        taxAmount: '6.00',
        amount: '106.00'
      }],
      totalAmount: '106.00',
      buyerMeta: {
        headerType: 'company',
        verified: true,
        selectedCompanyId: buyerTaxNumber,
        sourceLabel: '测试企业查询',
        matchStatus: `已选择：${buyerName}`,
        verifiedAt: '2026-06-29T00:00:00.000Z'
      }
    })
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  return created.data.request;
}

async function markIssued(baseUrl, requestId, formalInvoiceNumber = 'BLUE-001') {
  const approved = await request(baseUrl, `/issuer/api/compliance/reviews/${requestId}/approve`, {
    method: 'POST',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({ operator: '红字会计' })
  });
  assert.equal(approved.response.status, 200, JSON.stringify(approved.data));
  const issued = await request(baseUrl, `/issuer/api/requests/${requestId}`, {
    method: 'PATCH',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operator: '红字开票员',
      status: 'issued',
      formalInvoiceNumber,
      formalInvoiceUrl: `https://example.test/${formalInvoiceNumber}.pdf`
    })
  });
  assert.equal(issued.response.status, 200, JSON.stringify(issued.data));
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const headers = await clientLogin(baseUrl, 'one');
    await saveSellerProfile(baseUrl, headers);
    const blue = await createInvoice(baseUrl, headers, '红字客户有限公司');
    const pendingRed = await request(baseUrl, `/v1/invoice-requests/${blue.id}/red-letter-request`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ reason: '未开具不能冲红' })
    });
    assert.equal(pendingRed.response.status, 409);

    await markIssued(baseUrl, blue.id);
    const red = await request(baseUrl, `/v1/invoice-requests/${blue.id}/red-letter-request`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ reason: 'sales_return', mode: 'full', buyerConfirmationStatus: 'not_confirmed', note: '购买方退货' })
    });
    assert.equal(red.response.status, 201, JSON.stringify(red.data));
    assert.equal(red.data.request.sourceChannel, 'red_letter');
    assert.equal(red.data.lifecycleAction.status, 'confirmed');
    assert.equal(red.data.lifecycleAction.requiresCounterpartyConfirmation, false);
    assert.equal(red.data.request.executionDecision.binding.counterpartyConfirmationRequired, false);
    assert.equal(red.data.request.special.originalInvoiceRequestId, blue.id);
    assert.equal(red.data.request.totalAmount, '-106.00');
    assert.equal(red.data.request.auditTrail[0].action, 'red_letter_requested');

    const duplicateRed = await request(baseUrl, `/v1/invoice-requests/${blue.id}/red-letter-request`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ reason: 'sales_return', mode: 'full', buyerConfirmationStatus: 'not_confirmed', note: '重复冲红' })
    });
    assert.equal(duplicateRed.response.status, 409);
    assert.equal(duplicateRed.data.code, 'RED_LETTER_ALREADY_EXISTS');

    await markIssued(baseUrl, red.data.request.id, 'RED-001');
    const redList = await request(baseUrl, '/v1/invoice-requests?sourceChannel=red_letter', { headers });
    assert.equal(redList.response.status, 200);
    assert.equal(redList.data.requests[0].status, 'issued');
    assert.equal(redList.data.requests[0].formalInvoiceNumber, 'RED-001');

    const blueList = await request(baseUrl, '/v1/invoice-requests', { headers });
    const blueAfterRed = blueList.data.requests.find((item) => item.id === blue.id);
    assert.equal(blueAfterRed.redLetterStatus, 'issued');
    assert.equal(blueAfterRed.redLetterInvoiceNumber, 'RED-001');

    const confirmationBlue = await createInvoice(baseUrl, headers, '需确认客户有限公司');
    await markIssued(baseUrl, confirmationBlue.id, 'BLUE-002');
    const confirmationRed = await request(baseUrl, `/v1/invoice-requests/${confirmationBlue.id}/red-letter-request`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ reason: 'sales_return', mode: 'full', buyerConfirmationStatus: 'usage_confirmed' })
    });
    assert.equal(confirmationRed.response.status, 201, JSON.stringify(confirmationRed.data));
    assert.equal(confirmationRed.data.lifecycleAction.status, 'confirmation_required');
    assert.equal(confirmationRed.data.lifecycleAction.requiresCounterpartyConfirmation, true);
    assert.equal(confirmationRed.data.request.executionDecision.mode, 'manual');
    assert.equal(confirmationRed.data.request.executionDecision.binding.counterpartyConfirmationRequired, true);
    assert.equal(confirmationRed.data.request.executionDecision.reasonCodes.includes('RED_COUNTERPARTY_CONFIRMATION_REQUIRED'), true);
    const confirmationCapabilityKey = confirmationRed.data.request.executionDecision.capabilityKey;
    const approvedConfirmationRed = await request(baseUrl, `/issuer/api/compliance/reviews/${confirmationRed.data.request.id}/approve`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '红字会计' })
    });
    assert.equal(approvedConfirmationRed.response.status, 200, JSON.stringify(approvedConfirmationRed.data));
    const blockedBeforeConfirmation = await request(baseUrl, `/issuer/api/requests/${confirmationRed.data.request.id}`, {
      method: 'PATCH',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operator: '红字开票员', status: 'issued', formalInvoiceNumber: 'RED-002', formalInvoiceUrl: 'https://example.test/RED-002.pdf' })
    });
    assert.equal(blockedBeforeConfirmation.response.status, 409);
    assert.equal(blockedBeforeConfirmation.data.code, 'RED_CONFIRMATION_REQUIRED');
    const sheet = await request(baseUrl, `/issuer/api/lifecycle-actions/${confirmationRed.data.lifecycleAction.id}/confirmation-sheet`, {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ redConfirmationNo: 'CONFIRM-002', evidenceReference: 'evidence://sheet-002', reason: '已创建确认单' })
    });
    assert.equal(sheet.response.status, 201, JSON.stringify(sheet.data));
    assert.equal(sheet.data.action.status, 'waiting_counterparty');
    const counterparty = await request(baseUrl, `/issuer/api/lifecycle-actions/${confirmationRed.data.lifecycleAction.id}/confirmation`, {
      method: 'PATCH',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ counterpartyEvidenceReference: 'evidence://counterparty-002', reason: '对方已确认' })
    });
    assert.equal(counterparty.response.status, 200, JSON.stringify(counterparty.data));
    assert.equal(counterparty.data.action.status, 'confirmed');
    assert.equal(counterparty.data.action.requiresCounterpartyConfirmation, true);
    await markIssued(baseUrl, confirmationRed.data.request.id, 'RED-002');
    const confirmedRedList = await request(baseUrl, '/v1/invoice-requests?sourceChannel=red_letter', { headers });
    const confirmationRedAfterIssue = confirmedRedList.data.requests.find((item) => item.id === confirmationRed.data.request.id);
    assert.equal(confirmationRedAfterIssue.executionDecision.mode, 'manual');
    assert.equal(confirmationRedAfterIssue.executionDecision.binding.counterpartyConfirmationRequired, true);
    assert.equal(confirmationRedAfterIssue.executionDecision.capabilityKey, confirmationCapabilityKey);

    const otherHeaders = await clientLogin(baseUrl, 'two');
    const isolated = await request(baseUrl, `/v1/invoice-requests/${blue.id}/red-letter-request`, {
      method: 'POST',
      headers: otherHeaders,
      body: JSON.stringify({ reason: '跨租户尝试' })
    });
    assert.equal(isolated.response.status, 404);

    console.log('red-letter-request.test.js passed');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
