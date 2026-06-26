const apiConfig = require('../config/api');

function getEntryCode(scene) {
  if (apiConfig.mode === 'demo') {
    return Promise.reject(new Error('请先配置正式 AppID 和后端小程序码接口'));
  }

  return new Promise((resolve, reject) => {
    wx.request({
      url: `${apiConfig.baseUrl}${apiConfig.miniProgramCodePath}`,
      method: 'POST',
      data: {
        scene: scene || 'source=invoice',
        page: 'pages/invoice/index'
      },
      timeout: apiConfig.timeout,
      success(response) {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`小程序码生成失败（${response.statusCode}）`));
          return;
        }
        const data = response.data || {};
        const imageUrl = data.imageUrl || data.url || data.data;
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
  });
}

module.exports = {
  getEntryCode
};
