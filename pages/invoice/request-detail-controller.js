const invoicePreviewService = require('../../services/invoice-preview-service');
const invoiceRequestService = require('../../services/invoice-request-service');
const { displayCustomerName, displaySourceChannel } = require('../../utils/display-format');
const { getSampleTemplate } = require('../../utils/invoice-sample-template-config');
const { getSpecialFieldDefinitions } = require('../../utils/invoice-types-config');
const productModeService = require('../../services/product-mode-service');
const {
  buildRequestTimeline,
  requestTrustText
} = require('./request-timeline');
const {
  createItem,
  getScenarioFieldsWithValues
} = require('./invoice-page-model');

const requestDetailMethods = {
  async loadLatestInvoiceRequest() {
    try {
      const result = await invoiceRequestService.listInvoiceRequests();
      const requests = result.requests || [];
      const lastInvoiceRequest = requests[0] || null;
      const decoratedRequests = requests.map((item) => this.decorateClientRequest(item));
      const visibleRequest = this.data.requestDetailVisible
        ? decoratedRequests.find((item) => item.id === (this.data.requestDetail && this.data.requestDetail.id))
        : null;
      this.setData({
        recentInvoiceRequests: decoratedRequests,
        lastInvoiceRequest: lastInvoiceRequest ? this.decorateClientRequest(lastInvoiceRequest) : null,
        requestDetail: this.data.requestDetailVisible
          ? (visibleRequest || this.data.requestDetail)
          : this.data.requestDetail
      }, () => this.refreshRequestTimeline());
    } catch (error) {
      if (error.code === 'BACKEND_UNAVAILABLE') {
        this.setData({
          backendConnected: true,
          backendError: ''
        });
      }
    }
  },

  async openRequestDetail(event) {
    const requestId = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.requestId
      : '';
    let requestDetail = requestId
      ? this.data.recentInvoiceRequests.find((item) => item.id === requestId)
      : this.data.lastInvoiceRequest;
    if (!requestDetail && requestId) {
      try {
        const result = await invoiceRequestService.listInvoiceRequests();
        const requests = result.requests || [];
        requestDetail = requests.find((item) => item.id === requestId);
        this.setData({ recentInvoiceRequests: requests });
      } catch (error) {
        wx.showToast({ title: error.message || '申请加载失败', icon: 'none' });
        return;
      }
    }
    if (!requestDetail) return;
    this.setData({
      requestDetailVisible: true,
      requestDetail: this.decorateClientRequest(requestDetail),
      requestDetailFiles: [],
      requestDetailLoading: true
    }, () => this.refreshRequestTimeline());
    await this.loadRequestDetailFiles(requestDetail.id);
    this.startRequestDetailPolling();
  },

  startRequestDetailPolling() {
    this.stopRequestDetailPolling();
    this._requestDetailTimer = setInterval(() => {
      if (this.data.requestDetailVisible) this.loadLatestInvoiceRequest();
    }, 5000);
  },

  stopRequestDetailPolling() {
    if (this._requestDetailTimer) clearInterval(this._requestDetailTimer);
    this._requestDetailTimer = null;
  },

  async loadRequestDetailFiles(requestId) {
    try {
      const result = await invoiceRequestService.listInvoiceRequestFiles(requestId);
      this.setData({
        requestDetailFiles: result.files || [],
        requestDetailLoading: false
      }, () => this.refreshRequestTimeline());
    } catch (error) {
      this.setData({ requestDetailLoading: false });
      wx.showToast({ title: error.message || '发票文件加载失败', icon: 'none' });
    }
  },

  async downloadFormalInvoiceFile(event) {
    const fileId = event.currentTarget.dataset.id;
    const file = this.data.requestDetailFiles.find((item) => item.id === fileId);
    if (!file || this.data.downloadingFileId) return;
    this.setData({ downloadingFileId: fileId });
    try {
      const tempFilePath = await invoiceRequestService.downloadInvoiceFile(fileId);
      const ext = String(file.fileName || '').split('.').pop().toLowerCase();
      const openableTypes = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'];
      if (!openableTypes.includes(ext)) {
        wx.showModal({
          title: '文件已下载',
          content: `当前微信工具可能无法直接打开 ${ext || '该'} 格式，请在接收端确认文件可用后再交付客户。`,
          showCancel: false
        });
        return;
      }
      wx.openDocument({
        filePath: tempFilePath,
        fileType: ext,
        fail: (error) => {
          wx.showModal({
            title: '文件已下载',
            content: `打开失败：${error.errMsg || '当前工具不支持预览该文件'}。请稍后重试或联系会计。`,
            showCancel: false
          });
        }
      });
    } catch (error) {
      wx.showModal({
        title: '下载失败',
        content: error.message || '请稍后重试',
        showCancel: false
      });
    } finally {
      this.setData({ downloadingFileId: '' });
    }
  },

  closeRequestDetail() {
    this.stopRequestDetailPolling();
    this.setData({
      requestDetailVisible: false,
      requestDetail: null,
      requestDetailFiles: [],
      requestDetailLoading: false,
      requestTimeline: [],
      requestDetailTrustText: ''
    });
  },

  decorateClientRequest(request) {
    if (!request) return request;
    const status = request.status;
    let nextAction = 'review';
    let nextActionLabel = '等待会计审核';
    let nextActionDetail = request.nextActionDetail || '会计将核对购买方、项目、税率、科目和附件。';
    let canSupplement = Boolean(request.canSupplement);
    let canDownloadInvoice = Boolean(request.canDownloadInvoice);
    const sampleOnly = request.productMode === 'sample_only' || productModeService.isSampleOnly();
    if (sampleOnly) {
      const pendingSeller = request.sellerVerification && request.sellerVerification.status === 'pending';
      const samplePreview = this.buildRequestSamplePreview(request);
      return {
        ...request,
        samplePreview,
        displayBuyerName: displayCustomerName(request.buyer && request.buyer.companyName),
        sourceText: displaySourceChannel(request.sourceChannel),
        nextAction: 'sample',
        nextActionLabel: pendingSeller ? '主体待核验，样票可编辑' : '样票已保存',
        nextActionDetail: pendingSeller
          ? '销方资料来自待审核首次主体申请；审核通过后再次保存会生成新快照。'
          : '当前仅保存样票，不会进入正式提交。',
        canSupplement: Boolean(request.canSupplement),
        canDownloadInvoice: false,
        executionSummary: null
      };
    }
    if (status === 'pending' || status === 'claimed' || status === 'reviewing') {
      nextAction = 'review';
      nextActionLabel = '会计正在审核资料';
      nextActionDetail = request.nextActionDetail || '会计将核对购买方、项目、税率、科目和附件。';
    } else if (status === 'rejected' || status === 'needs_customer_info') {
      nextAction = 'supplement';
      nextActionLabel = '请按退回说明补充资料';
      nextActionDetail = request.nextActionDetail || request.rejectionReason || '请按会计说明补充资料，上传后会重新进入审核。';
      canSupplement = true;
    } else if (status === 'ready_to_issue') {
      nextAction = 'issue';
      nextActionLabel = '资料已通过，等待会计开票';
      nextActionDetail = request.nextActionDetail || '资料已通过，会计正在税务系统开票。';
    } else if (status === 'cancelled') {
      nextAction = 'completed';
      nextActionLabel = '申请已作废';
      nextActionDetail = request.nextActionDetail || request.manualActionRequired || '这条申请已作废，不会继续开票。';
    } else if (status === 'issue_failed') {
      nextAction = 'supplement';
      nextActionLabel = '开票失败，等待补救处理';
      nextActionDetail = request.nextActionDetail || request.manualActionRequired || '开票暂未成功，会计正在处理。';
      canSupplement = true;
    } else if (status === 'issued') {
      nextAction = 'completed';
      nextActionLabel = '已开票，可查看正式文件';
      nextActionDetail = request.nextActionDetail || '正式发票文件回传后可在详情下载。';
      canDownloadInvoice = Boolean(request.formalInvoiceUrl || (request.formalInvoiceFileIds && request.formalInvoiceFileIds.length));
    }
    const samplePreview = this.buildRequestSamplePreview(request);
    const execution = request.executionSummary;
    return {
      ...request,
      samplePreview,
      displayBuyerName: displayCustomerName(request.buyer && request.buyer.companyName),
      sourceText: displaySourceChannel(request.sourceChannel),
      nextAction: request.nextAction || nextAction,
      nextActionLabel: execution ? execution.label : (request.nextActionLabel || nextActionLabel),
      nextActionDetail: execution ? execution.customerMessage : nextActionDetail,
      canSupplement,
      canDownloadInvoice
    };
  },

  buildRequestSamplePreview(request) {
    const snapshot = request && request.sampleSnapshot;
    if (!snapshot) return null;
    const buyer = snapshot.buyer || {};
    const form = {
      invoiceType: snapshot.invoiceType || request.invoiceType,
      entryCode: request.entryCode || '',
      customerId: request.customerId || '',
      invoiceMedium: snapshot.invoiceMedium || request.invoiceMedium,
      invoiceKind: snapshot.invoiceKind || request.invoiceKind,
      businessScenario: snapshot.businessScenario || request.businessScenario || 'normal',
      scenarioFields: snapshot.scenarioFields || {},
      recipientEmail: request.recipientEmail || '',
      recipientPhone: request.recipientPhone || '',
      sourceScene: request.sourceScene || '',
      priceMode: snapshot.priceMode || request.priceMode,
      includeTax: snapshot.includeTax !== false,
      companyName: buyer.companyName || '',
      taxNumber: buyer.taxNumber || '',
      address: buyer.address || '',
      phone: buyer.phone || '',
      bankName: buyer.bankName || '',
      bankAccount: buyer.bankAccount || '',
      remark: snapshot.remark || buyer.remark || '',
      headerType: buyer.headerType || 'company',
      special: snapshot.special || {}
    };
    const { preview } = invoicePreviewService.buildPreviewData(
      form,
      snapshot.items || request.items || [],
      snapshot.seller || request.seller || {},
      snapshot.transport || request.transport || {},
      snapshot.priceMode || request.priceMode
    );
    return {
      ...preview,
      sellerVerification: snapshot.sellerVerification || request.sellerVerification || {},
      watermarkText: snapshot.watermarkText || preview.watermarkText,
      sampleTemplate: getSampleTemplate(preview)
    };
  },

  refreshRequestTimeline() {
    this.setData({
      requestTimeline: buildRequestTimeline(this.data.requestDetail, this.data.requestDetailFiles),
      requestDetailTrustText: requestTrustText(this.data.requestDetail, this.data.requestDetailFiles)
    });
  },

  hydrateFormFromRequest(requestDetail) {
    const snapshot = (requestDetail && requestDetail.sampleSnapshot) || {};
    const buyer = snapshot.buyer || requestDetail.buyer || {};
    const items = (snapshot.items || requestDetail.items || []).map((item) => ({
      ...createItem(item.taxRate || this.data.form.taxRate || '6%'),
      ...item,
      taxRateIndex: Math.max(this.data.taxRates.indexOf(item.taxRate || this.data.form.taxRate), 0)
    }));
    const invoiceType = snapshot.invoiceType || requestDetail.invoiceType || this.data.form.invoiceType;
    const businessScenario = snapshot.businessScenario || requestDetail.businessScenario || 'normal';
    this.setData({
      editingRequestId: requestDetail.id || '',
      'form.invoiceType': invoiceType,
      'form.entryCode': requestDetail.entryCode || '',
      'form.customerId': requestDetail.customerId || '',
      'form.invoiceMedium': snapshot.invoiceMedium || requestDetail.invoiceMedium || 'digital',
      'form.invoiceKind': snapshot.invoiceKind || requestDetail.invoiceKind || 'normal',
      'form.businessScenario': businessScenario,
      'form.scenarioFields': snapshot.scenarioFields || requestDetail.scenarioFields || {},
      'form.recipientEmail': requestDetail.recipientEmail || '',
      'form.recipientPhone': requestDetail.recipientPhone || '',
      'form.sourceScene': requestDetail.sourceScene || '',
      'form.priceMode': snapshot.priceMode || requestDetail.priceMode || 'tax_included',
      'form.includeTax': snapshot.includeTax !== false,
      'form.companyName': buyer.companyName || '',
      'form.taxNumber': buyer.taxNumber || '',
      'form.address': buyer.address || '',
      'form.phone': buyer.phone || '',
      'form.bankName': buyer.bankName || '',
      'form.bankAccount': buyer.bankAccount || '',
      'form.remark': snapshot.remark || requestDetail.remark || buyer.remark || '',
      'form.headerType': buyer.headerType || 'company',
      'form.special': snapshot.special || requestDetail.special || {},
      transport: snapshot.transport || requestDetail.transport || this.data.transport,
      items: items.length ? items : [createItem(this.data.form.taxRate)],
      currentSpecialFields: getSpecialFieldDefinitions(invoiceType),
      currentScenarioFields: getScenarioFieldsWithValues(businessScenario, snapshot.scenarioFields || requestDetail.scenarioFields || {}),
      requestDetailVisible: false,
      requestDetail: null,
      requestDetailFiles: []
    }, () => {
      this.applyTaxPolicyToForm();
      this.calculateTotal();
      this.updateFieldStatus();
      wx.showToast({ title: '已撤回，可修改后重提', icon: 'none' });
    });
  },

  async withdrawRequestForEdit() {
    const requestDetail = this.data.requestDetail;
    if (!requestDetail || !requestDetail.id) return;
    try {
      wx.showLoading({ title: '正在撤回' });
      const result = await invoiceRequestService.withdrawInvoiceRequest(requestDetail.id);
      this.hydrateFormFromRequest(this.decorateClientRequest(result.request));
    } catch (error) {
      wx.showModal({
        title: '撤回失败',
        content: error.message || '当前状态不能撤回修改',
        showCancel: false
      });
    } finally {
      wx.hideLoading();
    }
  },

  editReturnedRequest() {
    if (!this.data.requestDetail) return;
    this.hydrateFormFromRequest(this.data.requestDetail);
  }
};

module.exports = {
  requestDetailMethods
};
