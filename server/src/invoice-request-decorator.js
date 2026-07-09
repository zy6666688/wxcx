const STATUS_LABELS = {
  draft: '草稿',
  submitted: '客户已提交',
  pending: '待接收',
  claimed: '已认领',
  needs_customer_info: '等待客户补资料',
  reviewing: '审核中',
  ready_to_issue: '待开票',
  issuing: '开票中',
  issue_failed: '开票失败待处理',
  cancelled: '已作废',
  rejected: '已退回',
  issued: '已开票'
};

const ALLOWED_STATUSES = Object.keys(STATUS_LABELS);

function hasFormalInvoiceFile(request) {
  return Boolean(
    request.formalInvoiceUrl
    || (Array.isArray(request.formalInvoiceFileIds) && request.formalInvoiceFileIds.length)
  );
}

function clientNextAction(request) {
  const status = request.status;
  const hasFile = hasFormalInvoiceFile(request);
  if (status === 'rejected' || status === 'needs_customer_info') {
    return {
      nextAction: 'supplement',
      nextActionLabel: '请补充资料',
      nextActionDetail: request.rejectionReason || request.manualActionRequired || '请按会计说明补充资料，上传后会重新进入审核。'
    };
  }
  if (status === 'issue_failed') {
    return {
      nextAction: 'supplement',
      nextActionLabel: '请按提示补资料',
      nextActionDetail: request.manualActionRequired || '开票暂未成功，会计正在处理；如需资料会在这里提示。'
    };
  }
  if (status === 'ready_to_issue' || status === 'issuing') {
    return {
      nextAction: 'issue',
      nextActionLabel: '等待开票',
      nextActionDetail: '资料已通过，会计正在税务系统开票。'
    };
  }
  if (status === 'issued') {
    return {
      nextAction: hasFile ? 'completed' : 'upload_file',
      nextActionLabel: hasFile ? '正式发票可下载' : '已开票，等待文件回传',
      nextActionDetail: hasFile ? '正式发票文件已回传，可在申请详情下载。' : '会计已完成开票，正在补充正式发票文件。'
    };
  }
  return {
    nextAction: 'review',
    nextActionLabel: '等待会计审核',
    nextActionDetail: '会计将核对购买方、项目、税率、科目和附件。'
  };
}

function decorateClientRequest(request) {
  const { auditTrail, ...item } = request;
  const next = clientNextAction(item);
  const postIssueActionRequired = item.status === 'issued'
    ? '已开正式发票，票面错误或业务变化请走作废、红冲或重开流程。'
    : '';
  return {
    ...item,
    ...next,
    canSupplement: next.nextAction === 'supplement',
    canDownloadInvoice: item.status === 'issued' && hasFormalInvoiceFile(item),
    canClientWithdraw: item.status === 'pending',
    canClientEditSample: item.status === 'draft' || ['rejected', 'needs_customer_info', 'issue_failed'].includes(item.status),
    canIssuerEditSample: !['issued', 'cancelled'].includes(item.status),
    canRollback: ['ready_to_issue', 'issuing', 'issue_failed', 'reviewing', 'claimed'].includes(item.status),
    postIssueActionRequired
  };
}

function findRequestCustomer(store, request) {
  const entryCode = String(request.entryCode || '').toUpperCase();
  return (store.tenantCustomers || []).find((customer) => (
    customer.tenantId === request.tenantId
    && (
      (request.customerId && customer.id === request.customerId)
      || (entryCode && String(customer.entryCode || '').toUpperCase() === entryCode)
    )
  ));
}

function requestCustomerSnapshot(customer, request) {
  if (!customer) {
    return {
      id: request.customerId || '',
      entryCode: request.entryCode || ''
    };
  }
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
  hasFormalInvoiceFile,
  requestCustomerSnapshot
};
