const { readStore, updateStore } = require('./store');

const EXCEPTION_TYPES = {
  USER_INPUT_ERROR: {
    userMessage: '资料填写不完整或格式不正确，请按提示补充后再提交。',
    operatorSuggestion: '核对客户提交的购买方、销售方、项目明细和票种必填项。',
    retryable: false,
    needCustomerAction: true,
    needManualAction: false
  },
  POLICY_BLOCKED: {
    userMessage: '开票规则检查未通过，请先修正阻断项。',
    operatorSuggestion: '查看钩稽检查结果，确认是否需要退回客户补资料。',
    retryable: false,
    needCustomerAction: true,
    needManualAction: true
  },
  DUPLICATE_RISK: {
    userMessage: '系统发现疑似重复开票，请等待财务人员确认。',
    operatorSuggestion: '核对买卖方、金额、项目明细和历史申请，确认是否重复。',
    retryable: false,
    needCustomerAction: false,
    needManualAction: true
  },
  PROVIDER_TIMEOUT: {
    userMessage: '开票服务暂时无响应，系统会稍后自动重试或由开票员处理。',
    operatorSuggestion: '等待自动重试；如多次失败，联系服务商并主动同步状态。',
    retryable: true,
    needCustomerAction: false,
    needManualAction: false
  },
  PROVIDER_REJECTED: {
    userMessage: '开票服务商拒绝开票，请等待财务人员核对原因。',
    operatorSuggestion: '根据服务商拒绝原因修正资料，必要时退回客户补资料。',
    retryable: false,
    needCustomerAction: false,
    needManualAction: true
  },
  CALLBACK_INVALID: {
    userMessage: '服务商回调校验失败，系统已保护开票状态不被更新。',
    operatorSuggestion: '检查回调来源、令牌和签名配置，不要手工改为成功。',
    retryable: false,
    needCustomerAction: false,
    needManualAction: true
  },
  PAYMENT_MISMATCH: {
    userMessage: '支付金额或订单状态不一致，请等待工作人员核对。',
    operatorSuggestion: '核对微信支付通知、订单金额和本地支付记录。',
    retryable: false,
    needCustomerAction: false,
    needManualAction: true
  },
  FILE_UPLOAD_FAILED: {
    userMessage: '资料上传失败，请重新上传清晰文件。',
    operatorSuggestion: '确认对象存储、文件大小和文件类型配置。',
    retryable: true,
    needCustomerAction: true,
    needManualAction: false
  },
  SYSTEM_ERROR: {
    userMessage: '系统暂时异常，已进入后台处理队列。',
    operatorSuggestion: '查看服务日志和异常上下文，修复后重试。',
    retryable: true,
    needCustomerAction: false,
    needManualAction: true
  }
};

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxLength = 500) {
  return String(value || '').trim().slice(0, maxLength);
}

function classifyError(error = {}) {
  if (error.code === 'ISSUER_PROVIDER_TIMEOUT') return 'PROVIDER_TIMEOUT';
  if (error.code === 'ISSUER_CALLBACK_UNAUTHORIZED') return 'CALLBACK_INVALID';
  if (error.code === 'INVOICE_DUPLICATE_RISK') return 'DUPLICATE_RISK';
  if (error.code === 'SUBMISSION_BLOCKED') return 'POLICY_BLOCKED';
  if (String(error.code || '').startsWith('ISSUER_PROVIDER')) return 'PROVIDER_REJECTED';
  if (error.statusCode >= 400 && error.statusCode < 500) return 'USER_INPUT_ERROR';
  return 'SYSTEM_ERROR';
}

function createExceptionTaskInStore(store, input = {}) {
  store.exceptionTasks = store.exceptionTasks || [];
  const type = input.type || classifyError(input.error);
  const meta = EXCEPTION_TYPES[type] || EXCEPTION_TYPES.SYSTEM_ERROR;
  const task = {
    id: createId('exception'),
    tenantId: cleanText(input.tenantId, 80),
    invoiceRequestId: cleanText(input.invoiceRequestId, 80),
    invoiceJobId: cleanText(input.invoiceJobId, 80),
    type,
    code: cleanText(input.code || input.error?.code || type, 80),
    message: cleanText(input.message || input.error?.message || meta.userMessage, 800),
    userMessage: cleanText(input.userMessage || meta.userMessage, 800),
    operatorSuggestion: cleanText(input.operatorSuggestion || meta.operatorSuggestion, 800),
    retryable: Boolean(input.retryable ?? meta.retryable),
    needCustomerAction: Boolean(input.needCustomerAction ?? meta.needCustomerAction),
    needManualAction: Boolean(input.needManualAction ?? meta.needManualAction),
    status: 'open',
    resolvedBy: '',
    resolvedAt: '',
    resolution: '',
    createdAt: nowIso(),
    updatedAt: nowIso()
  };
  store.exceptionTasks.unshift(task);
  store.exceptionTasks = store.exceptionTasks.slice(0, 5000);
  return task;
}

async function listExceptionTasks(identity, filters = {}) {
  const store = await readStore();
  const tasks = (store.exceptionTasks || []).filter((task) => {
    if (!identity.allTenants && task.tenantId !== identity.tenantId) return false;
    if (filters.status && task.status !== filters.status) return false;
    if (filters.type && task.type !== filters.type) return false;
    return true;
  });
  return { tasks };
}

async function resolveExceptionTask(identity, taskId, input = {}) {
  const task = await updateStore((store) => {
    const item = (store.exceptionTasks || []).find((entry) => entry.id === taskId);
    if (!item || (!identity.allTenants && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('异常任务不存在'), { statusCode: 404 });
    }
    item.status = 'resolved';
    item.resolvedBy = cleanText(input.operator || identity.displayName || identity.accountId, 120);
    item.resolvedAt = nowIso();
    item.resolution = cleanText(input.resolution || '已处理', 800);
    item.updatedAt = nowIso();
    return item;
  });
  return { task };
}

module.exports = {
  EXCEPTION_TYPES,
  classifyError,
  createExceptionTaskInStore,
  listExceptionTasks,
  resolveExceptionTask
};
