'use strict';

const STATUS_LABELS = {
  draft: '草稿',
  submitted: '已提交',
  pending: '待审核',
  claimed: '已接收',
  needs_customer_info: '等待补充资料',
  reviewing: '审核中',
  cancelled: '已取消',
  rejected: '已退回'
};

const ALLOWED_STATUSES = Object.keys(STATUS_LABELS);

function clientNextAction(request = {}) {
  if (request.status === 'rejected' || request.status === 'needs_customer_info') {
    return {
      nextAction: 'supplement',
      nextActionLabel: '请补充样票资料',
      nextActionDetail: request.rejectionReason || '请按审核意见补充资料，保存后生成新的样票版本。'
    };
  }
  return {
    nextAction: 'view_sample',
    nextActionLabel: '查看样票',
    nextActionDetail: '当前仅生成样票，不会提交税局或生成可查验票据。'
  };
}

function decorateClientRequest(request = {}) {
  const { auditTrail, ...item } = request;
  const next = clientNextAction(item);
  return {
    ...item,
    ...next,
    canSupplement: next.nextAction === 'supplement',
    canClientWithdraw: item.status === 'pending',
    canClientEditSample: ['draft', 'rejected', 'needs_customer_info'].includes(item.status),
    canIssuerEditSample: !['cancelled'].includes(item.status)
  };
}

function findRequestCustomer(store, request) {
  const entryCode = String(request.entryCode || '').toUpperCase();
  return (store.tenantCustomers || []).find((customer) => (
    customer.tenantId === request.tenantId
    && ((request.customerId && customer.id === request.customerId)
      || (entryCode && String(customer.entryCode || '').toUpperCase() === entryCode))
  ));
}

function requestCustomerSnapshot(customer, request) {
  if (!customer) return { id: request.customerId || '', entryCode: request.entryCode || '' };
  return {
    id: customer.id,
    entryCode: customer.entryCode || '',
    companyName: customer.companyName || '',
    taxNumber: customer.taxNumber || '',
    address: customer.address || '',
    phone: customer.phone || '',
    bankName: customer.bankName || '',
    bankAccount: customer.bankAccount || '',
    defaultBusinessScenario: customer.defaultBusinessScenario || '',
    defaultInvoiceMedium: customer.defaultInvoiceMedium || '',
    defaultInvoiceKind: customer.defaultInvoiceKind || '',
    taxMethod: customer.taxMethod || '',
    tags: customer.tags || [],
    note: customer.note || ''
  };
}

module.exports = {
  ALLOWED_STATUSES,
  STATUS_LABELS,
  clientNextAction,
  decorateClientRequest,
  findRequestCustomer,
  requestCustomerSnapshot
};
