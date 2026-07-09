'use strict';

const {
  assignControlCenterTask,
  bulkUpdateControlCenterTasks,
  claimControlCenterTask,
  releaseControlCenterTask,
  updateControlCenterTaskPriority
} = require('./control-center-task-service');
const {
  assignAutomationJobVm,
  classifyAutomationJobError,
  controlAutomationJob,
  confirmAutomationSubmit,
  createAutomationJob,
  markAutomationManualRequired,
  moveAutomationQueueJob,
  pauseAutomationJob,
  pauseAutomationVm,
  resumeAutomationJob,
  resumeAutomationVm,
  resolveUnknownAutomationResult,
  retryAutomationJob,
  switchAutomationJobVm
} = require('./automation-job-service');
const { manualCompleteIssueJob } = require('./invoice-job-service');
const { updateIssuerRequest } = require('./invoice-request-service');
const { resolveExceptionTask } = require('./exception-task-service');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { provisionVmPool, resetVm, startVm } = require('./vm-orchestrator');
const {
  clearTaxTerminalLock,
  pauseTaxTerminal,
  resumeTaxTerminal
} = require('./tax-terminal-service');
const {
  approveSellerProfileChangeRequest,
  rejectSellerProfileChangeRequest
} = require('./seller-profile-change-service');
const { assertRealIssuanceAllowed, isSampleOnly } = require('./product-mode');

function cleanText(value, maxLength = 500) {
  return String(value || '').trim().slice(0, maxLength);
}

function commandId() {
  return `cc_cmd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

const REASON_REQUIRED = new Set([
  'bulk_manual_required',
  'classify_error',
  'clear_terminal_lock',
  'interrupt_job',
  'manual_required',
  'manual_complete_issue_job',
  'pause_job',
  'pause_vm',
  'pause_terminal',
  'request_status_transition',
  'resolve_unknown_result',
  'seller_profile_change_approve',
  'seller_profile_change_reject',
  'resolve_exception_task',
  'update_instruction'
]);

const REQUEST_STATUS_COMMANDS = new Set(['issued', 'issue_failed', 'rejected', 'cancelled']);
const SAMPLE_ONLY_COMMANDS = new Set([
  'assign',
  'bulk_claim',
  'bulk_release',
  'bulk_set_priority',
  'claim',
  'release',
  'request_status_transition',
  'resolve_exception_task',
  'seller_profile_change_approve',
  'seller_profile_change_reject',
  'set_priority'
]);

function inputFor(identity, input) {
  const payload = input.payload && typeof input.payload === 'object' ? input.payload : {};
  const operator = cleanText(input.operator || payload.operator || identity.displayName || identity.accountId, 120);
  const reason = cleanText(input.reason || payload.reason || input.message || payload.message, 1000);
  return { payload, operator, reason };
}

function auditRecord(id, command, identity, input, operator, reason, result) {
  const payload = input.payload && typeof input.payload === 'object' ? input.payload : {};
  const job = result && result.job || {};
  const request = result && result.request || {};
  const task = result && result.task || {};
  const vm = result && result.vm || {};
  const vms = Array.isArray(result && result.vms) ? result.vms : [];
  const terminal = result && result.terminal || {};
  return {
    commandId: id,
    command,
    operator,
    reason,
    requestId: cleanText(input.requestId || payload.requestId || request.id || job.invoiceRequestId || task.invoiceRequestId, 120),
    requestIds: Array.isArray(input.requestIds) ? input.requestIds : payload.requestIds,
    jobId: cleanText(input.jobId || payload.jobId || job.id, 120),
    exceptionTaskId: cleanText(input.exceptionTaskId || payload.exceptionTaskId || payload.taskId || task.id, 120),
    vmId: cleanText(input.vmId || payload.vmId || vm.id || vm.name, 120),
    vmIds: vms.map((item) => cleanText(item.id || item.name || item.agentId, 120)).filter(Boolean),
    terminalId: cleanText(input.terminalId || payload.terminalId || terminal.id || job.terminalId, 120),
    accountId: identity.accountId || '',
    tenantId: identity.tenantId || request.tenantId || job.tenantId || task.tenantId || vm.tenantId || terminal.tenantId || '',
    result: request.status || job.status || task.status || vm.status || terminal.status || 'ok',
    createdAt: new Date().toISOString()
  };
}

function appendAudit(list, record, limit = 100) {
  list.push({ ...record });
  return list.slice(-limit);
}

async function recordCommandAudit(identity, record) {
  await updateBusinessState((store) => {
    const requestIds = new Set((Array.isArray(record.requestIds) ? record.requestIds : []).filter(Boolean));
    const job = record.jobId && (store.automationJobs || []).find((item) => item.id === record.jobId);
    const issueJob = record.jobId && (store.invoiceJobs || []).find((item) => item.id === record.jobId);
    const exceptionTask = record.exceptionTaskId && (store.exceptionTasks || []).find((item) => item.id === record.exceptionTaskId);
    if (job && (!identity.allTenants && job.tenantId !== identity.tenantId)) return record;
    if (issueJob && (!identity.allTenants && issueJob.tenantId !== identity.tenantId)) return record;
    if (exceptionTask && (!identity.allTenants && exceptionTask.tenantId !== identity.tenantId)) return record;
    if (job) requestIds.add(job.invoiceRequestId);
    if (issueJob) requestIds.add(issueJob.invoiceRequestId);
    if (exceptionTask && exceptionTask.invoiceRequestId) requestIds.add(exceptionTask.invoiceRequestId);
    const requestId = record.requestId || [...requestIds][0] || '';
    if (requestId) requestIds.add(requestId);

    requestIds.forEach((id) => {
      const request = (store.invoiceRequests || []).find((item) => item.id === id);
      if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) return;
      const requestRecord = { ...record, requestId: request.id, tenantId: request.tenantId };
      request.auditTrail = appendAudit(request.auditTrail || [], {
        ...requestRecord,
        action: 'control_center_command',
        detail: `${record.command}${record.reason ? `: ${record.reason}` : ''}`
      }, 200);
      store.invoiceRequestEvents = store.invoiceRequestEvents || [];
      store.invoiceRequestEvents.unshift({
        id: `${record.commandId}:${request.id}`,
        tenantId: request.tenantId,
        invoiceRequestId: request.id,
        eventType: 'control_center_command',
        operator: record.operator,
        detail: `${record.command}${record.reason ? `: ${record.reason}` : ''}`,
        commandId: record.commandId,
        command: record.command,
        jobId: record.jobId,
        vmId: record.vmId,
        reason: record.reason,
        createdAt: record.createdAt
      });
      store.invoiceRequestEvents = store.invoiceRequestEvents.slice(0, 10000);
    });

    if (job) {
      job.controlCommands = appendAudit(job.controlCommands || [], {
        ...record,
        action: 'control_center_command',
        message: record.reason || record.command
      }, 100);
    }
    if (issueJob) {
      issueJob.controlCommands = appendAudit(issueJob.controlCommands || [], {
        ...record,
        action: 'control_center_command',
        message: record.reason || record.command
      }, 100);
    }
    if (exceptionTask) {
      exceptionTask.controlCommands = appendAudit(exceptionTask.controlCommands || [], {
        ...record,
        action: 'control_center_command',
        message: record.reason || record.command
      }, 100);
    }

    const vmIds = new Set([record.vmId, ...(record.vmIds || [])].filter(Boolean));
    vmIds.forEach((id) => {
      const vm = (store.vmPool || []).find((item) => item.id === id || item.name === id || item.agentId === id);
      const agent = (store.vmAgents || []).find((item) => item.id === id || item.vmId === id);
      const vmRecord = { ...record, vmId: id };
      if (vm && (identity.allTenants || Boolean(vm.tenantId && vm.tenantId === identity.tenantId))) {
        vm.controlCommands = appendAudit(vm.controlCommands || [], {
          ...vmRecord,
          action: 'control_center_command',
          message: record.reason || record.command
        }, 100);
      }
      if (agent && (identity.allTenants || Boolean(agent.tenantId && agent.tenantId === identity.tenantId))) {
        agent.controlCommands = appendAudit(agent.controlCommands || [], {
          ...vmRecord,
          action: 'control_center_command',
          message: record.reason || record.command
        }, 100);
      }
    });

    if (record.terminalId) {
      const terminal = (store.taxTerminals || []).find((item) => item.id === record.terminalId);
      if (terminal && (identity.allTenants || terminal.tenantId === identity.tenantId)) {
        terminal.controlCommands = appendAudit(terminal.controlCommands || [], {
          ...record,
          action: 'control_center_command',
          message: record.reason || record.command
        }, 100);
      }
    }
    return record;
  }, {
    directScope: {
      tenantId: record.tenantId || identity.tenantId,
      readCollections: [
        'invoiceRequests', 'automationJobs', 'invoiceJobs', 'exceptionTasks',
        'vmPool', 'vmAgents', 'taxTerminals'
      ],
      writeCollections: [
        'invoiceRequests', 'automationJobs', 'invoiceJobs', 'exceptionTasks',
        'vmPool', 'vmAgents', 'taxTerminals',
        'invoiceRequestEvents', 'auditEvents'
      ]
    }
  });
}

function normalizeAuditItem(item) {
  return {
    commandId: item.commandId || item.id || '',
    command: item.command || '',
    operator: item.operator || '',
    reason: item.reason || item.message || item.detail || '',
    requestId: item.requestId || item.invoiceRequestId || '',
    jobId: item.jobId || '',
    exceptionTaskId: item.exceptionTaskId || item.taskId || '',
    vmId: item.vmId || '',
    terminalId: item.terminalId || '',
    createdAt: item.createdAt || '',
    result: item.result || ''
  };
}

async function listControlCenterCommandAudit(identity, filter = {}) {
  const store = await readBusinessState();
  const items = [];
  const requestId = cleanText(filter.requestId, 120);
  const jobId = cleanText(filter.jobId, 120);
  const exceptionTaskId = cleanText(filter.exceptionTaskId || filter.taskId, 120);
  const vmId = cleanText(filter.vmId, 120);
  const terminalId = cleanText(filter.terminalId, 120);
  const limit = Math.max(1, Math.min(Number(filter.limit) || 50, 200));

  (store.invoiceRequests || []).forEach((request) => {
    if (!identity.allTenants && request.tenantId !== identity.tenantId) return;
    if (requestId && request.id !== requestId) return;
    (request.auditTrail || []).filter((entry) => entry.commandId).forEach((entry) => items.push(normalizeAuditItem(entry)));
  });
  (store.automationJobs || []).forEach((job) => {
    if (!identity.allTenants && job.tenantId !== identity.tenantId) return;
    if (requestId && job.invoiceRequestId !== requestId) return;
    if (jobId && job.id !== jobId) return;
    (job.controlCommands || []).filter((entry) => entry.commandId).forEach((entry) => items.push(normalizeAuditItem(entry)));
  });
  (store.invoiceJobs || []).forEach((job) => {
    if (!identity.allTenants && job.tenantId !== identity.tenantId) return;
    if (requestId && job.invoiceRequestId !== requestId) return;
    if (jobId && job.id !== jobId) return;
    (job.controlCommands || []).filter((entry) => entry.commandId).forEach((entry) => items.push(normalizeAuditItem(entry)));
  });
  (store.exceptionTasks || []).forEach((task) => {
    if (!identity.allTenants && task.tenantId !== identity.tenantId) return;
    if (requestId && task.invoiceRequestId !== requestId) return;
    if (exceptionTaskId && task.id !== exceptionTaskId) return;
    (task.controlCommands || []).filter((entry) => entry.commandId).forEach((entry) => items.push(normalizeAuditItem(entry)));
  });
  [...(store.vmPool || []), ...(store.vmAgents || [])].forEach((vm) => {
    if (!identity.allTenants && (!vm.tenantId || vm.tenantId !== identity.tenantId)) return;
    if (vmId && ![vm.id, vm.name, vm.agentId, vm.vmId].includes(vmId)) return;
    (vm.controlCommands || []).filter((entry) => entry.commandId).forEach((entry) => items.push(normalizeAuditItem(entry)));
  });
  (store.taxTerminals || []).forEach((terminal) => {
    if (!identity.allTenants && terminal.tenantId !== identity.tenantId) return;
    if (terminalId && terminal.id !== terminalId) return;
    (terminal.controlCommands || []).filter((entry) => entry.commandId).forEach((entry) => items.push(normalizeAuditItem(entry)));
  });

  const seen = new Set();
  return {
    items: items
      .filter((item) => !jobId || item.jobId === jobId)
      .filter((item) => !exceptionTaskId || item.exceptionTaskId === exceptionTaskId)
      .filter((item) => !vmId || item.vmId === vmId)
      .filter((item) => !terminalId || item.terminalId === terminalId)
      .filter((item) => {
        const key = `${item.commandId}:${item.requestId}:${item.jobId}:${item.exceptionTaskId}:${item.vmId}:${item.terminalId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
      .slice(0, limit)
  };
}

async function executeControlCenterCommand(identity, input = {}) {
  const command = cleanText(input.command, 80);
  const id = commandId();
  const { payload, operator, reason } = inputFor(identity, input);
  if (!command) throw Object.assign(new Error('command is required'), { statusCode: 400, code: 'CONTROL_COMMAND_REQUIRED' });
  if (isSampleOnly() && (
    !SAMPLE_ONLY_COMMANDS.has(command)
    || (command === 'request_status_transition' && !['rejected', 'cancelled'].includes(cleanText(payload.status || input.status, 40)))
  )) assertRealIssuanceAllowed();
  if (REASON_REQUIRED.has(command) && !reason) {
    throw Object.assign(new Error('reason is required'), { statusCode: 400, code: 'MANUAL_REASON_REQUIRED' });
  }

  const requestId = cleanText(input.requestId || payload.requestId, 120);
  const requestIds = Array.isArray(input.requestIds) ? input.requestIds : payload.requestIds;
  const jobId = cleanText(input.jobId || payload.jobId, 120);
  const exceptionTaskId = cleanText(input.exceptionTaskId || payload.exceptionTaskId || payload.taskId, 120);
  const sellerProfileChangeRequestId = cleanText(input.sellerProfileChangeRequestId || payload.sellerProfileChangeRequestId || payload.changeRequestId, 120);
  const vmId = cleanText(input.vmId || payload.vmId, 120);
  const terminalId = cleanText(input.terminalId || payload.terminalId, 120);
  let result;

  if (command === 'claim') result = await claimControlCenterTask(identity, requestId, { operator });
  else if (command === 'release') result = await releaseControlCenterTask(identity, requestId, { operator });
  else if (command === 'assign') result = await assignControlCenterTask(identity, requestId, {
    operator,
    assignedOperator: payload.assignedOperator || input.assignedOperator
  });
  else if (command === 'set_priority') result = await updateControlCenterTaskPriority(identity, requestId, {
    operator,
    priority: payload.priority ?? input.priority
  });
  else if (command === 'bulk_claim') result = await bulkUpdateControlCenterTasks(identity, { operator, action: 'claim', ids: requestIds });
  else if (command === 'bulk_release') result = await bulkUpdateControlCenterTasks(identity, { operator, action: 'release', ids: requestIds });
  else if (command === 'bulk_set_priority') result = await bulkUpdateControlCenterTasks(identity, {
    operator,
    action: 'priority',
    ids: requestIds,
    priority: payload.priority ?? input.priority
  });
  else if (command === 'bulk_manual_required') result = await bulkUpdateControlCenterTasks(identity, {
    operator,
    action: 'manual_required',
    ids: requestIds,
    reason
  });
  else if (command === 'retry_job') result = await retryAutomationJob(identity, jobId, {
    operator,
    message: reason || payload.message,
    instruction: payload.instruction
  });
  else if (command === 'interrupt_job') result = await controlAutomationJob(identity, jobId, {
    operator,
    action: 'interrupt',
    message: reason,
    code: payload.code
  });
  else if (command === 'update_instruction') result = await controlAutomationJob(identity, jobId, {
    operator,
    action: 'instruction',
    message: cleanText(payload.instruction || payload.message || reason, 1000)
  });
  else if (command === 'classify_error') result = await classifyAutomationJobError(identity, jobId, {
    operator,
    errorType: payload.errorType || input.errorType,
    reason
  });
  else if (command === 'switch_vm') result = await switchAutomationJobVm(identity, jobId, {
    operator,
    agentId: payload.agentId || input.agentId
  });
  else if (command === 'assign_vm') result = await assignAutomationJobVm(identity, jobId, {
    operator,
    agentId: payload.agentId || input.agentId
  });
  else if (command === 'confirm_submit') result = await confirmAutomationSubmit(identity, jobId, { operator });
  else if (command === 'pause_job') result = await pauseAutomationJob(identity, jobId, { operator, message: reason });
  else if (command === 'resume_job') result = await resumeAutomationJob(identity, jobId, { operator });
  else if (command === 'move_job') result = await moveAutomationQueueJob(identity, jobId, {
    operator,
    direction: payload.direction || input.direction
  });
  else if (command === 'pause_vm') result = await pauseAutomationVm(identity, vmId, { operator, reason });
  else if (command === 'resume_vm') result = await resumeAutomationVm(identity, vmId, { operator });
  else if (command === 'pause_terminal') result = await pauseTaxTerminal(identity, terminalId, { operator, reason });
  else if (command === 'resume_terminal') result = await resumeTaxTerminal(identity, terminalId, { operator });
  else if (command === 'clear_terminal_lock') result = await clearTaxTerminalLock(identity, terminalId, { operator, reason });
  else if (command === 'manual_required') result = await markAutomationManualRequired(identity, jobId, {
    operator,
    message: reason || payload.message,
    code: payload.code
  });
  else if (command === 'resolve_unknown_result') result = await resolveUnknownAutomationResult(identity, jobId, {
    operator,
    reason,
    outcome: payload.outcome || input.outcome,
    evidenceReference: payload.evidenceReference || input.evidenceReference,
    formalInvoiceNumber: payload.formalInvoiceNumber || input.formalInvoiceNumber,
    formalInvoiceFileId: payload.formalInvoiceFileId || input.formalInvoiceFileId,
    formalInvoiceUrl: payload.formalInvoiceUrl || input.formalInvoiceUrl
  });
  else if (command === 'manual_complete_issue_job') result = await manualCompleteIssueJob(identity, jobId, {
    operator,
    reason,
    ...payload
  });
  else if (command === 'resolve_exception_task') result = await resolveExceptionTask(identity, exceptionTaskId, {
    operator,
    reason,
    resolution: payload.resolution || reason
  });
  else if (command === 'request_status_transition') {
    const status = cleanText(payload.status || input.status, 40);
    if (!REQUEST_STATUS_COMMANDS.has(status)) {
      throw Object.assign(new Error('Unsupported request status command'), { statusCode: 400, code: 'REQUEST_STATUS_COMMAND_INVALID' });
    }
    result = { request: await updateIssuerRequest(requestId, {
      ...payload,
      operator,
      status,
      action: payload.action || status,
      detail: reason,
      reason
    }, identity) };
  }
  else if (command === 'seller_profile_change_approve') {
    result = await approveSellerProfileChangeRequest(identity, sellerProfileChangeRequestId, { operator, reason });
  }
  else if (command === 'seller_profile_change_reject') {
    result = await rejectSellerProfileChangeRequest(identity, sellerProfileChangeRequestId, { operator, reason });
  }
  else if (command === 'start_automation_job') result = await createAutomationJob(identity, requestId, { operator, ...payload });
  else if (command === 'provision_vm_pool') result = await provisionVmPool(identity, { operator, ...payload });
  else if (command === 'start_vm') result = await startVm(identity, vmId);
  else if (command === 'reset_vm') result = await resetVm(identity, vmId);
  else throw Object.assign(new Error('Unsupported control center command'), { statusCode: 400, code: 'CONTROL_COMMAND_INVALID' });

  const record = auditRecord(id, command, identity, input, operator, reason, result);
  await recordCommandAudit(identity, record);

  return {
    commandId: id,
    command,
    ...result
  };
}

module.exports = {
  executeControlCenterCommand,
  listControlCenterCommandAudit
};
