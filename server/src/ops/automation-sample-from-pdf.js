const { createAutomationSampleFromPdf } = require('../automation-sample-service');

async function run() {
  const pdfPath = process.argv[2];
  const result = await createAutomationSampleFromPdf({
    accountId: 'automation-sample',
    tenantId: 'default',
    displayName: 'PDF样本导入'
  }, { pdfPath, operator: 'PDF样本导入' }, { allowLocalPath: true });
  console.log(JSON.stringify({
    ok: true,
    existing: result.existing,
    requestId: result.request.id,
    requestNo: result.request.requestNo,
    status: result.request.status,
    sourceChannel: result.request.sourceChannel,
    originalInvoiceNumber: result.request.special && result.request.special.originalInvoiceNumber,
    canStartAutomation: result.canStartAutomation,
    missingFields: result.missingFields,
    memorySources: result.memorySources,
    parsed: result.parsed
  }, null, 2));
}

run().catch((error) => {
  console.error(JSON.stringify({
    ok: false,
    code: error.code || 'AUTOMATION_SAMPLE_FROM_PDF_FAILED',
    message: error.message,
    detail: error.detail
  }, null, 2));
  process.exitCode = 1;
});
