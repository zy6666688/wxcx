const authService = require('./services/auth-service');
const backendHealthService = require('./services/backend-health-service');

App({
  onLaunch() {
    backendHealthService.checkHealth().then((health) => {
      this.globalData.backendHealth = health;
    });
    authService.ensureSession().catch(() => {});
  },
  globalData: {
    appName: '开票确认助手',
    backendHealth: null
  }
});
