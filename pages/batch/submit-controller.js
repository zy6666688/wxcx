const batchService = require('../../services/batch-service');

const batchSubmitMethods = {
  buildFinalReviewText() {
    const review = this.data.batch.finalReview || {};
    return [
      `总张数：${review.taskCount || 0}`,
      `可提交：${review.readyCount || 0}`,
      `错误：${review.invalidCount || 0}`,
      `风险提醒：${review.warningCount || 0}`,
      `客户数：${review.customerCount || 0}`,
      `政策锁税率：${review.lockedTaxRateCount || 0}`,
      `疑似重复：${review.duplicateCount || 0}`,
      `未知列：${review.unknownColumnCount || 0}`,
      `价税合计：¥${review.totalAmount || '0.00'}`
    ].join('\n');
  },

  confirmBatch() {
    if (!this.data.sellerProfile) {
      wx.showToast({ title: '请后台维护销方资料', icon: 'none' });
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
    wx.showModal({
      title: '确认提交批量样票',
      content: `${this.buildFinalReviewText()}\n\n提交后会生成开票申请，进入中控台受理。`,
      confirmText: '提交申请',
      success: ({ confirm }) => {
        if (confirm) this.submitBatch();
      }
    });
  },

  async submitBatch() {
    if (this.data.submitting) return;
    this.setData({ submitting: true });
    wx.showLoading({ title: '提交开票申请' });
    try {
      const result = await batchService.confirmBatch(this.data.batch.id);
      this.setBatch(result.batch);
      wx.showModal({
        title: '批次提交完成',
        content: result.submitted
          ? `${(result.invoiceRequests || []).length} 张开票申请已送达中控台。`
          : result.message,
        showCancel: false
      });
      this.loadBatches();
    } catch (error) {
      wx.showModal({
        title: '提交失败',
        content: error.message,
        showCancel: false
      });
    } finally {
      this.setData({ submitting: false });
      wx.hideLoading();
    }
  }
};

module.exports = {
  batchSubmitMethods
};
