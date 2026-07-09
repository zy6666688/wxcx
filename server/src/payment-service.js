const crypto = require('node:crypto');
const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { createJsapiOrder, decryptResource, verifyNotification } = require('./wechat-pay-provider');
const { TAX_NUMBER_PATTERN } = require('../../utils/invoice-quality');
const { profileReadiness } = require('./seller-profile-service');
const {
  activateSubscriptionInStore,
  getSubscriptionPlans,
  requireSubscriptionPlan,
  validateBillingPeriod
} = require('./subscription-billing-service');
const { assertRealIssuanceAllowed } = require('./product-mode');
const {
  directModeEnabled,
  findPaymentOrderReference
} = require('./repositories/postgres-hot-repository');

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
}

function findBatch(store, identity, batchId) {
  return store.batches.find((batch) =>
    batch.id === batchId
      && (batch.tenantId === identity.tenantId
        || (!batch.tenantId && batch.accountId === identity.accountId))
  );
}

function publicOrder(order) {
  return {
    id: order.id,
    type: order.type || 'batch',
    batchId: order.batchId || null,
    outTradeNo: order.outTradeNo,
    mode: order.mode,
    status: order.status,
    amountFen: order.amountFen,
    amount: (order.amountFen / 100).toFixed(2),
    createdAt: order.createdAt,
    paidAt: order.paidAt || null,
    planId: order.planId || null,
    planName: order.planName || null,
    planVersion: order.planVersion || null,
    billingPeriod: order.billingPeriod || null,
    invoiceQuota: Number.isSafeInteger(order.invoiceQuota) ? order.invoiceQuota : null,
    entitlementActivatedAt: order.entitlementActivatedAt || null,
    approvalDocumentSha256: order.approvalDocumentSha256 || null,
    refundMode: order.refundMode || null
  };
}

async function paymentParamsFor(identity, order) {
  if (order.mode !== 'wechat' || order.status !== 'CREATED') return null;
  const store = await readBusinessState();
  const user = store.users[identity.accountId];
  const openid = user && user.provider === 'wechat'
    ? user.providerKey.slice('wechat:'.length)
    : '';
  return createJsapiOrder(order, openid);
}

async function createSubscriptionPaymentOrder(identity, input = {}) {
  assertRealIssuanceAllowed();
  if (!identity || !identity.accountId || !identity.tenantId) {
    const error = new Error('创建订阅支付订单需要有效账号和租户');
    error.statusCode = 401;
    error.code = 'PAYMENT_IDENTITY_REQUIRED';
    throw error;
  }
  const { table, plan } = requireSubscriptionPlan(input.planId);
  const billingPeriod = validateBillingPeriod(input.billingPeriod);
  const initial = await updateBusinessState((store) => {
    const periodOrders = (store.paymentOrders || []).filter((order) =>
      order.type === 'subscription'
        && order.tenantId === identity.tenantId
        && order.billingPeriod === billingPeriod
        && ['CREATED', 'PAID'].includes(order.status)
    );
    const reusable = periodOrders.find((order) =>
      order.planId === plan.id && order.planVersion === table.version
    );
    if (reusable) return { order: reusable };
    if (periodOrders.length > 0) {
      const error = new Error('该账期已有其他套餐订单，首版不支持账期内换档');
      error.statusCode = 409;
      error.code = 'SUBSCRIPTION_PERIOD_ORDER_EXISTS';
      throw error;
    }
    const active = store.billingAccounts
      && store.billingAccounts[identity.tenantId]
      && store.billingAccounts[identity.tenantId].periods
      && store.billingAccounts[identity.tenantId].periods[billingPeriod];
    if (active) {
      const order = (store.paymentOrders || []).find((item) => item.id === active.paymentOrderId);
      if (order) return { order };
      const error = new Error('该账期已有生效套餐');
      error.statusCode = 409;
      error.code = 'SUBSCRIPTION_ALREADY_ACTIVE';
      throw error;
    }
    const now = new Date().toISOString();
    const order = {
      id: createId('pay'),
      type: 'subscription',
      outTradeNo: createId('SUB').replace(/_/g, '').slice(0, 32),
      accountId: identity.accountId,
      tenantId: identity.tenantId,
      batchId: null,
      mode: config.paymentMode,
      status: 'CREATED',
      amountFen: plan.monthlyPriceFen,
      currency: table.currency,
      description: `开票SaaS-${plan.name}-${billingPeriod}`.slice(0, 127),
      planId: plan.id,
      planName: plan.name,
      planVersion: table.version,
      approvalReference: table.approvalReference,
      approvalDocumentSha256: table.approvalDocumentSha256,
      billingPeriod,
      invoiceQuota: plan.invoiceQuota,
      billingCycle: table.billingCycle,
      autoRenew: false,
      carryOver: false,
      postpaid: false,
      refundMode: 'manual',
      createdAt: now,
      updatedAt: now
    };
    store.paymentOrders = Array.isArray(store.paymentOrders) ? store.paymentOrders : [];
    store.paymentOrders.unshift(order);
    store.paymentOrders = store.paymentOrders.slice(0, 2000);
    return { order };
  });
  return {
    order: publicOrder(initial.order),
    paymentParams: await paymentParamsFor(identity, initial.order)
  };
}

async function createPaymentOrder(identity, batchId, riskAccepted = false) {
  assertRealIssuanceAllowed();
  const initial = await updateBusinessState((store) => {
    const batch = findBatch(store, identity, batchId);
    if (!batch) {
      const error = new Error('批次不存在');
      error.statusCode = 404;
      throw error;
    }
    if (batch.invalidCount > 0) {
      const error = new Error('批次仍有错误，不能创建支付订单');
      error.statusCode = 409;
      throw error;
    }
    if (batch.status === 'submitted') {
      const error = new Error('批次已经提交');
      error.statusCode = 409;
      throw error;
    }
    const sellerProfile = store.sellerProfiles[identity.tenantId];
    const readiness = profileReadiness(sellerProfile || {});
    if (!readiness.sellerProfileReady
      || !TAX_NUMBER_PATTERN.test(String(sellerProfile && sellerProfile.taxNumber || ''))) {
      const error = new Error(`企业开票身份证不完整或统一社会信用代码格式不正确：${readiness.blockingFields.map((item) => item.label).join('、')}`);
      error.statusCode = 409;
      error.code = 'SELLER_PROFILE_INCOMPLETE';
      error.blockingFields = readiness.blockingFields;
      throw error;
    }
    const sameTaxNumberTask = batch.tasks.find(
      (task) => String(task.buyerTaxNumber || '').toUpperCase()
        === String(sellerProfile.taxNumber).toUpperCase()
    );
    if (sameTaxNumberTask) {
      const error = new Error(`第 ${sameTaxNumberTask.sequence} 张购买方与销售方税号相同`);
      error.statusCode = 409;
      error.code = 'BUYER_SELLER_CONFLICT';
      throw error;
    }
    if (batch.warningCount > 0 && !riskAccepted) {
      const error = new Error('批次存在风险提示，请逐项核对并确认后再支付');
      error.statusCode = 409;
      error.code = 'RISK_ACKNOWLEDGEMENT_REQUIRED';
      throw error;
    }
    const amountFen = Math.round(Number(batch.quote.totalFee) * 100);
    const reusable = store.paymentOrders.find((order) =>
      order.tenantId === identity.tenantId
        && order.batchId === batchId
        && order.amountFen === amountFen
        && (order.status === 'CREATED' || order.status === 'PAID')
    );
    if (reusable) return { order: reusable };

    const order = {
      id: createId('pay'),
      outTradeNo: createId('INV').replace(/_/g, '').slice(0, 32),
      accountId: identity.accountId,
      tenantId: identity.tenantId,
      batchId,
      mode: config.paymentMode,
      status: 'CREATED',
      amountFen,
      currency: 'CNY',
      description: `批量开票服务费-${batch.taskCount}张`,
      riskAccepted: Boolean(riskAccepted),
      warningCount: batch.warningCount,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    store.paymentOrders.unshift(order);
    store.paymentOrders = store.paymentOrders.slice(0, 2000);
    return { order };
  });

  return {
    order: publicOrder(initial.order),
    paymentParams: await paymentParamsFor(identity, initial.order)
  };
}

async function simulatePayment(identity, orderId) {
  assertRealIssuanceAllowed();
  if (config.paymentMode !== 'demo') {
    const error = new Error('真实支付模式不允许模拟支付');
    error.statusCode = 403;
    throw error;
  }
  return updateBusinessState((store) => {
    const order = store.paymentOrders.find(
      (item) => item.id === orderId && item.tenantId === identity.tenantId
    );
    if (!order) {
      const error = new Error('支付订单不存在');
      error.statusCode = 404;
      throw error;
    }
    if (order.status === 'PAID') {
      if (order.type === 'subscription') activateSubscriptionInStore(store, order);
      return publicOrder(order);
    }
    if (order.status !== 'CREATED') {
      const error = new Error('当前支付订单状态不能支付');
      error.statusCode = 409;
      throw error;
    }
    order.status = 'PAID';
    order.paidAt = new Date().toISOString();
    order.updatedAt = order.paidAt;
    order.transactionId = `demo_${crypto.randomBytes(8).toString('hex')}`;
    if (order.type === 'subscription') activateSubscriptionInStore(store, order, order.paidAt);
    return publicOrder(order);
  });
}

async function getPaymentOrder(identity, orderId) {
  const store = await readBusinessState();
  const order = store.paymentOrders.find(
    (item) => item.id === orderId && item.tenantId === identity.tenantId
  );
  if (!order) {
    const error = new Error('支付订单不存在');
    error.statusCode = 404;
    throw error;
  }
  return publicOrder(order);
}

async function handleWechatNotification(headers, rawBody, repositoryOptions = {}) {
  assertRealIssuanceAllowed();
  if (config.paymentMode !== 'wechat' || !verifyNotification(headers, rawBody)) {
    const error = new Error('微信支付通知验签失败');
    error.statusCode = 401;
    throw error;
  }
  const notification = JSON.parse(rawBody);
  const resource = decryptResource(notification.resource);
  const reference = directModeEnabled()
    ? await findPaymentOrderReference(resource.out_trade_no, repositoryOptions.client)
    : null;
  if (directModeEnabled() && !reference) {
    const error = new Error('支付订单不存在');
    error.statusCode = 404;
    throw error;
  }
  return updateBusinessState((store) => {
    const order = store.paymentOrders.find(
      (item) => item.outTradeNo === resource.out_trade_no
    );
    if (!order) {
      const error = new Error('支付订单不存在');
      error.statusCode = 404;
      throw error;
    }
    if (resource.trade_state !== 'SUCCESS') return publicOrder(order);
    if (resource.amount.total !== order.amountFen || resource.amount.currency !== order.currency) {
      const error = new Error('微信支付通知金额不匹配');
      error.statusCode = 409;
      throw error;
    }
    if (order.status !== 'PAID') {
      order.status = 'PAID';
      order.paidAt = resource.success_time || new Date().toISOString();
      order.updatedAt = new Date().toISOString();
      order.transactionId = resource.transaction_id;
    }
    if (order.type === 'subscription') activateSubscriptionInStore(store, order, order.paidAt);
    return publicOrder(order);
  }, reference ? {
    directScope: {
      client: repositoryOptions.client,
      tenantId: reference.tenantId,
      readCollections: ['paymentOrders', 'billingAccounts'],
      writeCollections: ['paymentOrders', 'billingAccounts']
    }
  } : {});
}

module.exports = {
  createPaymentOrder,
  createSubscriptionPaymentOrder,
  getSubscriptionPlans,
  getPaymentOrder,
  handleWechatNotification,
  simulatePayment
};
