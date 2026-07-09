const miniProgramCodeService = require('../../services/miniprogram-code-service');
const sellerProfileService = require('../../services/seller-profile-service');
const {
  buildInvoiceEntryScene,
  issueInvoiceEntryToken
} = require('../invoice/invoice-entry-api');

Page({
  data: {
    companyName: '趣创开票',
    scene: '',
    qrImageUrl: '',
    loading: false,
    error: ''
  },

  async onShow() {
    try {
      const profile = await sellerProfileService.getProfile();
      this.setData({ companyName: profile.companyName || '销售方主体未配置' });
    } catch (_) {}
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/daily/index' }) });
  },

  async generateQr() {
    if (this.data.loading) return;
    this.setData({ loading: true, error: '', qrImageUrl: '' });
    try {
      const issued = await issueInvoiceEntryToken({ type: 'general', ttlSeconds: 7 * 24 * 60 * 60 });
      const scene = buildInvoiceEntryScene('general', issued.entryCode);
      const qrImageUrl = await miniProgramCodeService.getEntryCode(scene);
      this.setData({ scene, qrImageUrl });
    } catch (error) {
      this.setData({ error: error.message || '小程序码生成失败' });
    } finally {
      this.setData({ loading: false });
    }
  },

  async openFill() {
    if (this.data.loading) return;
    let scene = this.data.scene;
    if (!scene) {
      this.setData({ loading: true, error: '' });
      try {
        const issued = await issueInvoiceEntryToken({ type: 'general', ttlSeconds: 7 * 24 * 60 * 60 });
        scene = buildInvoiceEntryScene('general', issued.entryCode);
        this.setData({ scene });
      } catch (error) {
        this.setData({ error: error.message || '通用扫码入口生成失败' });
        return;
      } finally {
        this.setData({ loading: false });
      }
    }
    wx.navigateTo({ url: `/pages/invoice/index?scene=${encodeURIComponent(scene)}` });
  },

  openOrderBuilder() {
    wx.navigateTo({ url: '/pages/invoice/index?entryMode=seller_order' });
  }
});
