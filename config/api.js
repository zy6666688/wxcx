const DEFAULT_BASE_URL = 'http://127.0.0.1:8787';
let envConfig = {};
let productionConfig = {};
let localConfig = {};

try {
  envConfig = require('./api.env.generated');
} catch (_) {
  envConfig = {};
}

try {
  productionConfig = require('./api.production');
} catch (_) {
  productionConfig = {};
}

try {
  localConfig = require('./api.local.generated');
} catch (_) {
  localConfig = {};
}

function normalizeBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function isProductionLocked() {
  return productionConfig.productionLocked === true
    && productionConfig.productMode === 'sample_only';
}

function readStorageBaseUrl() {
  if (isProductionLocked()) return '';
  try {
    if (typeof wx !== 'undefined' && wx.getStorageSync) {
      const stored = normalizeBaseUrl(wx.getStorageSync('invoice_api_base_url'));
      if (stored) return stored;
    }
  } catch (_) {
    // Keep the static default when storage is unavailable during early startup.
  }
  return '';
}

function firstConfigBaseUrl() {
  if (isProductionLocked()) {
    return { baseUrl: normalizeBaseUrl(productionConfig.baseUrl), source: 'api.production.js' };
  }
  const configs = [
    { source: 'api.env.generated.js', value: envConfig.baseUrl },
    { source: 'api.production.js', value: productionConfig.baseUrl },
    { source: 'api.local.generated.js', value: localConfig.baseUrl }
  ];
  for (const item of configs) {
    const baseUrl = normalizeBaseUrl(item.value);
    if (baseUrl) return { baseUrl, source: item.source };
  }
  return { baseUrl: DEFAULT_BASE_URL, source: 'default' };
}

function readBaseUrlInfo() {
  const stored = readStorageBaseUrl();
  if (stored) return { baseUrl: stored, source: 'wx.storage.invoice_api_base_url' };
  return firstConfigBaseUrl();
}

function readBaseUrl() {
  return readBaseUrlInfo().baseUrl;
}

function getBaseUrl() {
  return readBaseUrl();
}

function buildUrl(path) {
  return `${getBaseUrl()}${path}`;
}

function getConnectionHint() {
  const { baseUrl, source } = readBaseUrlInfo();
  const localHint = isLocalBaseUrl(baseUrl) || !isHttpsBaseUrl(baseUrl)
    ? '当前不是可公开访问的 HTTPS API；体验版/正式版必须使用已登记的 HTTPS 域名。'
    : '请确认后端域名可访问；真机/体验版还需要在微信公众平台配置 request 合法域名。';
  return `当前后端地址：${baseUrl}（来源：${source}）。${localHint}`;
}

function isLocalBaseUrl(value = getBaseUrl()) {
  const text = normalizeBaseUrl(value);
  let hostname = '';
  try {
    hostname = new URL(text).hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  } catch (_) {
    return true;
  }
  if (['localhost', '0.0.0.0', '::', '::1'].includes(hostname)
    || hostname.startsWith('::ffff:')
    || hostname === 'example.com'
    || hostname.endsWith('.example.com')
    || ['.local', '.lan', '.home', '.test', '.internal', '.invalid'].some((suffix) => hostname.endsWith(suffix))) return true;
  const ipv4 = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    return octets.some((item) => item > 255)
      || octets[0] === 0
      || octets[0] === 10
      || octets[0] === 127
      || (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127)
      || (octets[0] === 169 && octets[1] === 254)
      || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
      || (octets[0] === 192 && octets[1] === 168)
      || (octets[0] === 198 && [18, 19].includes(octets[1]))
      || octets[0] >= 224;
  }
  return /^(fc|fd|fe8|fe9|fea|feb)/i.test(hostname);
}

function isHttpsBaseUrl(value = getBaseUrl()) {
  return /^https:\/\//i.test(normalizeBaseUrl(value));
}

function isProductionHttpsOrigin(value = getBaseUrl()) {
  try {
    const url = new URL(normalizeBaseUrl(value));
    return url.protocol === 'https:'
      && !isLocalBaseUrl(url.origin)
      && !url.username
      && !url.password
      && !url.search
      && !url.hash
      && ['', '443'].includes(url.port)
      && ['', '/'].includes(url.pathname);
  } catch (_) {
    return false;
  }
}

if (isProductionLocked() && !isProductionHttpsOrigin(firstConfigBaseUrl().baseUrl)) {
  throw new Error('生产 sample-only 小程序必须配置唯一、公开可访问的 HTTPS API origin');
}

function getRuntimeDiagnostics() {
  const info = readBaseUrlInfo();
  const local = isLocalBaseUrl(info.baseUrl);
  const https = isHttpsBaseUrl(info.baseUrl);
  return {
    ...info,
    isLocal: local,
    isHttps: https,
    productionLocked: isProductionLocked(),
    warning: local || !https
      ? '当前 API 不是可公开访问的 HTTPS 地址，不适合真机扫码、体验版或正式版。'
      : ''
  };
}

function isOfflineMode() {
  if (isProductionLocked()) return false;
  try {
    if (typeof wx !== 'undefined' && wx.getStorageSync) {
      const stored = wx.getStorageSync('invoice_api_offline_mode');
      if (stored === true || stored === 'true') return true;
      if (stored === false || stored === 'false') return false;
    }
  } catch (_) {
    // Storage is optional during tests and early startup.
  }
  for (const config of [envConfig, productionConfig, localConfig]) {
    if (config.offline === true) return true;
    if (config.offline === false) return false;
  }
  return false;
}

module.exports = {
  // 开发者工具可连接本机后端；真机/体验版/正式版应使用 HTTPS 域名。
  mode: 'remote',
  buildChannel: productionConfig.buildChannel || 'development',
  productMode: productionConfig.productMode || '',
  productionLocked: isProductionLocked(),
  defaultBaseUrl: DEFAULT_BASE_URL,
  // 优先级：storage 覆盖 > api.env.generated.js > api.production.js > api.local.generated.js > 默认本机后端。
  get baseUrl() {
    return getBaseUrl();
  },
  getBaseUrl,
  getRuntimeDiagnostics,
  buildUrl,
  getConnectionHint,
  isLocalBaseUrl,
  isProductionHttpsOrigin,
  isOfflineMode,
  companySearchPath: '/v1/companies/search',
  miniProgramCodePath: '/v1/wechat/miniprogram-code',
  demoAccountId: isProductionLocked() ? '' : 'demo_shared_pilot',
  timeout: 8000
};
