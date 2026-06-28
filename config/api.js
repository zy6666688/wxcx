const DEFAULT_BASE_URL = 'http://127.0.0.1:8787';
let localConfig = {};

try {
  localConfig = require('./api.local.generated');
} catch (_) {
  localConfig = {};
}

function normalizeBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function readBaseUrl() {
  try {
    if (typeof wx !== 'undefined' && wx.getStorageSync) {
      const stored = normalizeBaseUrl(wx.getStorageSync('invoice_api_base_url'));
      if (stored) return stored;
    }
  } catch (_) {
    // Keep the static default when storage is unavailable during early startup.
  }
  return normalizeBaseUrl(localConfig.baseUrl) || DEFAULT_BASE_URL;
}

function getBaseUrl() {
  return readBaseUrl();
}

function buildUrl(path) {
  return `${getBaseUrl()}${path}`;
}

function getConnectionHint() {
  const baseUrl = getBaseUrl();
  const localHint = baseUrl.includes('127.0.0.1') || baseUrl.includes('localhost')
    ? '真机扫码不能访问 127.0.0.1，请在 server 目录运行 npm run localnet:configure-miniprogram 后重新预览。'
    : '请确认电脑后端已启动、手机和电脑在同一 Wi-Fi，且 Windows 防火墙允许访问后端端口。';
  return `当前后端地址：${baseUrl}。${localHint}`;
}

module.exports = {
  // 开发者工具连接本机后端；真机调试时需改为同一局域网 IP 或 HTTPS 域名。
  mode: 'remote',
  defaultBaseUrl: DEFAULT_BASE_URL,
  // 优先级：storage 覆盖 > config/api.local.generated.js > 默认本机后端。
  get baseUrl() {
    return getBaseUrl();
  },
  getBaseUrl,
  buildUrl,
  getConnectionHint,
  companySearchPath: '/v1/companies/search',
  miniProgramCodePath: '/v1/wechat/miniprogram-code',
  timeout: 8000
};
