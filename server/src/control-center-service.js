'use strict';

const { readBusinessState } = require('./repositories/business-repository');

function cleanText(value, maxLength = 200) {
  return String(value || '').trim().slice(0, maxLength);
}

function latestJobForRequest(jobs, requestId) {
  return jobs
    .filter((job) => job.invoiceRequestId === requestId)
    .sort((left, right) => Date.parse(right.updatedAt || right.createdAt || '') - Date.parse(left.updatedAt || left.createdAt || ''))[0] || null;
}

function laneOf(request, job) {
  if (request.status === 'issued') return 'completed';
  if (job && job.status === 'auto_retry_waiting') return 'auto_retry_waiting';
  if (job && ['vm_assigned', 'waiting_tax_auth', 'filling', 'precheck_waiting_confirm', 'submitting'].includes(job.status)) return 'automation_running';
  if (job && ['manual_required', 'failed'].includes(job.status)) return 'manual_required';
  if (request.status === 'ready_to_issue') return 'ready_to_automation';
  if (['reviewing', 'claimed'].includes(request.status)) return 'reviewing';
  if (request.status === 'issue_failed') return 'manual_required';
  return 'new';
}

function publicTask(request, job) {
  const lane = laneOf(request, job);
  return {
    id: request.id,
    requestId: request.id,
    requestNo: request.requestNo,
    tenantId: request.tenantId,
    lane,
    status: request.status,
    buyerCompanyName: request.buyer && request.buyer.companyName || '',
    invoiceType: request.invoiceType || '',
    totalAmount: request.totalAmount || '',
    sourceChannel: request.sourceChannel || '',
    assignedOperator: request.controlCenterAssignedOperator || request.claimedBy || '',
    claimedBy: request.claimedBy || '',
    claimedAt: request.claimedAt || '',
    releasedAt: request.controlCenterReleasedAt || '',
    priority: Number(request.controlCenterPriority || 0),
    createdAt: request.createdAt || '',
    updatedAt: request.updatedAt || request.createdAt || '',
    nextAction: request.nextAction || '',
    automationJob: job ? {
      id: job.id,
      status: job.status,
      agentId: job.agentId || '',
      retryCount: Number(job.retryCount || 0),
      maxRetries: Number(job.maxRetries || 3),
      nextRetryAt: job.nextRetryAt || '',
      lastErrorCode: job.lastErrorCode || '',
      lastErrorMessage: job.lastErrorMessage || '',
      errorType: job.errorType || '',
      errorClassificationReason: job.errorClassificationReason || '',
      controlInstruction: job.controlInstruction || '',
      updatedAt: job.updatedAt || ''
    } : null
  };
}

function sortTasks(tasks, sort) {
  const key = cleanText(sort || 'created_desc', 40);
  const byDate = (field, direction) => (left, right) => direction * ((Date.parse(left[field] || '') || 0) - (Date.parse(right[field] || '') || 0));
  const byNumber = (field, direction) => (left, right) => direction * (Number(left[field] || 0) - Number(right[field] || 0));
  const comparators = {
    created_asc: byDate('createdAt', 1),
    created_desc: byDate('createdAt', -1),
    updated_desc: byDate('updatedAt', -1),
    amount_desc: byNumber('totalAmount', -1),
    priority_desc: byNumber('priority', -1),
    retry_desc: (left, right) => Number(right.automationJob?.retryCount || 0) - Number(left.automationJob?.retryCount || 0),
    customer_asc: (left, right) => String(left.buyerCompanyName).localeCompare(String(right.buyerCompanyName)),
    status_asc: (left, right) => String(left.status).localeCompare(String(right.status)),
    owner_asc: (left, right) => String(left.assignedOperator).localeCompare(String(right.assignedOperator))
  };
  return tasks.sort(comparators[key] || comparators.created_desc);
}

function filterTasks(tasks, filters = {}) {
  const keyword = cleanText(filters.keyword, 120).toLowerCase();
  if (filters.lane) tasks = tasks.filter((task) => task.lane === filters.lane);
  if (filters.status) tasks = tasks.filter((task) => task.status === filters.status);
  if (filters.sourceChannel) tasks = tasks.filter((task) => task.sourceChannel === filters.sourceChannel);
  if (filters.assignedOperator) tasks = tasks.filter((task) => task.assignedOperator === filters.assignedOperator);
  if (filters.errorType) tasks = tasks.filter((task) => task.automationJob && task.automationJob.errorType === filters.errorType);
  if (filters.vmId) tasks = tasks.filter((task) => task.automationJob && [task.automationJob.agentId, task.automationJob.vmId].includes(filters.vmId));
  if (filters.minAmount) tasks = tasks.filter((task) => Number(task.totalAmount || 0) >= Number(filters.minAmount));
  if (filters.maxAmount) tasks = tasks.filter((task) => Number(task.totalAmount || 0) <= Number(filters.maxAmount));
  if (keyword) {
    tasks = tasks.filter((task) => [
      task.requestNo,
      task.buyerCompanyName,
      task.invoiceType,
      task.assignedOperator,
      task.automationJob && task.automationJob.errorType
    ].join(' ').toLowerCase().includes(keyword));
  }
  return tasks;
}

function visibleTasks(store, identity) {
  const jobs = store.automationJobs || [];
  return (store.invoiceRequests || [])
    .filter((request) => identity.allTenants || request.tenantId === identity.tenantId)
    .map((request) => publicTask(request, latestJobForRequest(jobs, request.id)));
}

function summarize(tasks) {
  const today = new Date().toISOString().slice(0, 10);
  const lanes = tasks.reduce((acc, task) => {
    acc[task.lane] = (acc[task.lane] || 0) + 1;
    return acc;
  }, {});
  const errorTypes = tasks.reduce((acc, task) => {
    const type = task.automationJob && task.automationJob.errorType;
    if (type) acc[type] = (acc[type] || 0) + 1;
    return acc;
  }, {});
  return {
    total: tasks.length,
    lanes,
    automationRunning: tasks.filter((task) => task.lane === 'automation_running').length,
    retryWaiting: tasks.filter((task) => task.lane === 'auto_retry_waiting').length,
    manualRequired: tasks.filter((task) => task.lane === 'manual_required').length,
    todayCompleted: tasks.filter((task) => task.lane === 'completed' && String(task.updatedAt || '').startsWith(today)).length,
    errorTypes
  };
}

async function listControlCenterTasks(identity, filters = {}) {
  const store = await readBusinessState();
  let tasks = filterTasks(visibleTasks(store, identity), filters);
  tasks = sortTasks(tasks, filters.sort);
  return {
    summary: summarize(tasks),
    tasks: tasks.slice(0, Math.min(Math.max(Number(filters.limit || 100), 1), 500))
  };
}

async function getControlCenterMetrics(identity, filters = {}) {
  const store = await readBusinessState();
  return { metrics: summarize(filterTasks(visibleTasks(store, identity), filters)) };
}

module.exports = {
  getControlCenterMetrics,
  latestJobForRequest,
  listControlCenterTasks,
  publicTask
};
