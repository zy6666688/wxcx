const DEFAULT_BASE_URL = 'http://127.0.0.1:8787';

function readBaseUrl() {
  try {
    if (typeof wx !== 'undefined' && wx.getStorageSync) {
      return wx.getStorageSync('invoice_api_base_url') || DEFAULT_BASE_URL;
    }
  } catch (_) {
    // Keep the static default when storage is unavailable during early startup.
  }
  return DEFAULT_BASE_URL;
}

module.exports = {
  // 开发者工具连接本机后端；真机调试时需改为同一局域网 IP 或 HTTPS 域名。
  mode: 'remote',
  defaultBaseUrl: DEFAULT_BASE_URL,
  // 本地网络迁移可在微信开发者工具控制台执行：
  // wx.setStorageSync('invoice_api_base_url', 'http://192.168.x.x:8787')
  baseUrl: readBaseUrl(),
  companySearchPath: '/v1/companies/search',
  miniProgramCodePath: '/v1/wechat/miniprogram-code',
  timeout: 8000
};
