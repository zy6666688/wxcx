const { readStore, updateStore } = require('./store');
const { assertRealIssuanceAllowed, isSampleOnly } = require('./product-mode');

const MESSAGE_TYPES = ['info', 'status', 'action_required', 'rejected', 'issued'];
const MAX_MESSAGES = 10000;

function isSampleRequest(request) {
  return isSampleOnly()
    || request?.productMode === 'sample_only'
    || request?.sampleSnapshot?.productMode === 'sample_only';
}

function isHiddenFormalMessage(store, message) {
  if (message?.type !== 'issued') return false;
  const request = (store.invoiceRequests || []).find((item) => item.id === message.requestId);
  return isSampleRequest(request);
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function cleanText(value, maxLength) {
  return String(value || '').trim().slice(0, maxLength);
}

function createMessageInStore(store, request, input = {}) {
  const title = cleanText(input.title, 60);
  const content = cleanText(input.content, 500);
  if (!title) {
    throw Object.assign(new Error('消息标题不能为空'), { statusCode: 400 });
  }
  if (!content) {
    throw Object.assign(new Error('消息内容不能为空'), { statusCode: 400 });
  }
  const type = MESSAGE_TYPES.includes(input.type) ? input.type : 'info';
  if (type === 'issued' && isSampleRequest(request)) assertRealIssuanceAllowed(request);
  const now = new Date().toISOString();
  const message = {
    id: createId('message'),
    tenantId: request.tenantId,
    accountId: request.accountId,
    requestId: request.id,
    requestNo: request.requestNo,
    type,
    title,
    content,
    actionRequired: Boolean(input.actionRequired || type === 'action_required' || type === 'rejected'),
    sender: cleanText(input.sender || '开票接收端', 40),
    readAt: '',
    createdAt: now
  };
  store.clientMessages.unshift(message);
  store.clientMessages = store.clientMessages.slice(0, MAX_MESSAGES);
  store.notificationLogs.unshift({
    id: createId('notify'),
    tenantId: request.tenantId,
    accountId: request.accountId,
    requestId: request.id,
    requestNo: request.requestNo,
    messageId: message.id,
    channel: 'in_app',
    status: 'created',
    note: '已生成小程序内消息；微信订阅消息需在正式小程序授权后发送',
    createdAt: now
  });
  store.notificationLogs = store.notificationLogs.slice(0, MAX_MESSAGES);
  return message;
}

function buildStatusMessage(request, previousStatus, operator) {
  if (previousStatus === request.status) return null;
  const common = { sender: operator || '开票接收端', type: 'status' };
  switch (request.status) {
    case 'claimed':
      return {
        ...common,
        title: '开票申请已接收',
        content: `${request.requestNo} 已由 ${request.claimedBy || operator} 接收处理。`
      };
    case 'reviewing':
      return {
        ...common,
        title: '开票资料正在审核',
        content: `${request.requestNo} 已进入资料审核，请留意后续通知。`
      };
    case 'ready_to_issue':
      return {
        ...common,
        title: '开票资料审核通过',
        content: `${request.requestNo} 已审核通过，正在等待开具发票。`
      };
    case 'issue_failed':
      return {
        ...common,
        type: 'action_required',
        title: '开票暂未成功',
        content: `${request.requestNo} 暂未完成开票：${request.issueFailureReason}`
      };
    case 'rejected':
      return {
        ...common,
        type: 'rejected',
        title: '开票申请需要修改',
        content: `${request.requestNo} 已退回：${request.rejectionReason}`
      };
    case 'issued':
      return {
        ...common,
        type: 'issued',
        title: '发票已开具',
        content: `${request.requestNo} 已完成开票，正式发票号码：${request.formalInvoiceNumber}。`
      };
    default:
      return null;
  }
}

async function createIssuerMessage(identity, requestId, input) {
  return updateStore((store) => {
    const request = store.invoiceRequests.find((item) => item.id === requestId);
    if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    }
    return createMessageInStore(store, request, {
      ...input,
      sender: input.operator || input.sender
    });
  });
}

async function listClientMessages(identity, options = {}) {
  const store = await readStore();
  const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 100);
  const visibleMessages = store.clientMessages
    .filter((item) => item.tenantId === identity.tenantId && !isHiddenFormalMessage(store, item));
  const messages = visibleMessages
    .slice(0, limit);
  const unreadCount = visibleMessages.filter((item) => !item.readAt).length;
  return { messages, unreadCount };
}

async function markClientMessageRead(identity, messageId) {
  return updateStore((store) => {
    const message = store.clientMessages.find(
      (item) => item.id === messageId
        && item.tenantId === identity.tenantId
        && !isHiddenFormalMessage(store, item)
    );
    if (!message) {
      throw Object.assign(new Error('消息不存在'), { statusCode: 404 });
    }
    message.readAt = message.readAt || new Date().toISOString();
    return message;
  });
}

async function markAllClientMessagesRead(identity) {
  return updateStore((store) => {
    const now = new Date().toISOString();
    let updatedCount = 0;
    store.clientMessages.forEach((message) => {
      if (message.tenantId === identity.tenantId
        && !message.readAt
        && !isHiddenFormalMessage(store, message)) {
        message.readAt = now;
        updatedCount += 1;
      }
    });
    return { updatedCount };
  });
}

async function listRequestMessages(requestId) {
  const store = await readStore();
  return store.clientMessages.filter((item) => (
    item.requestId === requestId && !isHiddenFormalMessage(store, item)
  ));
}

module.exports = {
  buildStatusMessage,
  createIssuerMessage,
  createMessageInStore,
  listClientMessages,
  listRequestMessages,
  markAllClientMessagesRead,
  markClientMessageRead
};
