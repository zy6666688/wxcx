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
  return {
    job: publicJob(job),
    approval: approval || null,
    agent: agent || null,
    vm: vm || null,
    evidence: job.evidence || [],
    fieldSnapshot: job.fieldSnapshot || [],
    fieldComparison: job.fieldComparison || null,
    steps: job.steps || []
  };
}


module.exports = {
  getAutomationJobEvidence
};