const apiConfig = require('../config/api');
const authService = require('./auth-service');
const { formatErrorMessage } = require('../utils/error-message');

function createNetworkError(error) {
  const rawMessage = String(error && error.errMsg || '');
  const networkError = new Error(
    formatErrorMessage(
      'BACKEND_UNAVAILABLE',
      `无法连接本地后端。${apiConfig.getConnectionHint()}`
    )
  );
  networkError.code = 'BACKEND_UNAVAILABLE';
  networkError.originalMessage = rawMessage;
  return networkError;
}

async function request(options, retried = false) {
  const session = await authService.ensureSession(retried);
  return new Promise((resolve, reject) => {
    wx.request({
      ...options,
      url: apiConfig.buildUrl(options.path),
      timeout: options.timeout || apiConfig.timeout,
      header: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.token}`,
        ...(options.header || {})
      },
      success(response) {
        if (response.statusCode === 401 && !retried) {
          authService.clearSession();
          request(options, true).then(resolve, reject);
          return;
        }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          const code = response.data && response.data.code
            ? response.data.code
            : `HTTP_${response.statusCode}`;
          const rawMessage = (response.data && response.data.message)
            || `请求失败（${response.statusCode}）`;
          const error = new Error(
            (response.data && response.data.displayMessage)
            || formatErrorMessage(code, rawMessage)
          );
          error.code = code;
          error.rawMessage = rawMessage;
          error.statusCode = response.statusCode;
          reject(error);
          return;
        }
        resolve(response.data);
      },
      fail(error) {
        reject(createNetworkError(error));
      }
    });
  });
}

module.exports = request;
