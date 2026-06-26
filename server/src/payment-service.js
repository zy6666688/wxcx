const crypto = require('node:crypto');
const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { createJsapiOrder, decryptResource, verifyNotification } = require('./wechat-pay-provider');
const { TAX_NUMBER_PATTERN } = require('../../utils/invoice-quality');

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
    batchId: order.batchId,
    outTradeNo: order.outTradeNo,
    mode: order.mode,
    status: order.status,
    amountFen: order.amountFen,
    amount: (order.amountFen / 100).toFixed(2),
    createdAt: order.createdAt,
    paidAt: order.paidAt || null
  };
}

async function createPaymentOrder(identity, batchId, riskAccepted = false) {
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
    if (!sellerProfile
      || !sellerProfile.companyName
      || !TAX_NUMBER_PATTERN.test(String(sellerProfile.taxNumber || ''))) {
      const error = new Error('企业开票身份证不完整或统一社会信用代码格式不正确');
      error.statusCode = 409;
      error.code = 'SELLER_PROFILE_INVALID';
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

  let paymentParams = null;
  if (initial.order.mode === 'wechat' && initial.order.status === 'CREATED') {
    const store = await readBusinessState();
    const user = store.users[identity.accountId];
    const openid = user && user.provider === 'wechat'
      ? user.providerKey.slice('wechat:'.length)
      : '';
    paymentParams = await createJsapiOrder(initial.order, openid);
  }
  return { order: publicOrder(initial.order), paymentParams };
}

async function simulatePayment(identity, orderId) {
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
    if (order.status === 'PAID') return publicOrder(order);
    if (order.status !== 'CREATED') {
      const error = new Error('当前支付订单状态不能支付');
      error.statusCode = 409;
      throw error;
    }
    order.status = 'PAID';
    order.paidAt = new Date().toISOString();
    order.updatedAt = order.paidAt;
    order.transactionId = `demo_${crypto.randomBytes(8).toString('hex')}`;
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

async function handleWechatNotification(headers, rawBody) {
  if (config.paymentMode !== 'wechat' || !verifyNotification(headers, rawBody)) {
    const error = new Error('微信支付通知验签失败');
    error.statusCode = 401;
    throw error;
  }
  const notification = JSON.parse(rawBody);
  const resource = decryptResource(notification.resource);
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
    return publicOrder(order);
  });
}

module.exports = {
  createPaymentOrder,
  getPaymentOrder,
  handleWechatNotification,
  simulatePayment
};
