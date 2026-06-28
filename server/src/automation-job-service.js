const { requireAgent } = require('./automation-job-shared');
const {
  approveAutomationByToken,
  completeAgentJob,
  confirmAutomationSubmit,
  createAutomationJob,
  listAutomationJobs,
  markAutomationManualRequired
} = require('./automation-state-service');
const {
  claimAgentJob,
  getAgentJob,
  recordAgentEvent,
  registerAgent
} = require('./automation-agent-service');
const { getAutomationJobEvidence } = require('./automation-evidence-service');
const {
  assignAutomationJobVm,
  listAutomationQueue,
  moveAutomationQueueJob,
  pauseAutomationJob,
  resumeAutomationJob,
  switchAutomationJobVm
} = require('./automation-queue-service');

module.exports = {
  approveAutomationByToken,
  assignAutomationJobVm,
  claimAgentJob,
  completeAgentJob,
  confirmAutomationSubmit,
  createAutomationJob,
  getAutomationJobEvidence,
  getAgentJob,
  listAutomationQueue,
  listAutomationJobs,
  markAutomationManualRequired,
  moveAutomationQueueJob,
  pauseAutomationJob,
  recordAgentEvent,
  recordAgentEvidence: recordAgentEvent,
  registerAgent,
  resumeAutomationJob,
  switchAutomationJobVm,
  requireAgent
};
