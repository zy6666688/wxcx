const apiConfig = require('../config/api');

function checkHealth() {
  const baseUrl = apiConfig.getBaseUrl();
  return new Promise((resolve) => {
    wx.request({
      url: apiConfig.buildUrl('/health'),
      method: 'GET',
      timeout: 3000,
      success(response) {
        resolve({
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
