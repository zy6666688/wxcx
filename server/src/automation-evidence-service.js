const { readBusinessState } = require('./repositories/business-repository');
const { publicJob } = require('./automation-job-shared');

async function getAutomationJobEvidence(identity, jobId) {
  const store = await readBusinessState();
  const job = (store.automationJobs || []).find((item) => item.id === jobId);
  if (!job || (!identity.allTenants && job.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('自动化任务不存在'), { statusCode: 404 });
  }
  const approval = (store.automationApprovals || []).find((item) => item.id === job.ownerApprovalId);
  const agent = (store.vmAgents || []).find((item) => item.id === job.agentId);
  const vm = (store.vmPool || []).find((item) => item.id === job.vmId || item.name === job.vmId);
  const files = new Map((store.invoiceFiles || [])
    .filter((file) => file.invoiceRequestId === job.invoiceRequestId && file.role.startsWith('automation_'))
    .map((file) => [file.id, file]));
  return {
    job: publicJob(job),
    approval: approval || null,
    agent: agent || null,
    vm: vm || null,
    evidence: (job.evidence || []).map((item) => {
      const file = files.get(item.evidenceFileId);
      return file ? {
        ...item,
        file: {
          id: file.id,
          fileName: file.originalName,
          mimeType: file.mimeType,
          sha256: file.sha256,
          previewUrl: `/issuer/api/invoice-files/${encodeURIComponent(file.id)}/preview`,
          downloadUrl: `/issuer/api/invoice-files/${encodeURIComponent(file.id)}/download`
        }
      } : item;
    }),
    fieldSnapshot: job.fieldSnapshot || [],
    fieldComparison: job.fieldComparison || null,
    steps: job.steps || []
  };
}


module.exports = {
  getAutomationJobEvidence
};
