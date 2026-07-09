const apiConfig = require('../config/api');

function checkHealth() {
  const baseUrl = apiConfig.getBaseUrl();
  if (apiConfig.isOfflineMode()) {
    return Promise.resolve({ ok: false, baseUrl, offline: true });
  }
  return new Promise((resolve) => {
    wx.request({
      url: apiConfig.buildUrl('/health'),
      method: 'GET',
      timeout: 3000,
      success(response) {
        const data = response.data && typeof response.data === 'object' ? response.data : {};
        resolve({
          ...data,
          ok: response.statusCode >= 200 && response.statusCode < 300,
          baseUrl,
          statusCode: response.statusCode
        });
      },
      fail(error) {
        resolve({
          ok: false,
          baseUrl,
          error: String(error && error.errMsg || '')
        });
      }
    });
  });
}

module.exports = {
  checkHealth
};
