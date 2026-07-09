'use strict';

const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { invoiceLifecycleActionDefinitions } = require('../../utils/tax-standard-config');
const { assertRealIssuanceAllowed } = require('./product-mode');

const REASON_LABELS = {
  invoice_error: '开票有误',
  sales_return: '销货退回',
  service_stop: '服务中止',
  sales_allowance: '销售折让'
};

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function normalizeActionType(value) {
  const text = String(value || '').trim();
  if (['red_letter', 'red', '红冲', '红字'].includes(text)) return 'red_letter';
  if (['void', '作废'].includes(text)) return 'void';
  if (['reissue', '重开'].includes(text)) return 'reissue';
  return text;
}

function isVoidForbidden(invoiceType) {
  const pattern = invoiceLifecycleActionDefinitions.void.forbiddenInvoiceTypePattern;
  return new RegExp(pattern).test(String(invoiceType || ''));
}

function yes(value) {
  return value === true || ['true', 'yes', '1', '是', '已确认'].includes(String(value || '').trim());
}

function validateLifecycleAction(request = {}, input = {}) {
  const actionType = normalizeActionType(input.actionType || input.type);
  const definition = invoiceLifecycleActionDefinitions[actionType];
  const errors = [];
  const warnings = [];
  if (!definition) {
    return { actionType, valid: false, errors: ['不支持的票后处理动作'], warnings };
  }
  if (definition.requiresIssuedInvoice && request.status !== 'issued') {
    errors.push('只有已开具发票才能发起该票后处理');
  }
  const mode = String(input.mode || 'full').trim();
  if (!definition.modes.includes(mode)) {
    errors.push('处理方式不在当前动作支持范围内');
  }
  if (actionType === 'red_letter') {
    const reason = String(input.reason || '').trim();
    if (!definition.reasons.includes(reason)) errors.push('红冲原因不在税务标准范围内');
    if (mode === 'partial' && reason === 'invoice_error') {
      errors.push('开票有误必须全额红冲，不能部分红冲');
    }
    if (mode === 'partial' && !yes(input.buyerUsageConfirmed) && !yes(input.buyerBooked)) {
      errors.push('部分红冲需要购买方已用途确认或已入账确认');
    }
    if (yes(input.buyerUsageConfirmed) || yes(input.buyerBooked)) {
      warnings.push('受票方已用途确认或入账确认时，红字信息确认单通常需要受票方确认。');
    }
  }
  if (actionType === 'void' && isVoidForbidden(request.invoiceType)) {
    errors.push('电子发票、数电票、机动车发票和成品油专用发票不能作废，应走红字发票流程');
  }
  if (actionType === 'reissue' && !String(input.sourceActionId || '').trim()) {
    errors.push('重开必须关联原红冲或作废处理单');
  }
  return {
    actionType,
    valid: errors.length === 0,
    errors,
    warnings,
    definition
  };
}

function buildLifecycleAction(request, input, identity) {
  const validation = validateLifecycleAction(request, input);
  if (!validation.valid) {
    const error = new Error(validation.errors.join('；'));
    error.statusCode = 400;
    error.code = 'INVOICE_LIFECYCLE_INVALID';
    throw error;
  }
  const now = new Date().toISOString();
  const reason = String(input.reason || '').trim();
  const redConfirmationNo = String(input.redConfirmationNo || '').trim();
  const redInvoiceNumber = String(input.redInvoiceNumber || '').trim();
  const counterpartyConfirmationRequired = validation.actionType === 'red_letter'
    && (yes(input.buyerUsageConfirmed) || yes(input.buyerBooked));
  return {
    id: createId('lifecycle'),
    tenantId: request.tenantId,
    accountId: request.accountId,
    invoiceRequestId: request.id,
    requestNo: request.requestNo,
    actionType: validation.actionType,
    actionLabel: validation.definition.label,
    reason,
    reasonLabel: REASON_LABELS[reason] || '',
    mode: String(input.mode || 'full').trim(),
    sourceBlueInvoiceId: String(input.sourceBlueInvoiceId || request.sourceBlueInvoiceId || request.id || '').trim(),
    blueInvoiceNumber: String(input.blueInvoiceNumber || request.formalInvoiceNumber || '').trim(),
    redConfirmationNo,
    buyerUsageConfirmed: yes(input.buyerUsageConfirmed),
    buyerBooked: yes(input.buyerBooked),
    redInvoiceNumber,
    reissueRequestId: String(input.reissueRequestId || '').trim(),
    cancelConfirmationAllowed: Boolean(redConfirmationNo && !redInvoiceNumber),
    sourceActionId: String(input.sourceActionId || '').trim(),
    status: validation.actionType === 'red_letter'
      ? (counterpartyConfirmationRequired ? 'confirmation_required' : 'confirmed')
      : 'pending',
    confirmationStatus: validation.actionType === 'red_letter'
      ? (counterpartyConfirmationRequired ? 'required' : 'not_required')
      : '',
    requiresCounterpartyConfirmation: counterpartyConfirmationRequired,
    confirmationEvidenceReference: '',
    sourceIds: validation.definition.sourceIds,
    warnings: validation.warnings,
    note: String(input.note || '').trim().slice(0, 300),
    operator: String(identity.displayName || identity.accountId || input.operator || 'issuer'),
    createdAt: now,
    updatedAt: now
  };
}

async function createRedConfirmationSheet(identity, actionId, input = {}) {
  assertRealIssuanceAllowed();
  return updateBusinessState((store) => {
    const action = (store.invoiceLifecycleActions || []).find((item) => item.id === actionId
      && item.actionType === 'red_letter'
      && (identity.allTenants || item.tenantId === identity.tenantId));
    if (!action) throw Object.assign(new Error('红字处理单不存在'), { statusCode: 404 });
    const automation = (store.automationJobs || []).find((item) => item.invoiceRequestId === action.invoiceRequestId
      && ['waiting_owner_approval', 'approved', 'vm_assigned', 'waiting_tax_auth', 'creating_confirmation', 'waiting_counterparty', 'confirmed', 'filling', 'precheck_waiting_confirm', 'submitting'].includes(item.status));
    if (automation) throw Object.assign(new Error('该红字申请已进入 VM 自动化，确认单只能由税局页面证据推进'), { statusCode: 409, code: 'RED_CONFIRMATION_AGENT_REQUIRED' });
    if (action.status !== 'confirmation_required') {
      throw Object.assign(new Error('当前红字处理单不等待创建确认单'), { statusCode: 409, code: 'RED_CONFIRMATION_STATUS_INVALID' });
    }
    const evidenceReference = String(input.evidenceReference || '').trim();
    const redConfirmationNo = String(input.redConfirmationNo || '').trim();
    const reason = String(input.reason || '').trim();
    if (!evidenceReference || !redConfirmationNo || !reason) {
      throw Object.assign(new Error('创建确认单必须填写确认单编号、证据引用和原因'), { statusCode: 400, code: 'RED_CONFIRMATION_EVIDENCE_REQUIRED' });
    }
    action.redConfirmationNo = redConfirmationNo;
    action.confirmationStatus = 'waiting_counterparty';
    action.confirmationSheetEvidenceReference = evidenceReference;
    action.confirmationSheetReason = reason;
    action.confirmationSheetCreatedBy = String(identity.displayName || identity.accountId || '').trim();
    action.confirmationSheetCreatedAt = new Date().toISOString();
    action.status = 'waiting_counterparty';
    action.updatedAt = action.confirmationSheetCreatedAt;
    const request = (store.invoiceRequests || []).find((item) => item.id === action.invoiceRequestId);
    if (request) {
      request.redLetterStatus = action.status;
      request.updatedAt = action.updatedAt;
    }
    return action;
  });
}

async function confirmRedLetterAction(identity, actionId, input = {}) {
  assertRealIssuanceAllowed();
  return updateBusinessState((store) => {
    const action = (store.invoiceLifecycleActions || []).find((item) => item.id === actionId
      && item.actionType === 'red_letter'
      && (identity.allTenants || item.tenantId === identity.tenantId));
    if (!action) throw Object.assign(new Error('红字处理单不存在'), { statusCode: 404 });
    const automation = (store.automationJobs || []).find((item) => item.invoiceRequestId === action.invoiceRequestId
      && ['waiting_owner_approval', 'approved', 'vm_assigned', 'waiting_tax_auth', 'creating_confirmation', 'waiting_counterparty', 'confirmed', 'filling', 'precheck_waiting_confirm', 'submitting'].includes(item.status));
    if (automation) throw Object.assign(new Error('该红字申请已进入 VM 自动化，对方确认只能由税局页面证据推进'), { statusCode: 409, code: 'RED_CONFIRMATION_AGENT_REQUIRED' });
    if (action.status !== 'waiting_counterparty') {
      throw Object.assign(new Error('当前红字处理单不等待对方确认'), { statusCode: 409, code: 'RED_CONFIRMATION_STATUS_INVALID' });
    }
    const evidenceReference = String(input.counterpartyEvidenceReference || input.evidenceReference || '').trim();
    const reason = String(input.reason || '').trim();
    if (!evidenceReference || !reason || !action.redConfirmationNo) {
      throw Object.assign(new Error('对方确认必须填写证据引用和原因，且确认单编号必须已登记'), { statusCode: 400, code: 'RED_CONFIRMATION_EVIDENCE_REQUIRED' });
    }
    action.confirmationStatus = 'confirmed';
    action.confirmationEvidenceReference = evidenceReference;
    action.confirmedBy = String(identity.displayName || identity.accountId || '').trim();
    action.confirmedAt = new Date().toISOString();
    action.confirmationReason = reason;
    action.status = 'confirmed';
    action.updatedAt = action.confirmedAt;
    const request = (store.invoiceRequests || []).find((item) => item.id === action.invoiceRequestId);
    if (request) {
      request.redLetterStatus = action.status;
      request.updatedAt = action.updatedAt;
    }
    return action;
  });
}

async function listInvoiceLifecycleActions(identity, requestId) {
  const store = await readBusinessState();
  const request = (store.invoiceRequests || []).find((item) => item.id === requestId);
  if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  }
  return (store.invoiceLifecycleActions || [])
    .filter((item) => item.invoiceRequestId === requestId)
    .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
}

async function createInvoiceLifecycleAction(identity, requestId, input = {}) {
  assertRealIssuanceAllowed();
  return updateBusinessState((store) => {
    const request = (store.invoiceRequests || []).find((item) => item.id === requestId);
    if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    }
    store.invoiceLifecycleActions = Array.isArray(store.invoiceLifecycleActions)
      ? store.invoiceLifecycleActions
      : [];
    const action = buildLifecycleAction(request, input, identity);
    store.invoiceLifecycleActions.unshift(action);
    store.invoiceLifecycleActions = store.invoiceLifecycleActions.slice(0, 10000);
    return action;
  });
}

module.exports = {
  buildLifecycleAction,
  confirmRedLetterAction,
  createRedConfirmationSheet,
  createInvoiceLifecycleAction,
  listInvoiceLifecycleActions,
  validateLifecycleAction
};
