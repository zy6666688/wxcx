const assert = require('node:assert/strict');

let capturedRequest = null;
global.wx = {
  getStorageSync() {
    return { token: 'test-token', expiresAt: Date.now() + 60000 };
  },
  request(options) {
    capturedRequest = options;
    options.success({ statusCode: 201, data: { ok: true } });
  }
};

const {
  buildEditRequestPayload,
  createInvoiceRequest,
  submitEditedInvoiceRequest
} = require('../../services/invoice-request-service');

async function run() {
  const preview = {
    invoiceType: '数电票（通行费）',
    invoiceMedium: 'digital',
    invoiceKind: 'normal',
    businessScenario: 'cargo_transport',
    scenarioFields: { transportVehicleNumber: '苏E12345' },
    recipientEmail: 'buyer@example.com',
    recipientPhone: '',
    sourceScene: 'source=invoice',
    buyer: { companyName: '测试购买方', taxNumber: '913200000000000000' },
    seller: { companyName: '测试销售方', taxNumber: '913200000000000001' },
    items: [
      { name: '通行费A', quantity: '1', unitPrice: '100.00', amount: '100.00', taxRate: '3%', taxClassificationCode: '999' },
      { name: '通行费B', quantity: '2', unitPrice: '88.00', amount: '176.00', taxRate: '3%', taxClassificationCode: '999' }
    ],
    special: { tollEntry: '苏州入口', tollExit: '上海出口' },
    transport: { vehicleNumber: '苏E12345' },
    totalAmount: '276.00',
    totalWithoutTax: '260.38',
    totalTax: '15.62',
    submissionChecks: [],
    submissionSummary: { allPassed: true },
    responsibilitySummary: { customerAckRequiredCount: 1, canSubmit: true },
    buyerMeta: {
      headerType: 'company',
      verified: true,
      selectedCompanyId: 'buyer-1',
      unknownVerificationField: '不应发送'
    }
  };
  await createInvoiceRequest(preview);

  assert.equal(capturedRequest.path, '/v1/invoice-requests');
  assert.equal(capturedRequest.data.scenarioFields.transportVehicleNumber, '苏E12345');
  assert.equal(capturedRequest.data.recipientEmail, 'buyer@example.com');
  assert.equal(capturedRequest.data.sourceScene, 'source=invoice');
  assert.equal(capturedRequest.data.special.tollEntry, '苏州入口');
  assert.equal(capturedRequest.data.transport.vehicleNumber, '苏E12345');
  assert.equal(capturedRequest.data.items[1].unitPrice, '88.00');
  assert.equal(capturedRequest.data.totalAmount, '276.00');
  assert.equal(capturedRequest.data.responsibilitySummary.customerAckRequiredCount, 1);
  assert.equal(Object.hasOwn(capturedRequest.data, 'seller'), false);
  assert.equal(Object.hasOwn(capturedRequest.data, 'sellerTaxpayerType'), false);
  assert.equal(Object.hasOwn(capturedRequest.data, 'taxMethod'), false);

  await submitEditedInvoiceRequest('request-edit-1', preview, ['不应发送的警告'], ['attachment-1']);
  assert.equal(capturedRequest.path, '/v1/invoice-requests/request-edit-1/resubmit');
  assert.equal(capturedRequest.data.buyer.companyName, '测试购买方');
  assert.equal(capturedRequest.data.items[1].unitPrice, '88.00');
  assert.deepEqual(Object.keys(capturedRequest.data.items[0]).sort(), [
    'name', 'quantity', 'specification', 'unit', 'unitPrice'
  ]);
  assert.equal(capturedRequest.data.attachmentIds[0], 'attachment-1');
  assert.equal(Object.hasOwn(capturedRequest.data, 'buyerMeta'), false);
  assert.equal(Object.hasOwn(buildEditRequestPayload({ ...preview, buyerMeta: undefined }), 'buyerMeta'), false);
  [
    'invoiceType', 'invoiceMedium', 'invoiceKind', 'priceMode', 'includeTax',
    'totalAmount', 'totalWithoutTax', 'totalTax', 'seller', 'sellerTaxpayerType',
    'taxMethod', 'taxPolicyVersion', 'submissionChecks', 'submissionSummary',
    'responsibilitySummary', 'warnings'
  ].forEach((key) => assert.equal(Object.hasOwn(capturedRequest.data, key), false, `edit payload leaked ${key}`));
}

run().then(() => {
  console.log('sample edit payload test passed');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
