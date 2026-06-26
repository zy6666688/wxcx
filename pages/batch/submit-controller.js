const batchService = require('../../services/batch-service');
const paymentService = require('../../services/payment-service');

const batchSubmitMethods = {
  confirmBatch() {
    if (!this.data.sellerProfile) {
      wx.showToast({ title: '请后台维护企业开票身份证', icon: 'none' });
      return;
    }
    if (this.data.batch.invalidCount) {
      wx.showToast({ title: '请先修正错误发票', icon: 'none' });
      return;
    }
    if (this.data.batch.warningCount && !this.data.batchWarningsAcknowledged) {
      wx.showToast({ title: '请先核对风险提示', icon: 'none' });
      return;
    }
    const quote = this.data.batch.quote;
    wx.showModal({
      title: '确认支付并提交',
      content: `共 ${quote.invoiceCount} 张，服务费 ¥${quote.totalFee}。支付成功后才会提交开票申请。`,
      confirmText: '去支付',
      success: ({ confirm }) => {
        if (confirm) this.submitBatch();
      }
    });
  },

  async submitBatch() {
    if (this.data.submitting) return;
    this.setData({ submitting: true });
    wx.showLoading({ title: '创建支付订单' });
    try {
      const paymentResult = await paymentService.createOrder(
        this.data.batch.id,
        this.data.batchWarningsAcknowledged
      );
      const order = paymentResult.order;
      if (order.status !== 'PAID') {
        wx.hideLoading();
        if (order.mode === 'demo') {
          const confirmed = await new Promise((resolve) => {
            wx.showModal({
              title: '模拟支付',
              content: `模拟支付 ¥${order.amount}，不会调用微信支付，也不会产生真实扣款。`,
              confirmText: '模拟支付',
              success: ({ confirm }) => resolve(confirm)
            });
          });
          if (!confirmed) return;
          wx.showLoading({ title: '模拟支付中' });
          await paymentService.simulatePayment(order.id);
        } else {
          await paymentService.requestWechatPayment(paymentResult.paymentParams);
          wx.showLoading({ title: '确认支付结果' });
          await paymentService.waitUntilPaid(order.id);
        }
      }
      wx.showLoading({ title: '提交开票申请' });
      const result = await batchService.confirmBatch(this.data.batch.id, order.id);
      this.setBatch(result.batch);
      wx.showModal({
        title: '批次提交完成',
        content: result.charged
          ? `服务费 ¥${result.payment.amount} 已支付，${(result.invoiceRequests || []).length} 张开票任务已送达接收工作台。`
          : result.message,
        showCancel: false
      });
      this.loadBatches();
    } catch (error) {
      wx.showModal({ title: '提交失败', content: error.message, showCancel: false });
    } finally {
      this.setData({ submitting: false });
      wx.hideLoading();
    }
  }
};

module.exports = {
  batchSubmitMethods
};
