const taxReportingService = require('../../services/tax-reporting-service');
const productModeService = require('../../services/product-mode-service');

function currentPeriod() {
  return new Date().toISOString().slice(0, 7);
}

function defaultDraft(action = {}) {
  return {
    type: action.key || 'clear_card',
    title: action.title || '抄报清卡',
    period: currentPeriod(),
    status: 'recorded',
    operator: '',
    reason: '',
    detailText: ''
  };
}

Page({
  data: {
    loading: false,
    saving: false,
    autoRunning: false,
    editorVisible: false,
    records: [],
    summary: { currentPeriod: currentPeriod(), currentPeriodCount: 0, byType: {}, byStatus: {} },
    bridge: { configured: false, status: 'not_configured' },
    draft: defaultDraft(),
    actions: [
      { key: 'clear_card', title: '抄报清卡', desc: '登记抄报状态、清卡结果和截图凭证' },
      { key: 'summary', title: '汇总统计', desc: '按月登记开票汇总和核对结果' },
      { key: 'monitoring', title: '监控信息', desc: '记录监控风险、锁死日期和处理说明' },
      { key: 'disk_sync', title: '税控盘信息', desc: '记录企业信息变更后的同步结果' }
    ]
  },

  onShow() {
    if (productModeService.blockFullModePage()) return;
    this.loadReporting();
  },

  async loadReporting() {
    if (this.data.loading) return;
    this.setData({ loading: true });
    try {
      const data = await taxReportingService.listTaxReporting();
      this.setData({
        records: data.records || [],
        summary: data.summary || { currentPeriod: currentPeriod(), currentPeriodCount: 0, byType: {}, byStatus: {} },
        bridge: data.bridge || { configured: false, status: 'not_configured' }
      });
    } catch (error) {
      wx.showToast({ title: error.message || '抄报加载失败', icon: 'none' });
    } finally {
      this.setData({ loading: false });
    }
  },

  goBack() {
    wx.navigateBack({ delta: 1 });
  },

  openEditor(event) {
    const item = event.currentTarget.dataset.item || {};
    this.setData({
      editorVisible: true,
      draft: defaultDraft(item)
    });
  },

  closeEditor() {
    this.setData({ editorVisible: false, saving: false });
  },

  updateDraft(event) {
    const field = event.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ [`draft.${field}`]: event.detail.value });
  },

  async saveDraft() {
    const draft = this.data.draft || {};
    if (!String(draft.operator || '').trim() || !String(draft.reason || '').trim()) {
      wx.showToast({ title: '请填写经办人和说明', icon: 'none' });
      return;
    }
    this.setData({ saving: true });
    try {
      await taxReportingService.createTaxReportingRecord({
        type: draft.type,
        period: draft.period,
        status: draft.status || 'recorded',
        operator: draft.operator,
        reason: draft.reason,
        detail: { note: draft.detailText || '' }
      });
      wx.showToast({ title: '已登记', icon: 'success' });
      this.setData({ editorVisible: false });
      this.loadReporting();
    } catch (error) {
      wx.showModal({ title: '登记失败', content: error.message, showCancel: false });
    } finally {
      this.setData({ saving: false });
    }
  },

  async runAutoReport() {
    if (this.data.autoRunning) return;
    if (!this.data.bridge.configured) {
      wx.showModal({
        title: '设备桥未配置',
        content: '当前只能人工登记。请先在服务端配置真实税控设备桥，系统不会伪造自动抄报成功。',
        showCancel: false
      });
      return;
    }
    this.setData({ autoRunning: true });
    try {
      await taxReportingService.runAutoReport({
        type: 'clear_card',
        period: this.data.summary.currentPeriod || currentPeriod(),
        operator: '税控盘自动抄报'
      });
      wx.showToast({ title: '税控设备已确认成功', icon: 'success' });
      this.loadReporting();
    } catch (error) {
      wx.showModal({
        title: '自动抄报不可用',
        content: error.message || '请检查税控盘和本机设备桥配置',
        showCancel: false
      });
    } finally {
      this.setData({ autoRunning: false });
    }
  }
});
