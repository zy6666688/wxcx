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
const { decorateBatch } = require('./batch-page-model');

Page({
  data: {
    batchInvoiceTypes: BATCH_INVOICE_TYPES,
    batchInvoiceMediumOptions: BATCH_INVOICE_MEDIUM_OPTIONS,
    batchInvoiceKindOptions: BATCH_INVOICE_KIND_OPTIONS,
    batchBusinessScenarioOptions: BATCH_BUSINESS_SCENARIO_OPTIONS,
    sellerProfile: null,
    batch: null,
    batches: [],
    loading: false,
    backendConnected: true,
    backendError: '',
    reconnecting: false,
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
    importReportVisible: true,
    bulkPatch: {
      invoiceMedium: '',
      invoiceKind: '',
      businessScenario: '',
      priceMode: ''
    },
    bulkApplying: false,
    submitting: false,
    batchWarningsAcknowledged: false
  },

  async onLoad(options = {}) {
    const importMode = options.mode === 'import';
    this.setData({
      pageTitle: importMode ? '批量导入' : '批量开票中心',
      pageSubtitle: importMode ? 'Excel/CSV/TSV 导入 · 自动校验 · 逐张票样' : '批量导入 · 自动校验 · 逐张票样 · 一次确认'
    });
    try {
      const sellerProfile = await sellerProfileService.getProfile();
      this.setData({ sellerProfile, backendConnected: true, backendError: '' });
      await this.loadBatches();
    } catch (error) {
      if (error.code === 'BACKEND_UNAVAILABLE') {
        this.setData({ backendConnected: true, backendError: '', batches: [] });
        return;
      }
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
      this.setData({ batches: result.batches || [], backendConnected: true, backendError: '' });
    } catch (error) {
      if (error.code === 'BACKEND_UNAVAILABLE') {
        this.setData({ backendConnected: true, backendError: '', batches: [] });
        return;
      }
      wx.showToast({ title: error.message || '批量记录加载失败', icon: 'none' });
    }
  },

  async retryBackendConnection() {
    if (this.data.reconnecting) return;
    this.setData({ reconnecting: true });
    try {
      await this.onLoad();
    } finally {
      this.setData({ reconnecting: false });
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
    const decorated = decorateBatch(batch);
    this.setData({
      batch: decorated,
      batchWarningsAcknowledged: decorated.status === 'submitted'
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

  toggleImportReport() {
    this.setData({ importReportVisible: !this.data.importReportVisible });
  },

  setBulkField(event) {
    const { field, value } = event.currentTarget.dataset;
    this.setData({ [`bulkPatch.${field}`]: value });
  },

  bulkPatchPayload() {
    const patch = {};
    Object.entries(this.data.bulkPatch || {}).forEach(([key, value]) => {
      if (value) patch[key] = value;
    });
    return patch;
  },

  async applyBulkPatch() {
    const batch = this.data.batch;
    if (!batch || this.data.bulkApplying) return;
    const taskIds = (this.data.filteredTasks || []).map((task) => task.id);
    const patch = this.bulkPatchPayload();
    if (!taskIds.length) {
      wx.showToast({ title: '当前筛选范围没有发票', icon: 'none' });
      return;
    }
    if (!Object.keys(patch).length) {
      wx.showToast({ title: '请选择要批量应用的字段', icon: 'none' });
      return;
    }
    this.setData({ bulkApplying: true });
    wx.showLoading({ title: '批量校验' });
    try {
      const result = await batchService.bulkUpdateTasks(batch.id, { taskIds, patch });
      this.setBatch(result.batch);
      wx.showToast({ title: `已更新 ${result.updatedCount} 张`, icon: 'success' });
    } catch (error) {
      wx.showModal({ title: '批量应用失败', content: error.message, showCancel: false });
    } finally {
      this.setData({ bulkApplying: false });
      wx.hideLoading();
    }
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
