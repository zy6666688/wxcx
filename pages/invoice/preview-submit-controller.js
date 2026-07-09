const invoicePreviewService = require('../../services/invoice-preview-service');
const invoiceRequestService = require('../../services/invoice-request-service');
const apiConfig = require('../../config/api');
const { getSampleTemplate } = require('../../utils/invoice-sample-template-config');
const { createIdempotencyKey } = require('../../utils/idempotency-key');
const {
  buildBuyerMeta: buildBuyerMetaModel,
  buildMenuSelections: buildMenuSelectionsModel,
  buildPreSubmitState: buildPreSubmitStateModel,
  buildValidationState
} = require('./invoice-submit-helper');
const { buildSampleEditPatch } = require('./invoice-form-orchestrator');
const {
  buildTaxStandardInfo,
  getScenarioFieldsWithValues,
  patchTransportFromScenarioField
} = require('./invoice-page-model');

function withRemoteSampleImage(template = {}) {
  const imageUrl = String(template.imageUrl || '');
  return imageUrl.startsWith('/assets/')
    ? { ...template, imageUrl: apiConfig.buildUrl(imageUrl) }
    : template;
}

const previewSubmitMethods = {
  buildBuyerMeta() {
    return buildBuyerMetaModel(this.data);
  },

  buildMenuSelections() {
    return buildMenuSelectionsModel(this.data);
  },

  buildPreSubmitState(preview, quality) {
    return buildPreSubmitStateModel(this.data, preview, quality);
  },

  buildPreviewState() {
    const { preview, quality } = invoicePreviewService.buildPreviewData(
      this.data.form,
      this.data.items,
      this.data.sellerProfile,
      this.data.transport,
      this.data.form.priceMode || this.data.form.includeTax
    );
    const preSubmit = this.buildPreSubmitState(preview, quality);
    preSubmit.preview.entryToken = this.data.entryToken;
    preSubmit.preview.entryMode = this.data.entryMode;
    preSubmit.preview.sampleTemplate = withRemoteSampleImage(getSampleTemplate(preSubmit.preview));
    return { preview, quality, preSubmit };
  },

  refreshSamplePreview() {
    if (!this.data.previewVisible) return;
    const { quality, preSubmit } = this.buildPreviewState();
    this.setData({
      preview: preSubmit.preview,
      previewQuality: quality,
      preSubmitChecks: preSubmit.checks,
      preSubmitGroups: preSubmit.groups,
      responsibilitySummary: preSubmit.summary,
      preSubmitBlockingCount: preSubmit.summary.blockingCount,
      preSubmitWarningCount: preSubmit.summary.warningCount,
      preSubmitCustomerAckRequiredCount: preSubmit.summary.customerAckRequiredCount,
      preSubmitAllPassed: preSubmit.summary.allPassed,
      submissionId: createIdempotencyKey('invoice'),
      warningAcknowledged: false
    }, () => this.fitPreview());
  },

  toggleSampleEditing() {
    if (this.data.entrySellerLocked) return;
    this.setData({ sampleEditing: !this.data.sampleEditing });
  },

  handleSampleEdit(event) {
    if (this.data.entrySellerLocked) return;
    const { field, fieldPath, index, value } = event.detail || {};
    const { patch } = buildSampleEditPatch({
      data: this.data,
      field,
      fieldPath,
      index,
      value,
      getScenarioFieldsWithValues,
      buildTaxStandardInfo,
      patchTransportFromScenarioField
    });
    if (!patch) return;
    this.setData(patch, () => {
      this.calculateTotal();
      this.updateFieldStatus();
      this.refreshSamplePreview();
    });
  },

  async submitInvoice() {
    const { validation } = buildValidationState(this.data);

    if (validation.blocking.length > 0) {
      this.setData({
        ocrMissingModalVisible: true,
        missingFields: validation
      });
      wx.showModal({
        title: '信息不完整',
        content: `以下必填项缺失：\n${validation.blocking.join('\n')}\n\n请补充后再生成样票。`,
        showCancel: false,
        success: () => this.goToFillMissing()
      });
      return;
    }

    if (this.data.discountAdjustment.enabled) {
      const adjustment = await this.requestDiscountPreview();
      if (!adjustment || !adjustment.canApply) {
        wx.showModal({
          title: '折扣信息未通过',
          content: (adjustment && adjustment.errors && adjustment.errors.join('\n'))
            || this.data.discountAdjustment.error
            || '请先按税务口径完成折扣预览。',
          showCancel: false
        });
        return;
      }
    }

    const { quality, preSubmit } = this.buildPreviewState();
    if (quality.errors && quality.errors.length > 0) {
      wx.showModal({
        title: '数据检查未通过',
        content: quality.errors.join('\n'),
        showCancel: false
      });
      return;
    }

    this.setData({
      preview: preSubmit.preview,
      previewQuality: quality,
      preSubmitChecks: preSubmit.checks,
      preSubmitGroups: preSubmit.groups,
      responsibilitySummary: preSubmit.summary,
      preSubmitBlockingCount: preSubmit.summary.blockingCount,
      preSubmitWarningCount: preSubmit.summary.warningCount,
      preSubmitCustomerAckRequiredCount: preSubmit.summary.customerAckRequiredCount,
      preSubmitAllPassed: preSubmit.summary.allPassed,
      warningAcknowledged: false,
      previewSurface: 'standard',
      sampleEditing: false,
      previewScale: 1,
      previewStageHeight: 0,
      submissionId: createIdempotencyKey('invoice'),
      previewVisible: true
    }, () => this.fitPreview());
  },

  closePreview() {
    this.setData({
      previewVisible: false,
      previewZoomVisible: false,
      previewZoomScrollLeft: 0,
      previewZoomScrollTop: 0,
      previewZoomScale: 1,
      previewZoomStageHeight: 0
    });
  },

  openPreviewZoom() {
    if (this.data.sampleEditing) return;
    if (!this.data.preview) return;
    this.setData({
      previewZoomVisible: true,
      previewZoomScrollLeft: 0,
      previewZoomScrollTop: 0,
      previewZoomScale: 1,
      previewZoomStageHeight: 0
    }, () => this.fitPreviewZoom());
  },

  openRequestSamplePreview() {
    const preview = this.data.requestDetail && this.data.requestDetail.samplePreview;
    if (!preview) return;
    this.setData({
      preview,
      previewSurface: 'standard',
      previewZoomVisible: true,
      previewZoomScrollLeft: 0,
      previewZoomScrollTop: 0,
      previewZoomScale: 1,
      previewZoomStageHeight: 0
    }, () => this.fitPreviewZoom());
  },

  fitPreviewZoom() {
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
  },

  fitPreview() {
    wx.nextTick(() => {
      const query = this.createSelectorQuery();
      query.select('.preview-scroll').boundingClientRect();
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

  toggleWarningAcknowledgement(event) {
    this.setData({ warningAcknowledged: event.detail.value.includes('acknowledged') });
  },

  confirmIssue() {
    const sampleOnly = require('../../services/product-mode-service').isSampleOnly();
    if (this.data.preSubmitBlockingCount > 0) {
      wx.showToast({ title: '请先处理红色阻断项', icon: 'none' });
      return;
    }
    if (this.data.preSubmitCustomerAckRequiredCount > 0 && !this.data.warningAcknowledged) {
      wx.showToast({ title: '请先确认经营事实', icon: 'none' });
      return;
    }
    wx.showModal({
      title: sampleOnly ? '确认保存样票' : '确认提交开票申请',
      content: sampleOnly
        ? '请确认购买方、商品服务和金额无误。本次只保存可继续编辑的样票，不会开具或回传正式发票。'
        : '请确认购买方、商品服务、金额和收票信息均无误。提交后进入待审核。',
      confirmText: sampleOnly ? '保存样票' : '二次确认',
      success: async ({ confirm }) => {
        if (!confirm) return;
        wx.showLoading({ title: '正在提交' });
        try {
          const attachmentIds = this.data.attachments.map((item) => item.id);
          const result = this.data.editingRequestId
            ? await invoiceRequestService.submitEditedInvoiceRequest(
              this.data.editingRequestId,
              this.data.preview,
              this.data.previewQuality.warnings,
              attachmentIds
            )
            : await invoiceRequestService.createInvoiceRequest(
              this.data.preview,
              this.data.previewQuality.warnings,
              attachmentIds,
              this.data.submissionId
            );
          const request = this.decorateClientRequest(result.request);
          const recentInvoiceRequests = [request].concat(
            (this.data.recentInvoiceRequests || []).filter((item) => item.id !== request.id)
          );
          this.setData({
            previewVisible: false,
            submissionId: '',
            editingRequestId: '',
            lastInvoiceRequest: request,
            recentInvoiceRequests
          }, () => {
            wx.showModal({
              title: sampleOnly ? '样票已保存' : '开票申请已提交',
              content: sampleOnly
                ? `样票编号：${request.requestNo}\n当前状态：${request.statusLabel}\n\n可立即回看和继续编辑；当前版本不会开具正式发票。`
                : `申请编号：${request.requestNo}\n当前状态：${request.statusLabel}`,
              cancelText: '稍后',
              confirmText: '查看样票',
              success: ({ confirm: viewSample }) => {
                if (!viewSample) return;
                this.openRequestDetail({
                  currentTarget: { dataset: { requestId: request.id } }
                });
              }
            });
          });
        } catch (error) {
          wx.showModal({
            title: '提交失败',
            content: error.message || '请检查后端服务后重试',
            showCancel: false
          });
        } finally {
          wx.hideLoading();
        }
      }
    });
  }
};

module.exports = {
  previewSubmitMethods,
  withRemoteSampleImage
};
