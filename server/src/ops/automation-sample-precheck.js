process.env.RPA_MODE = process.env.RPA_MODE || 'precheck_only';
process.env.REAL_TAX_SUBMIT_ENABLED = process.env.REAL_TAX_SUBMIT_ENABLED || '0';

const { createAutomationSampleFromPdf } = require('../automation-sample-service');
const {
  createAutomationJob,
  getAutomationJobEvidence,
  listAutomationJobs
} = require('../automation-job-service');

const ACTIVE_STATUSES = new Set([
  'waiting_owner_approval',
  'approved',
  'vm_assigned',
  'waiting_tax_auth',
  'filling',
  'precheck_waiting_confirm',
  'submitting'
]);

function printEvidence(sample, evidence) {
  console.log(JSON.stringify({
    ok: true,
    requestId: sample.request.id,
    requestNo: sample.request.requestNo,
    jobId: evidence.job.id,
    jobStatus: evidence.job.status,
    approvalStatus: evidence.approval && evidence.approval.status,
    approvalUrl: evidence.approval && evidence.approval.approvalUrl,
    sourceChannel: sample.request.sourceChannel,
    originalInvoiceNumber: sample.request.special && sample.request.special.originalInvoiceNumber,
    fieldSnapshotCount: evidence.fieldSnapshot.length,
    evidenceCount: evidence.evidence.length,
    fieldComparison: evidence.fieldComparison,
    steps: evidence.steps.map((step) => ({
      status: step.status,
      step: step.step,
      message: step.message,
      screenshotPath: step.screenshotPath
    }))
  }, null, 2));
}

async function run() {
  const pdfPath = process.argv[2] || process.env.AUTOMATION_SAMPLE_PDF;
  const identity = {
    allTenants: true,
    accountId: 'automation-sample',
    tenantId: 'default',
    displayName: 'PDF样本预检'
  };
  const sample = await createAutomationSampleFromPdf(
    identity,
    { pdfPath, operator: 'PDF样本预检' },
    { allowLocalPath: true }
  );
  if (!sample.canStartAutomation) {
    console.log(JSON.stringify({
      ok: false,
      code: 'PDF_SAMPLE_FIELDS_MISSING',
      requestId: sample.request.id,
      requestNo: sample.request.requestNo,
      status: sample.request.status,
      missingFields: sample.missingFields,
      message: 'PDF 样本缺少真实专票字段，请先从企业记忆库或后台客户资料补齐后再发起真实税局预检'
    }, null, 2));
    process.exitCode = 1;
    return;
  }
  let started;
  try {
    started = await createAutomationJob(identity, sample.request.id, {
      operator: 'PDF样本预检',
      region: process.env.TAX_PORTAL_REGION || 'jiangsu-suzhou'
    });
  } catch (error) {
    if (error.code !== 'AUTOMATION_JOB_ALREADY_ACTIVE') throw error;
    const existing = await listAutomationJobs(identity, sample.request.id);
    const active = existing.jobs.find((job) => ACTIVE_STATUSES.has(job.status));
    if (!active) throw error;
    const evidence = await getAutomationJobEvidence(identity, active.id);
    printEvidence(sample, evidence);
    return;
  }
  const evidence = await getAutomationJobEvidence(identity, started.job.id);
  printEvidence(sample, evidence);
}

run().catch((error) => {
  console.error(JSON.stringify({
    ok: false,
    code: error.code || 'AUTOMATION_SAMPLE_PRECHECK_FAILED',
    message: error.message
  }, null, 2));
  process.exitCode = 1;
});
