const apiConfig = require('../config/api');
const authService = require('./auth-service');

function imageSourceFromResponse(data = {}) {
  if (data.imageUrl || data.url) return data.imageUrl || data.url;
  const contentBase64 = String(data.contentBase64 || '').trim();
  if (!contentBase64) return typeof data.data === 'string' ? data.data : '';
  const mimeType = String(data.mimeType || 'image/png').trim().toLowerCase();
  if (!/^image\/[a-z0-9.+-]+$/.test(mimeType)) return '';
  return `data:${mimeType};base64,${contentBase64}`;
}

function getEntryCode(scene) {
  const normalizedScene = String(scene || '').trim();
  if (!normalizedScene || normalizedScene.length > 32) {
    return Promise.reject(new Error('小程序码入口参数超过微信场景值限制，请重新生成入口。'));
  }
  if (apiConfig.mode === 'demo' || apiConfig.isOfflineMode()) {
    return Promise.reject(new Error('当前为本地演示模式，请点击“预览购方填写”测试流程；生成真实小程序码需配置 AppID 和后端接口。'));
  }

  return authService.ensureSession().then((session) => new Promise((resolve, reject) => {
    wx.request({
      url: apiConfig.buildUrl(apiConfig.miniProgramCodePath),
      method: 'POST',
      header: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.token}`
      },
      data: {
        scene: normalizedScene,
        page: 'pages/invoice/index'
      },
      timeout: apiConfig.timeout,
      success(response) {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          const data = response.data || {};
          reject(new Error(
            data.displayMessage
              || data.message
              || `小程序码生成失败（HTTP_${response.statusCode}）`
          ));
          return;
        }
        const data = response.data || {};
        const imageUrl = imageSourceFromResponse(data);
        if (!imageUrl) {
          reject(new Error('后端未返回小程序码图片地址'));
          return;
        }
        resolve(imageUrl);
      },
      fail(error) {
        reject(new Error(error.errMsg || '小程序码请求失败'));
      }
    });
  }));
}

module.exports = {
  getEntryCode,
  imageSourceFromResponse
};
