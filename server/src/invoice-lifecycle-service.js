'use strict';

const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { invoiceLifecycleActionDefinitions } = require('../../utils/tax-standard-config');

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
    status: 'pending',
    sourceIds: validation.definition.sourceIds,
    warnings: validation.warnings,
    note: String(input.note || '').trim().slice(0, 300),
    operator: String(identity.displayName || identity.accountId || input.operator || 'issuer'),
    createdAt: now,
    updatedAt: now
  };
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
  createInvoiceLifecycleAction,
  listInvoiceLifecycleActions,
  validateLifecycleAction
};
