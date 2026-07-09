const {
  approveAutomationByToken,
  decideAutomationByToken,
  classifyAutomationJobError,
  completeAgentJob,
  confirmAutomationSubmit,
  controlAutomationJob,
  createAutomationJob,
  listAutomationJobs,
  markAutomationManualRequired,
  resolveUnknownAutomationResult,
  retryAutomationJob
} = require('./automation-state-service');
const {
  claimAgentJob,
  getAgentJob,
  getAgentTaxLoginSecret,
  recordAgentEvent,
  recordRedConfirmationCheck,
  recordRedConfirmationResult,
  registerAgent,
  requireAgent,
  revokeAgentCredential,
  rotateAgentCredential,
  uploadAgentJobFile
} = require('./automation-agent-service');
const { getAutomationJobEvidence } = require('./automation-evidence-service');
const {
  assignAutomationJobVm,
  listAutomationVms,
  listAutomationQueue,
  moveAutomationQueueJob,
  pauseAutomationJob,
  pauseAutomationVm,
  resumeAutomationJob,
  resumeAutomationVm,
  switchAutomationJobVm
} = require('./automation-queue-service');

module.exports = {
  approveAutomationByToken,
  decideAutomationByToken,
  classifyAutomationJobError,
  assignAutomationJobVm,
  claimAgentJob,
  completeAgentJob,
  confirmAutomationSubmit,
  controlAutomationJob,
  createAutomationJob,
  getAutomationJobEvidence,
  getAgentJob,
  getAgentTaxLoginSecret,
  listAutomationVms,
  listAutomationQueue,
  listAutomationJobs,
  markAutomationManualRequired,
  moveAutomationQueueJob,
  pauseAutomationJob,
  pauseAutomationVm,
  recordAgentEvent,
  recordRedConfirmationCheck,
  recordRedConfirmationResult,
  recordAgentEvidence: recordAgentEvent,
  registerAgent,
  resolveUnknownAutomationResult,
  resumeAutomationJob,
  resumeAutomationVm,
  retryAutomationJob,
  revokeAgentCredential,
  rotateAgentCredential,
  uploadAgentJobFile,
  switchAutomationJobVm,
  requireAgent
};
