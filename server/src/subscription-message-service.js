const { readStore, updateStore } = require('./store');

const SUPPORTED_SCENES = [
  'request_submitted',
  'status_changed',
  'action_required',
  'invoice_issued'
];

const MAX_INTENTS = 10000;

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function cleanText(value, maxLength) {
  return String(value || '').trim().slice(0, maxLength);
}

async function recordSubscriptionIntent(identity, input = {}) {
  const scene = SUPPORTED_SCENES.includes(input.scene) ? input.scene : 'status_changed';
  const templateId = cleanText(input.templateId, 120);
  const accepted = input.accepted === true;
  const intent = await updateStore((store) => {
    const created = {
      id: createId('sub'),
      tenantId: identity.tenantId,
      accountId: identity.accountId,
      scene,
      templateId,
      accepted,
      status: accepted ? 'accepted' : 'rejected',
      note: accepted
        ? '客户已在小程序侧确认订阅意向，正式环境可调用微信订阅消息发送'
        : '客户未授权订阅消息，仅保留小程序内消息',
      createdAt: new Date().toISOString()
    };
    store.subscriptionIntents.unshift(created);
    store.subscriptionIntents = store.subscriptionIntents.slice(0, MAX_INTENTS);
    return created;
  });
  return { intent };
}

async function listNotificationState(identity) {
  const store = await readStore();
  const intents = store.subscriptionIntents
    .filter((item) => item.tenantId === identity.tenantId)
    .slice(0, 30);
  const logs = store.notificationLogs
    .filter((item) => item.tenantId === identity.tenantId)
    .slice(0, 50);
  return { intents, logs };
}

module.exports = {
  listNotificationState,
  recordSubscriptionIntent
};
