const inventoryService = require('../../services/invoice-inventory-service');
const productModeService = require('../../services/product-mode-service');

Page({
  data: {
    loading: false,
    operations: [],
    summary: { total: 0, byType: {}, byStatus: {} },
    actions: [
      { key: 'sync_stock', title: '发票库存', desc: '登记当前可用票种、号码段和剩余份数' },
      { key: 'distribute', title: '网络分发', desc: '记录分发票种、份数和接收终端' },
      { key: 'online_apply', title: '网上申领', desc: '记录申领数量、状态和税局回执截图' },
      { key: 'blank_void', title: '空白发票作废', desc: '登记作废号码段、原因和经办人' }
    ]
  },

  onShow() {
    if (productModeService.blockFullModePage()) return;
    this.loadInventory();
  },

  async loadInventory() {
    if (this.data.loading) return;
    this.setData({ loading: true });
    try {
      const data = await inventoryService.listInventory();
      this.setData({
        operations: data.operations || [],
        summary: data.summary || { total: 0, byType: {}, byStatus: {} }
      });
    } catch (error) {
      wx.showToast({ title: error.message || '库存加载失败', icon: 'none' });
    } finally {
      this.setData({ loading: false });
    }
  },

  goBack() {
    wx.navigateBack({ delta: 1 });
  },

  openConsole(event) {
    const item = event.currentTarget.dataset.item || {};
    wx.showModal({
      title: item.title || '请到中控台登记',
      content: '首期只在趣创开票中控台登记留痕；小程序这里只查看最新台账。',
      showCancel: false
    });
  }
});
