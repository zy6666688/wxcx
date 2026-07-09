const backendConnectionService = require('./services/backend-connection-service');
const apiConfig = require('./config/api');
const tenantContextCache = require('./services/tenant-context-cache');

App({
  onLaunch() {
    this.warnIfLocalApiWithAppId();
    this.connectBackend();
  },
  onShow() {
    tenantContextCache.resume();
    this.connectBackend();
  },
  onHide() {
    tenantContextCache.markHidden();
  },
  connectBackend() {
    backendConnectionService.connect().then((connection) => {
      this.globalData.backendHealth = connection.health || connection;
      const modes = this.globalData.backendHealth && this.globalData.backendHealth.modes || {};
      this.globalData.productMode = apiConfig.productMode === 'sample_only'
        ? 'sample_only'
        : (modes.product === 'full' ? 'full' : 'sample_only');
    });
  },
  warnIfLocalApiWithAppId() {
    const diagnostics = apiConfig.getRuntimeDiagnostics();
    this.globalData.apiDiagnostics = diagnostics;
    if (!diagnostics.warning || this.globalData.apiWarningShown) return;
    try {
      const deviceInfo = wx.getDeviceInfo && wx.getDeviceInfo();
      if (deviceInfo && deviceInfo.platform === 'devtools') return;
    } catch (_) {}
    let appId = '';
    try {
      const accountInfo = wx.getAccountInfoSync && wx.getAccountInfoSync();
      appId = accountInfo && accountInfo.miniProgram && accountInfo.miniProgram.appId || '';
    } catch (_) {}
    if (!appId || appId === 'touristappid') return;
    this.globalData.apiWarningShown = true;
    console.warn(`${diagnostics.warning} 当前地址：${diagnostics.baseUrl}，来源：${diagnostics.source}`);
    wx.showToast && wx.showToast({
      title: '当前仍走本地API',
      icon: 'none'
    });
  },
  globalData: {
    appName: '趣创开票',
    backendHealth: null,
    productMode: 'sample_only',
    apiDiagnostics: null,
    apiWarningShown: false
  }
});
