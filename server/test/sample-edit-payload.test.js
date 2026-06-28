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

const { createInvoiceRequest } = require('../../services/invoice-request-service');

async function run() {
  await createInvoiceRequest({
    invoiceType: '数电票（通行费）',
    businessScenario: 'cargo_transport',
    scenarioFields: { transportVehicleNumber: '苏E12345' },
    buyer: { companyName: '测试购买方', taxNumber: '913200000000000000' },
    seller: { companyName: '测试销售方', taxNumber: '913200000000000001' },
    items: [
      { name: '通行费A', quantity: '1', unitPrice: '100.00', amount: '100.00' },
      { name: '通行费B', quantity: '2', unitPrice: '88.00', amount: '176.00' }
    ],
    special: { tollEntry: '苏州入口', tollExit: '上海出口' },
    transport: { vehicleNumber: '苏E12345' },
    totalAmount: '276.00',
    totalWithoutTax: '260.38',
    totalTax: '15.62',
    submissionChecks: [],
    submissionSummary: { allPassed: true }
  });

  assert.equal(capturedRequest.path, '/v1/invoice-requests');
  assert.equal(capturedRequest.data.scenarioFields.transportVehicleNumber, '苏E12345');
  assert.equal(capturedRequest.data.special.tollEntry, '苏州入口');
  assert.equal(capturedRequest.data.transport.vehicleNumber, '苏E12345');
  assert.equal(capturedRequest.data.items[1].unitPrice, '88.00');
  assert.equal(capturedRequest.data.totalAmount, '276.00');
}

run().then(() => {
  console.log('sample edit payload test passed');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
