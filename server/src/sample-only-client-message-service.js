'use strict';

const { readStore, updateStore } = require('./store');

const TYPES = new Set(['info', 'status', 'action_required', 'rejected']);
const MAX_MESSAGES = 10000;

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function clean(value, maxLength) {
  return String(value || '').trim().slice(0, maxLength);
}

function createMessageInStore(store, request, input = {}) {
  const title = clean(input.title, 60);
  const content = clean(input.content, 500);
  if (!title || !content) {
    throw Object.assign(new Error('消息标题和内容不能为空'), { statusCode: 400, code: 'MESSAGE_INVALID' });
  }
  const type = TYPES.has(input.type) ? input.type : 'info';
  const message = {
    id: createId('message'),
    tenantId: request.tenantId,
    accountId: request.accountId,
    requestId: request.id,
    requestNo: request.requestNo,
    type,
    title,
    content,
    actionRequired: Boolean(input.actionRequired || ['action_required', 'rejected'].includes(type)),
    sender: clean(input.sender || '样票管理端', 40),
    readAt: '',
    createdAt: new Date().toISOString()
  };
  store.clientMessages = Array.isArray(store.clientMessages) ? store.clientMessages : [];
  store.clientMessages.unshift(message);
  store.clientMessages = store.clientMessages.slice(0, MAX_MESSAGES);
  return message;
}

function buildStatusMessage(request, previousStatus, operator) {
  if (previousStatus === request.status || request.status !== 'rejected') return null;
  return {
    sender: operator || '样票管理端',
    type: 'rejected',
    title: '样票资料需要修改',
    content: `${request.requestNo} 已退回：${request.rejectionReason || '请补充样票资料'}`
  };
}

async function listClientMessages(identity, options = {}) {
  const store = await readStore();
  const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 100);
  const visible = (store.clientMessages || []).filter((item) => item.tenantId === identity.tenantId);
  return {
    messages: visible.slice(0, limit),
    unreadCount: visible.filter((item) => !item.readAt).length
  };
}

async function markClientMessageRead(identity, messageId) {
  return updateStore((store) => {
    const message = (store.clientMessages || []).find(
      (item) => item.id === messageId && item.tenantId === identity.tenantId
    );
    if (!message) throw Object.assign(new Error('消息不存在'), { statusCode: 404, code: 'MESSAGE_NOT_FOUND' });
    message.readAt = message.readAt || new Date().toISOString();
    return message;
  });
}

async function markAllClientMessagesRead(identity) {
  return updateStore((store) => {
    const now = new Date().toISOString();
    let updatedCount = 0;
    (store.clientMessages || []).forEach((message) => {
      if (message.tenantId === identity.tenantId && !message.readAt) {
        message.readAt = now;
        updatedCount += 1;
      }
    });
    return { updatedCount };
  });
}

async function listRequestMessages(requestId) {
  const store = await readStore();
  return (store.clientMessages || []).filter((item) => item.requestId === requestId);
}

module.exports = {
  buildStatusMessage,
  createMessageInStore,
  listClientMessages,
  listRequestMessages,
  markAllClientMessagesRead,
  markClientMessageRead
};
