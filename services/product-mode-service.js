'use strict';

const apiConfig = require('../config/api');

function getProductMode() {
  if (apiConfig.productMode === 'sample_only') return 'sample_only';
  try {
    return getApp().globalData.productMode === 'full' ? 'full' : 'sample_only';
  } catch (_) {
    return 'sample_only';
  }
}

function isSampleOnly() {
  return getProductMode() === 'sample_only';
}

function blockFullModePage() {
  if (!isSampleOnly()) return false;
  wx.showModal({
    title: '当前版本未开放',
    content: '当前为免费样票版，正式开具、红冲、税控和支付功能已关闭。',
    showCancel: false,
    complete() {
      wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/daily/index' }) });
    }
  });
  return true;
}

module.exports = {
  blockFullModePage,
  getProductMode,
  isSampleOnly
};
