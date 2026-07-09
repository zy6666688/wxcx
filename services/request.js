const apiConfig = require('../config/api');
const authService = require('./auth-service');
const backendConnectionService = require('./backend-connection-service');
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
  const connection = await backendConnectionService.connect({
    force: retried,
    forceLogin: retried
  });
  if (apiConfig.isOfflineMode() || !connection.ok || connection.offline) {
    throw createNetworkError({ errMsg: connection.error || 'backend unavailable' });
  }
  const session = connection.session || await authService.ensureSession(retried);
  if (session.offline) {
    throw createNetworkError({ errMsg: 'offline mode' });
  }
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
          backendConnectionService.clear();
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
        backendConnectionService.markUnavailable(error);
        reject(createNetworkError(error));
      }
    });
  });
}

module.exports = request;
