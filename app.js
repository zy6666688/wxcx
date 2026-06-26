const authService = require('./services/auth-service');

App({
  onLaunch() {
    authService.ensureSession().catch(() => {});
  },
  globalData: {
    appName: '开票确认助手'
  }
});
