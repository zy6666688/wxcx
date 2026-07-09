'use strict';

const { updateBusinessState } = require('./repositories/business-repository');
const {
  transitionInvoiceRequestInStore
} = require('./invoice-request-transition-service');
const {
  latestJobForRequest,
  publicTask
} = require('./control-center-service');

function cleanText(value, maxLength = 200) {
  return String(value || '').trim().slice(0, maxLength);
}

function nowIso() {
  return new Date().toISOString();
}

function requireControlRequest(store, identity, requestId) {
  const request = (store.invoiceRequests || []).find((item) => item.id === requestId);
  if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('Invoice request not found'), { statusCode: 404 });
  }
  return request;
}

function updateAssignment(store, request, operator, identity = {}) {
  request.controlCenterAssignedOperator = operator;
  request.claimedBy = operator;
  request.claimedAt = request.claimedAt || nowIso();
  if (request.status === 'pending') {
    transitionInvoiceRequestInStore(store, {
      tenantId: request.tenantId,
      requestId: request.id,
      toStatus: 'claimed',
      actor: { ...identity, displayName: operator },
      reason: '中控台认领任务',
      action: 'claim'
    });
  }
  request.updatedAt = nowIso();
  const job = latestJobForRequest(store.automationJobs || [], request.id);
  if (job) {
    job.assignedOperator = operator;
    job.claimedBy = operator;
    job.claimedAt = job.claimedAt || nowIso();
    job.updatedAt = nowIso();
  }
  return job;
}

function releaseAssignment(store, request, operator) {
  request.controlCenterAssignedOperator = '';
  request.claimedBy = '';
  request.controlCenterReleasedAt = nowIso();
  request.controlCenterReleasedBy = operator;
  request.updatedAt = nowIso();
  const job = latestJobForRequest(store.automationJobs || [], request.id);
  if (job) {
    job.assignedOperator = '';
    job.claimedBy = '';
    job.releasedAt = nowIso();
    job.releasedBy = operator;
    job.updatedAt = nowIso();
  }
  return job;
}

async function assignControlCenterTask(identity, requestId, input = {}) {
  const assignedOperator = cleanText(input.assignedOperator || input.operator || identity.displayName || identity.accountId, 120);
  const updated = await updateBusinessState((store) => {
    const request = requireControlRequest(store, identity, requestId);
    request.controlCenterAssignedOperator = assignedOperator;
    request.updatedAt = nowIso();
    const job = latestJobForRequest(store.automationJobs || [], request.id);
    if (job) {
      job.assignedOperator = assignedOperator;
      job.updatedAt = nowIso();
    }
    return { request, job };
  });
  return { task: publicTask(updated.request, updated.job) };
}

async function claimControlCenterTask(identity, requestId, input = {}) {
  const operator = cleanText(input.operator || identity.displayName || identity.accountId, 120);
  if (!operator) throw Object.assign(new Error('operator is required'), { statusCode: 400, code: 'OPERATOR_REQUIRED' });
  const updated = await updateBusinessState((store) => {
    const request = requireControlRequest(store, identity, requestId);
    return { request, job: updateAssignment(store, request, operator, identity) };
  });
  return { task: publicTask(updated.request, updated.job) };
}

async function releaseControlCenterTask(identity, requestId, input = {}) {
  const operator = cleanText(input.operator || identity.displayName || identity.accountId, 120);
  if (!operator) throw Object.assign(new Error('operator is required'), { statusCode: 400, code: 'OPERATOR_REQUIRED' });
  const updated = await updateBusinessState((store) => {
    const request = requireControlRequest(store, identity, requestId);
    return { request, job: releaseAssignment(store, request, operator) };
  });
  return { task: publicTask(updated.request, updated.job) };
}

async function updateControlCenterTaskPriority(identity, requestId, input = {}) {
  const priority = Math.max(0, Math.min(Number(input.priority || 0), 999));
  const updated = await updateBusinessState((store) => {
    const request = requireControlRequest(store, identity, requestId);
    request.controlCenterPriority = priority;
    request.updatedAt = nowIso();
    const job = latestJobForRequest(store.automationJobs || [], request.id);
    if (job) {
      job.priority = priority;
      job.updatedAt = nowIso();
    }
    return { request, job };
  });
  return { task: publicTask(updated.request, updated.job) };
}

async function bulkUpdateControlCenterTasks(identity, input = {}) {
  const ids = Array.isArray(input.ids) ? input.ids.map((id) => cleanText(id, 120)).filter(Boolean).slice(0, 200) : [];
  const action = cleanText(input.action, 40);
  const operator = cleanText(input.operator || identity.displayName || identity.accountId, 120);
  if (!ids.length) throw Object.assign(new Error('ids are required'), { statusCode: 400, code: 'CONTROL_TASK_IDS_REQUIRED' });
  if (!operator) throw Object.assign(new Error('operator is required'), { statusCode: 400, code: 'OPERATOR_REQUIRED' });
  if (action === 'manual_required' && !cleanText(input.reason || input.message, 500)) {
    throw Object.assign(new Error('reason is required'), { statusCode: 400, code: 'MANUAL_REASON_REQUIRED' });
  }
  const bulkActionId = `bulk_${Date.now().toString(36)}`;
  const updated = await updateBusinessState((store) => {
    const tasks = [];
    ids.forEach((id) => {
      const request = requireControlRequest(store, identity, id);
      let job = latestJobForRequest(store.automationJobs || [], request.id);
      if (action === 'claim') job = updateAssignment(store, request, operator, identity);
      else if (action === 'release') job = releaseAssignment(store, request, operator);
      else if (action === 'priority') {
        request.controlCenterPriority = Math.max(0, Math.min(Number(input.priority || 0), 999));
        request.updatedAt = nowIso();
        if (job) {
          job.priority = request.controlCenterPriority;
          job.updatedAt = nowIso();
        }
      } else if (['pause', 'resume', 'manual_required'].includes(action) && job) {
        if (action === 'pause') job.queuePaused = true;
        if (action === 'resume') job.queuePaused = false;
        if (action === 'manual_required') {
          job.status = 'manual_required';
          job.lastErrorCode = cleanText(input.code || 'MANUAL_BULK_REQUIRED', 120);
          job.lastErrorMessage = cleanText(input.reason || input.message || 'Bulk manual intervention', 500);
        }
        job.updatedAt = nowIso();
      } else {
        throw Object.assign(new Error('Unsupported bulk action'), { statusCode: 400, code: 'CONTROL_BULK_ACTION_INVALID' });
      }
      request.controlCenterBulkActionId = bulkActionId;
      if (job) job.bulkActionId = bulkActionId;
      tasks.push(publicTask(request, job));
    });
    return tasks;
  });
  return { bulkActionId, updatedCount: updated.length, tasks: updated };
}

module.exports = {
  assignControlCenterTask,
  bulkUpdateControlCenterTasks,
  claimControlCenterTask,
  releaseControlCenterTask,
  updateControlCenterTaskPriority
};
