const invoicePreviewService = require('../../services/invoice-preview-service');

function buildTaskPreview(task, sellerProfile) {
  if (!task || !sellerProfile) return null;
  const form = {
    invoiceType: task.invoiceType,
    entryCode: task.entryCode || '',
    customerId: task.customerId || '',
    invoiceMedium: task.invoiceMedium || '',
    invoiceKind: task.invoiceKind || '',
    businessScenario: task.businessScenario || 'normal',
    scenarioFields: task.scenarioFields || {},
    sellerTaxpayerType: task.sellerTaxpayerType || sellerProfile.taxpayerType || 'general',
    taxMethod: task.taxMethod || sellerProfile.taxMethod || '',
    taxPolicyVersion: task.taxPolicyVersion || '',
    taxPolicySource: task.taxPolicySource || '',
    taxRateLocked: task.taxRateLocked === true,
    taxRateOverrideReason: task.taxRateOverrideReason || '',
    includeTax: task.includeTax !== false,
    priceMode: task.priceMode,
    businessTag: task.businessTag || '',
    headerType: task.headerType || 'company',
    companyName: task.buyerName,
    taxNumber: task.buyerTaxNumber,
    address: task.buyerAddress,
    phone: task.buyerPhone,
    bankName: task.buyerBankName,
    bankAccount: task.buyerBankAccount,
    remark: task.remark,
    special: task.special || {}
  };
  return invoicePreviewService.buildPreviewData(
    form,
    task.items || [],
    sellerProfile,
    task.transport || {},
    task.priceMode || task.includeTax
  ).preview;
}

const batchPreviewMethods = {
  openPreview(event) {
    const taskId = event.currentTarget.dataset.id;
    const index = this.data.batch.tasks.findIndex((task) => task.id === taskId);
    if (index < 0) return;
    this.setData({
      previewVisible: true,
      previewSurface: 'standard',
      previewIndex: index,
      previewTask: this.data.batch.tasks[index],
      previewDocument: buildTaskPreview(this.data.batch.tasks[index], this.data.sellerProfile),
      previewZoomVisible: false,
      previewZoomScrollLeft: 0,
      previewZoomScrollTop: 0,
      previewZoomScale: 1,
      previewZoomStageHeight: 0,
      previewScale: 1,
      previewStageHeight: 0
    }, () => this.fitPreview());
  },

  closePreview() {
    this.setData({
      previewVisible: false,
      previewZoomVisible: false,
      previewZoomScale: 1,
      previewZoomStageHeight: 0
    });
  },

  openPreviewZoom() {
    if (!this.data.previewDocument) return;
    this.setData({
      previewZoomVisible: true,
      previewZoomScrollLeft: 0,
      previewZoomScrollTop: 0,
      previewZoomScale: 1,
      previewZoomStageHeight: 0
    }, () => {
      wx.nextTick(() => {
        const query = this.createSelectorQuery();
        query.select('.preview-zoom-scroll').boundingClientRect();
        query.select('.preview-zoom-inner').boundingClientRect();
        query.exec(([scroll, inner]) => {
          if (!scroll || !inner || !inner.width || !inner.height) return;
          const widthScale = Math.max(scroll.width - 32, 1) / inner.width;
          const heightScale = Math.max(scroll.height - 32, 1) / inner.height;
          const scale = Math.min(widthScale, heightScale, 1);
          this.setData({
            previewZoomScale: Number(scale.toFixed(4)),
            previewZoomStageHeight: Math.ceil(scroll.height)
          });
        });
      });
    });
  },

  closePreviewZoom() {
    this.setData({
      previewZoomVisible: false,
      previewZoomScrollLeft: 0,
      previewZoomScrollTop: 0,
      previewZoomScale: 1,
      previewZoomStageHeight: 0
    });
  },

  fitPreview() {
    wx.nextTick(() => {
      const query = this.createSelectorQuery();
      query.select('.preview-body').boundingClientRect();
      query.select('.invoice-sample').boundingClientRect();
      query.exec((result) => {
        const body = result && result[0];
        const sample = result && result[1];
        if (!body || !sample || !sample.width) return;
        const scale = Math.min(body.width / sample.width, 1);
        this.setData({
          previewScale: Number(scale.toFixed(4)),
          previewStageHeight: Math.ceil(sample.height * scale)
        });
      });
    });
  },

  changePreview(event) {
    const offset = Number(event.currentTarget.dataset.offset);
    const index = Math.min(
      Math.max(this.data.previewIndex + offset, 0),
      this.data.batch.tasks.length - 1
    );
    this.setData({
      previewIndex: index,
      previewTask: this.data.batch.tasks[index],
      previewDocument: buildTaskPreview(this.data.batch.tasks[index], this.data.sellerProfile),
      previewZoomVisible: false,
      previewZoomScrollLeft: 0,
      previewZoomScrollTop: 0,
      previewZoomScale: 1,
      previewZoomStageHeight: 0,
      previewScale: 1,
      previewStageHeight: 0
    }, () => this.fitPreview());
  },

  changePreviewSurface(event) {
    this.setData({
      previewSurface: event.currentTarget.dataset.surface || 'standard',
      previewZoomVisible: false,
      previewZoomScrollLeft: 0,
      previewZoomScrollTop: 0,
      previewZoomScale: 1,
      previewZoomStageHeight: 0,
      previewScale: 1,
      previewStageHeight: 0
    }, () => this.fitPreview());
  }
};

module.exports = {
  batchPreviewMethods,
  buildTaskPreview
};
