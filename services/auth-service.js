const apiConfig = require('../config/api');
const accountService = require('./account-service');

const SESSION_KEY = 'invoice_session_v1';
let loginPromise = null;

function createBackendUnavailableError(error) {
  const networkError = new Error(
    `无法连接本地后端（${apiConfig.baseUrl}）。请先运行“一键启动Demo.cmd”，然后点击重新连接。`
  );
  networkError.code = 'BACKEND_UNAVAILABLE';
  networkError.originalMessage = String(error && error.errMsg || '');
  return networkError;
}

function wxLogin() {
  return new Promise((resolve, reject) => {
    wx.login({
      success: ({ code }) => resolve(code || ''),
      fail: (error) => reject(new Error(error.errMsg || '微信登录失败'))
    });
  });
}

function postLogin(data) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: `${apiConfig.baseUrl}/v1/auth/login`,
      method: 'POST',
      timeout: apiConfig.timeout,
      header: { 'Content-Type': 'application/json' },
      data,
      success(response) {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error((response.data && response.data.message) || '登录失败'));
          return;
        }
        resolve(response.data);
      },
      fail(error) {
        reject(createBackendUnavailableError(error));
      }
    });
  });
}

function getStoredSession() {
  const session = wx.getStorageSync(SESSION_KEY);
  if (!session || !session.token || Number(session.expiresAt) <= Date.now() + 30000) {
    return null;
  }
  return session;
}

async function login() {
  const code = await wxLogin();
  const session = await postLogin({
    code,
    deviceId: accountService.getDeviceId(),
    legacyAccountId: accountService.getLegacyAccountId()
  });
  wx.setStorageSync(SESSION_KEY, session);
  return session;
}

function ensureSession(forceRefresh = false) {
  if (!forceRefresh) {
    const stored = getStoredSession();
    if (stored) return Promise.resolve(stored);
  }
  if (!loginPromise) {
    loginPromise = login().finally(() => {
      loginPromise = null;
    });
  }
  return loginPromise;
}

function clearSession() {
  wx.removeStorageSync(SESSION_KEY);
}

module.exports = {
  clearSession,
  ensureSession
};
