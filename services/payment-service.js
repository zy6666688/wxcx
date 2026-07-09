const request = require('./request');

function getPlans() {
  return request({ path: '/v1/plans', method: 'GET' });
}

function getSubscription() {
  return request({ path: '/v1/subscription', method: 'GET' });
}

function createSubscriptionOrder(planId, billingPeriod = '') {
  return request({
    path: '/v1/payments/orders',
    method: 'POST',
    data: { type: 'subscription', planId, ...(billingPeriod ? { billingPeriod } : {}) }
  });
}

function simulatePayment(orderId) {
  return request({
    path: `/v1/payments/orders/${orderId}/demo-pay`,
    method: 'POST',
    data: {}
  });
}

function getOrder(orderId) {
  return request({
    path: `/v1/payments/orders/${orderId}`,
    method: 'GET'
  });
}

function requestWechatPayment(paymentParams) {
  return new Promise((resolve, reject) => {
    wx.requestPayment({
      ...paymentParams,
      success: resolve,
      fail(error) {
        if (error.errMsg && error.errMsg.includes('cancel')) {
          reject(Object.assign(new Error('你已取消支付'), { cancelled: true }));
          return;
        }
        reject(new Error(error.errMsg || '微信支付失败'));
      }
    });
  });
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitUntilPaid(orderId) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const result = await getOrder(orderId);
    if (result.order.status === 'PAID') return result.order;
    await delay(500);
  }
  throw new Error('支付结果确认中，请稍后重新打开批次');
}

module.exports = {
  createSubscriptionOrder,
  getPlans,
  getSubscription,
  requestWechatPayment,
  simulatePayment,
  waitUntilPaid
};
