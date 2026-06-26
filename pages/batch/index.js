const batchService = require('../../services/batch-service');
const sellerProfileService = require('../../services/seller-profile-service');
const { batchImportMethods } = require('./import-controller');
const {
  BATCH_INVOICE_TYPES,
  BATCH_INVOICE_MEDIUM_OPTIONS,
  BATCH_INVOICE_KIND_OPTIONS,
  BATCH_BUSINESS_SCENARIO_OPTIONS,
  DEFAULT_EDITOR_SPECIAL_FIELDS,
  batchEditorMethods,
  emptyEditor
} = require('./editor-controller');
const { batchPreviewMethods } = require('./preview-controller');
const { batchSubmitMethods } = require('./submit-controller');

Page({
  data: {
    batchInvoiceTypes: BATCH_INVOICE_TYPES,
    batchInvoiceMediumOptions: BATCH_INVOICE_MEDIUM_OPTIONS,
    batchInvoiceKindOptions: BATCH_INVOICE_KIND_OPTIONS,
    batchBusinessScenarioOptions: BATCH_BUSINESS_SCENARIO_OPTIONS,
    pricing: [
      { range: '1–20 张', price: '¥2.00/张', label: '标准批量价' },
      { range: '21–100 张', price: '¥1.50/张', label: '成长批量价' },
      { range: '101–500 张', price: '¥1.00/张', label: '规模批量价' }
    ],
    sellerProfile: null,
    batch: null,
    batches: [],
    loading: false,
    filter: 'all',
    filteredTasks: [],
    previewVisible: false,
    previewZoomVisible: false,
    previewSurface: 'standard',
    previewIndex: 0,
    previewTask: null,
    previewDocument: null,
    previewZoomScrollLeft: 0,
    previewZoomScrollTop: 0,
    previewZoomScale: 1,
    previewZoomStageHeight: 0,
    previewScale: 1,
    previewStageHeight: 0,
    editorVisible: false,
    editorTask: emptyEditor(),
    editorInvoiceTypeIndex: Math.max(BATCH_INVOICE_TYPES.indexOf('增值税电子普通发票'), 0),
    editorSpecialFields: DEFAULT_EDITOR_SPECIAL_FIELDS,
    editorScenarioFields: [],
    submitting: false,
    batchWarningsAcknowledged: false
  },

  async onLoad() {
    try {
      const sellerProfile = await sellerProfileService.getProfile();
      this.setData({ sellerProfile });
      await this.loadBatches();
    } catch (error) {
      wx.showModal({
        title: '批量开票加载失败',
        content: error.message,
        showCancel: false
      });
    }
  },

  onResize() {
    if (this.data.previewVisible) this.fitPreview();
  },

  ...batchImportMethods,

  async loadBatches() {
    try {
      const result = await batchService.listBatches();
      this.setData({ batches: result.batches || [] });
    } catch (error) {
      wx.showToast({ title: '请先启动后端服务', icon: 'none' });
    }
  },

  backToSingle() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack({
        fail: () => this.goToSingleHome()
      });
      return;
    }
    this.goToSingleHome();
  },

  goToSingleHome() {
    wx.reLaunch({
      url: '/pages/invoice/index',
      fail: () => {
        wx.redirectTo({ url: '/pages/invoice/index' });
      }
    });
  },

  async openBatch(event) {
    const id = event.currentTarget.dataset.id;
    wx.showLoading({ title: '加载批次' });
    try {
      const result = await batchService.getBatch(id);
      this.setBatch(result.batch);
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' });
    } finally {
      wx.hideLoading();
    }
  },

  setBatch(batch) {
    this.setData({
      batch,
      batchWarningsAcknowledged: batch.status === 'submitted'
        ? this.data.batchWarningsAcknowledged
        : false
    }, () => this.applyFilter());
  },

  changeFilter(event) {
    this.setData({ filter: event.currentTarget.dataset.value }, () => this.applyFilter());
  },

  toggleBatchWarningAcknowledgement(event) {
    this.setData({
      batchWarningsAcknowledged: event.detail.value.includes('acknowledged')
    });
  },

  applyFilter() {
    const batch = this.data.batch;
    if (!batch) return;
    let tasks = batch.tasks || [];
    if (this.data.filter === 'ready') tasks = tasks.filter((task) => task.status === 'ready');
    if (this.data.filter === 'invalid') tasks = tasks.filter((task) => task.status === 'invalid');
    if (this.data.filter === 'warning') tasks = tasks.filter((task) => task.warnings.length);
    this.setData({ filteredTasks: tasks });
  },

  ...batchPreviewMethods,
  ...batchEditorMethods,
  ...batchSubmitMethods
});
