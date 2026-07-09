const onboardingService = require('../../services/onboarding-service');

const TITLES = {
  service_agreement: '服务协议',
  privacy_policy: '隐私政策'
};

Page({
  data: {
    loading: true,
    title: '法律文件',
    src: '',
    error: ''
  },

  async onLoad(options = {}) {
    const documentType = String(options.type || '');
    if (!TITLES[documentType]) {
      this.setData({ loading: false, error: '法律文件类型无效' });
      return;
    }
    this.setData({ title: TITLES[documentType] });
    try {
      const result = await onboardingService.getOnboarding();
      const document = (result.onboarding?.documents || []).find((item) => item.documentType === documentType);
      if (!document?.url) throw new Error('法律文件尚未配置');
      this.setData({ loading: false, src: document.url });
    } catch (error) {
      this.setData({ loading: false, error: error.message || '法律文件加载失败' });
    }
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.redirectTo({ url: '/pages/company-settings/index' }) });
  }
});
