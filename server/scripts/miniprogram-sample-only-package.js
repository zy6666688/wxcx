'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const repositoryRoot = path.resolve(__dirname, '..', '..');
const defaultContractFile = path.join(repositoryRoot, 'server', 'sample-only-surface-contract.json');
const manifestName = 'artifact-manifest.json';
const manifestDigestName = 'artifact-manifest.sha256';
const textExtensions = new Set(['.js', '.json', '.wxml', '.wxss', '.txt']);

function failure(code, message, details = {}) {
  return Object.assign(new Error(message), { code, details });
}

function sha256Buffer(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function normalizeRelative(value) {
  return String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

function isInside(parent, target) {
  const relative = path.relative(parent, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function readJson(filePath, code) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw failure(code, `无法读取 JSON：${filePath}（${error.message}）`);
  }
}

function validateContract(input) {
  if (!input || input.schemaVersion !== 1
    || input.buildChannel !== 'production_sample_only'
    || input.productMode !== 'sample_only') {
    throw failure('MINIPROGRAM_SURFACE_CONTRACT_INVALID', 'sample-only surface contract 版本或模式无效');
  }
  const pages = Array.isArray(input.miniProgramPages) ? input.miniProgramPages.map(normalizeRelative) : [];
  if (!pages.length || new Set(pages).size !== pages.length
    || pages.some((item) => !/^pages\/[a-z0-9-]+\/index$/.test(item))) {
    throw failure('MINIPROGRAM_SURFACE_PAGES_INVALID', 'miniProgramPages 必须是非空、唯一的 pages/<name>/index 列表');
  }
  const forbiddenArtifactPaths = Array.isArray(input.forbiddenArtifactPaths)
    ? input.forbiddenArtifactPaths.map(normalizeRelative).filter(Boolean)
    : [];
  if (!forbiddenArtifactPaths.length) {
    throw failure('MINIPROGRAM_SURFACE_FORBIDDEN_PATHS_MISSING', 'surface contract 缺少 forbiddenArtifactPaths');
  }
  const routes = Array.isArray(input.routes) ? input.routes : [];
  if (!routes.length) throw failure('MINIPROGRAM_SURFACE_ROUTES_MISSING', 'surface contract 缺少 routes');
  return { ...input, miniProgramPages: pages, forbiddenArtifactPaths, routes };
}

function loadContract(filePath = defaultContractFile) {
  const absolute = path.resolve(filePath);
  if (!fs.existsSync(absolute)) {
    throw failure('MINIPROGRAM_SURFACE_CONTRACT_MISSING', `surface contract 不存在：${absolute}`);
  }
  return {
    filePath: absolute,
    sha256: sha256File(absolute),
    value: validateContract(readJson(absolute, 'MINIPROGRAM_SURFACE_CONTRACT_INVALID'))
  };
}

function privateIpv4(hostname) {
  const match = String(hostname || '').match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some((value) => value > 255)) return true;
  return octets[0] === 0
    || octets[0] === 10
    || octets[0] === 127
    || (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127)
    || (octets[0] === 169 && octets[1] === 254)
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168)
    || (octets[0] === 198 && [18, 19].includes(octets[1]))
    || octets[0] >= 224;
}

function validatePublicHttpsBaseUrl(value) {
  let url;
  try {
    url = new URL(String(value || '').trim());
  } catch (_) {
    throw failure('MINIPROGRAM_API_URL_INVALID', '正式小程序 API 地址不是有效 URL');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const privateIpv6 = hostname === '::' || hostname === '::1'
    || hostname.startsWith('::ffff:')
    || /^(fc|fd|fe8|fe9|fea|feb)/i.test(hostname);
  const invalidHostname = !hostname
    || hostname === 'localhost'
    || hostname === '0.0.0.0'
    || hostname.endsWith('.localhost')
    || hostname.endsWith('.local')
    || hostname.endsWith('.lan')
    || hostname.endsWith('.home')
    || hostname.endsWith('.test')
    || hostname.endsWith('.internal')
    || hostname.endsWith('.invalid')
    || hostname === 'example.com'
    || hostname.endsWith('.example.com')
    || privateIpv4(hostname)
    || privateIpv6;
  if (url.protocol !== 'https:' || invalidHostname || url.username || url.password
    || url.search || url.hash || !['', '443'].includes(url.port)
    || !['', '/'].includes(url.pathname)) {
    throw failure(
      'MINIPROGRAM_API_URL_NOT_PUBLIC_HTTPS',
      '正式小程序 API 必须是无凭证、无路径、无查询参数的公网 HTTPS origin'
    );
  }
  return url.origin;
}

function forbiddenPathMatch(relativePath, forbiddenPath) {
  const relative = normalizeRelative(relativePath);
  const forbidden = normalizeRelative(forbiddenPath).replace(/\/\*\*$/, '');
  return relative === forbidden || relative.startsWith(`${forbidden}/`);
}

function assertNotForbidden(relativePath, contract) {
  const hit = contract.forbiddenArtifactPaths.find((item) => forbiddenPathMatch(relativePath, item));
  if (hit) {
    throw failure('MINIPROGRAM_FORBIDDEN_ARTIFACT', `生产小程序包含禁止路径：${relativePath}`, { rule: hit });
  }
}

function assertRegularSource(filePath) {
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink()) throw failure('MINIPROGRAM_SYMLINK_FORBIDDEN', `拒绝复制软链接：${filePath}`);
  return stat;
}

function copyFile(source, outputRoot, relativePath, contract) {
  const normalized = normalizeRelative(relativePath);
  assertNotForbidden(normalized, contract);
  const stat = assertRegularSource(source);
  if (!stat.isFile()) throw failure('MINIPROGRAM_SOURCE_FILE_INVALID', `源文件不是普通文件：${source}`);
  const destination = path.join(outputRoot, ...normalized.split('/'));
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

function copyDirectory(sourceRoot, outputRoot, relativeDirectory, contract, options = {}) {
  const absolute = path.join(sourceRoot, ...normalizeRelative(relativeDirectory).split('/'));
  if (!fs.existsSync(absolute)) return;
  const walk = (current, relative) => {
    const stat = assertRegularSource(current);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(current).sort()) {
        walk(path.join(current, entry), normalizeRelative(`${relative}/${entry}`));
      }
      return;
    }
    if (options.exclude && options.exclude(relative)) return;
    copyFile(current, outputRoot, relative, contract);
  };
  walk(absolute, normalizeRelative(relativeDirectory));
}

const miniprogramSourceExtensions = ['.js', '.json', '.wxml', '.wxss', '.wxs'];

function dependencyCandidates(inputRoot, fromRelative, requestPath, includeSiblings = false) {
  const raw = String(requestPath || '').trim().split(/[?#]/)[0];
  if (!raw || /^(?:https?:|data:|wxfile:|cloud:)/i.test(raw)) return [];
  if (!raw.startsWith('.') && !raw.startsWith('/')) return [];
  const fromDirectory = path.posix.dirname(normalizeRelative(fromRelative));
  const normalized = path.posix.normalize(raw.startsWith('/')
    ? raw.slice(1)
    : path.posix.join(fromDirectory, raw));
  if (!normalized || normalized === '..' || normalized.startsWith('../')) {
    throw failure('MINIPROGRAM_DEPENDENCY_OUTSIDE_ROOT', `产物依赖越过小程序根目录：${fromRelative} -> ${raw}`);
  }
  const extension = path.posix.extname(normalized);
  const candidates = [];
  const add = (relative) => {
    const clean = normalizeRelative(relative);
    const absolute = path.join(inputRoot, ...clean.split('/'));
    if (fs.existsSync(absolute) && fs.statSync(absolute).isFile()) candidates.push(clean);
  };
  if (extension) {
    add(normalized);
    return [...new Set(candidates)];
  }
  if (includeSiblings) {
    for (const suffix of miniprogramSourceExtensions) add(`${normalized}${suffix}`);
  } else {
    add(`${normalized}.js`);
    add(`${normalized}.json`);
  }
  for (const suffix of miniprogramSourceExtensions) add(path.posix.join(normalized, `index${suffix}`));
  return [...new Set(candidates)];
}

function collectReachableFiles(inputRoot, contract) {
  const reachable = new Set();
  const queue = [];
  const enqueue = (relative) => {
    const clean = normalizeRelative(relative);
    if (!clean || reachable.has(clean)) return;
    const absolute = path.join(inputRoot, ...clean.split('/'));
    if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
      throw failure('MINIPROGRAM_REQUIRED_FILE_MISSING', `小程序入口依赖不存在：${clean}`);
    }
    assertNotForbidden(clean, contract);
    reachable.add(clean);
    queue.push(clean);
  };
  const enqueueBase = (base) => {
    let found = false;
    for (const suffix of miniprogramSourceExtensions) {
      const relative = `${normalizeRelative(base)}${suffix}`;
      const absolute = path.join(inputRoot, ...relative.split('/'));
      if (fs.existsSync(absolute) && fs.statSync(absolute).isFile()) {
        enqueue(relative);
        found = true;
      }
    }
    if (!found) throw failure('MINIPROGRAM_REQUIRED_FILE_MISSING', `小程序页面或组件入口不存在：${base}`);
  };

  ['app.js', 'app.wxss', 'app.json', 'sitemap.json', 'project.config.json',
    'config/api.js', 'config/api.production.js'].forEach(enqueue);
  contract.miniProgramPages.forEach(enqueueBase);

  while (queue.length) {
    const relative = queue.shift();
    const absolute = path.join(inputRoot, ...relative.split('/'));
    const extension = path.extname(relative).toLowerCase();
    if (!textExtensions.has(extension) && extension !== '.wxs') continue;
    const source = fs.readFileSync(absolute, 'utf8');
    const references = [];
    if (extension === '.js' || extension === '.wxs') {
      for (const match of source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        references.push({ value: match[1], siblings: false });
      }
    }
    if (extension === '.json') {
      const json = readJson(absolute, 'MINIPROGRAM_DEPENDENCY_JSON_INVALID');
      for (const value of Object.values(json.usingComponents || {})) {
        references.push({ value, siblings: true });
      }
      const inspect = (value) => {
        if (Array.isArray(value)) value.forEach(inspect);
        else if (value && typeof value === 'object') Object.values(value).forEach(inspect);
        else if (typeof value === 'string' && /^(?:\.?\.?\/|\/)?assets\//.test(value)) {
          references.push({ value: value.startsWith('/') ? value : `/${value}`, siblings: false });
        }
      };
      inspect(json);
    }
    if (extension === '.wxml') {
      for (const match of source.matchAll(/<(?:import|include|wxs)\b[^>]*\bsrc=["']([^"'{}]+)["']/gi)) {
        references.push({ value: match[1], siblings: false });
      }
    }
    if (extension === '.wxss') {
      for (const match of source.matchAll(/@import\s+["']([^"']+)["']/gi)) {
        references.push({ value: match[1], siblings: false });
      }
    }
    for (const match of source.matchAll(/(?:["'(=:\s]|^)((?:\.\.\/|\.\/|\/)?assets\/[A-Za-z0-9_./-]+\.(?:png|jpe?g|gif|svg|webp|wxs))/gi)) {
      references.push({ value: match[1], siblings: false });
    }
    for (const reference of references) {
      for (const dependency of dependencyCandidates(
        inputRoot,
        relative,
        reference.value,
        reference.siblings
      )) enqueue(dependency);
    }
  }
  return reachable;
}

function pruneUnreachableFiles(outputRoot, contract) {
  const reachable = collectReachableFiles(outputRoot, contract);
  for (const relative of listFiles(outputRoot)) {
    if (reachable.has(relative)) continue;
    fs.rmSync(path.join(outputRoot, ...relative.split('/')));
  }
  const removeEmpty = (directory) => {
    for (const entry of fs.readdirSync(directory)) {
      const child = path.join(directory, entry);
      if (fs.statSync(child).isDirectory()) removeEmpty(child);
    }
    if (directory !== outputRoot && fs.readdirSync(directory).length === 0) fs.rmdirSync(directory);
  };
  removeEmpty(outputRoot);
  return reachable;
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function productionApiModule(apiBaseUrl) {
  return `'use strict';\n\n`
    + `const BASE_URL = ${JSON.stringify(apiBaseUrl)};\n\n`
    + `function getBaseUrl() { return BASE_URL; }\n`
    + `function buildUrl(requestPath) { return \`${'${BASE_URL}${requestPath}'}\`; }\n`
    + `function getRuntimeDiagnostics() {\n`
    + `  return { baseUrl: BASE_URL, source: 'production_sample_only', isLocal: false, isHttps: true, productionLocked: true, warning: '' };\n`
    + `}\n`
    + `function getConnectionHint() { return \`当前后端地址：${'${BASE_URL}'}（正式样票版）。\`; }\n`
    + `function isLocalBaseUrl() { return false; }\n`
    + `function isOfflineMode() { return false; }\n\n`
    + `module.exports = Object.freeze({\n`
    + `  mode: 'remote', buildChannel: 'production_sample_only', productMode: 'sample_only', productionLocked: true,\n`
    + `  defaultBaseUrl: BASE_URL, baseUrl: BASE_URL, getBaseUrl, buildUrl, getRuntimeDiagnostics, getConnectionHint,\n`
    + `  isLocalBaseUrl, isOfflineMode, companySearchPath: '/v1/companies/search',\n`
    + `  miniProgramCodePath: '/v1/wechat/miniprogram-code', timeout: 8000\n`
    + `});\n`;
}

function productionConfigModule(apiBaseUrl) {
  return `'use strict';\n\nmodule.exports = Object.freeze({\n`
    + `  baseUrl: ${JSON.stringify(apiBaseUrl)},\n`
    + `  offline: false,\n`
    + `  productionLocked: true,\n`
    + `  buildChannel: 'production_sample_only',\n`
    + `  productMode: 'sample_only'\n`
    + `});\n`;
}

function unavailableService(functionNames) {
  return `'use strict';\n\n`
    + `function unavailable() {\n`
    + `  const error = new Error('当前为免费样票版，该能力未开放');\n`
    + `  error.code = 'PRODUCT_SAMPLE_ONLY';\n`
    + `  return Promise.reject(error);\n`
    + `}\n\nmodule.exports = { ${functionNames.map((name) => `${name}: unavailable`).join(', ')} };\n`;
}

function paymentServiceModule() {
  return `'use strict';\n\nconst request = require('./request');\n`
    + `function getSubscription() { return request({ path: '/v1/subscription', method: 'GET' }); }\n`
    + `function unavailable() { const error = new Error('免费样票版不提供支付'); error.code = 'PRODUCT_SAMPLE_ONLY'; return Promise.reject(error); }\n`
    + `module.exports = { createSubscriptionOrder: unavailable, getPlans: unavailable, getSubscription, requestWechatPayment: unavailable, waitUntilPaid: unavailable };\n`;
}

function sampleSubscriptionServiceModule() {
  return `'use strict';\n\nconst request = require('./request');\n`
    + `function getSubscription() { return request({ path: '/v1/subscription', method: 'GET' }); }\n`
    + `module.exports = { getSubscription };\n`;
}

function accountServiceModule() {
  return `'use strict';\n\nconst DEVICE_KEY = 'invoice_device_id_v1';\n`
    + `function createDeviceId() { return \`device_${'${Date.now().toString(36)}'}_${'${Math.random().toString(36).slice(2, 10)}'}\`; }\n`
    + `function getDeviceId() { let value = wx.getStorageSync(DEVICE_KEY); if (!value) { value = createDeviceId(); wx.setStorageSync(DEVICE_KEY, value); } return value; }\n`
    + `function getLegacyAccountId() { return ''; }\n`
    + `module.exports = { getDeviceId, getLegacyAccountId };\n`;
}

function authServiceModule() {
  return [
    `'use strict';`,
    ``,
    `const apiConfig = require('../config/api');`,
    ``,
    `const SESSION_KEY = 'invoice_session_v1';`,
    `let loginPromise = null;`,
    ``,
    `function createBackendUnavailableError(error) {`,
    `  const networkError = new Error('无法连接正式后端。' + apiConfig.getConnectionHint());`,
    `  networkError.code = 'BACKEND_UNAVAILABLE';`,
    `  networkError.originalMessage = String(error && error.errMsg || '');`,
    `  return networkError;`,
    `}`,
    ``,
    `function wxLogin() {`,
    `  return new Promise((resolve, reject) => {`,
    `    wx.login({`,
    `      success: ({ code }) => resolve(code || ''),`,
    `      fail: (error) => reject(new Error(error.errMsg || '微信登录失败'))`,
    `    });`,
    `  });`,
    `}`,
    ``,
    `function postLogin(data) {`,
    `  return new Promise((resolve, reject) => {`,
    `    wx.request({`,
    `      url: apiConfig.buildUrl('/v1/auth/login'),`,
    `      method: 'POST',`,
    `      timeout: apiConfig.timeout,`,
    `      header: { 'Content-Type': 'application/json' },`,
    `      data,`,
    `      success(response) {`,
    `        if (response.statusCode < 200 || response.statusCode >= 300) {`,
    `          reject(new Error((response.data && response.data.message) || '登录失败'));`,
    `          return;`,
    `        }`,
    `        resolve(response.data);`,
    `      },`,
    `      fail: (error) => reject(createBackendUnavailableError(error))`,
    `    });`,
    `  });`,
    `}`,
    ``,
    `function getStoredSession() {`,
    `  const session = wx.getStorageSync(SESSION_KEY);`,
    `  if (!session || !session.token || Number(session.expiresAt) <= Date.now() + 30000) return null;`,
    `  return session;`,
    `}`,
    ``,
    `async function login() {`,
    `  const session = await postLogin({`,
    `    code: await wxLogin()`,
    `  });`,
    `  wx.setStorageSync(SESSION_KEY, session);`,
    `  return session;`,
    `}`,
    ``,
    `function ensureSession(forceRefresh = false) {`,
    `  if (!forceRefresh) {`,
    `    const stored = getStoredSession();`,
    `    if (stored) return Promise.resolve(stored);`,
    `  }`,
    `  if (!loginPromise) loginPromise = login().finally(() => { loginPromise = null; });`,
    `  return loginPromise;`,
    `}`,
    ``,
    `function clearSession() { wx.removeStorageSync(SESSION_KEY); }`,
    ``,
    `module.exports = { clearSession, ensureSession };`,
    ``
  ].join('\n');
}

function backendHealthServiceModule() {
  return [
    `'use strict';`,
    ``,
    `const apiConfig = require('../config/api');`,
    ``,
    `function checkHealth() {`,
    `  const baseUrl = apiConfig.getBaseUrl();`,
    `  return new Promise((resolve) => {`,
    `    wx.request({`,
    `      url: apiConfig.buildUrl('/health'),`,
    `      method: 'GET',`,
    `      timeout: 3000,`,
    `      success(response) {`,
    `        const data = response.data && typeof response.data === 'object' ? response.data : {};`,
    `        resolve({`,
    `          ...data,`,
    `          ok: response.statusCode >= 200 && response.statusCode < 300,`,
    `          baseUrl,`,
    `          statusCode: response.statusCode`,
    `        });`,
    `      },`,
    `      fail(error) { resolve({ ok: false, baseUrl, error: String(error && error.errMsg || '') }); }`,
    `    });`,
    `  });`,
    `}`,
    ``,
    `module.exports = { checkHealth };`,
    ``
  ].join('\n');
}

function backendConnectionServiceModule() {
  return [
    `'use strict';`,
    ``,
    `const apiConfig = require('../config/api');`,
    `const authService = require('./auth-service');`,
    `const backendHealthService = require('./backend-health-service');`,
    ``,
    `let connectionPromise = null;`,
    `let lastConnection = null;`,
    ``,
    `function buildResult(patch) {`,
    `  return { ok: false, baseUrl: apiConfig.getBaseUrl(), checkedAt: Date.now(), ...patch };`,
    `}`,
    ``,
    `async function connect(options = {}) {`,
    `  if (!options.force && lastConnection && lastConnection.ok && Date.now() - lastConnection.checkedAt < 5000) return lastConnection;`,
    `  if (connectionPromise) return connectionPromise;`,
    `  connectionPromise = (async () => {`,
    `    let health = null;`,
    `    try {`,
    `      health = await backendHealthService.checkHealth();`,
    `      if (!health.ok) {`,
    `        lastConnection = buildResult({ health, error: health.error || 'HTTP_' + (health.statusCode || 'UNAVAILABLE') });`,
    `        return lastConnection;`,
    `      }`,
    `      const session = await authService.ensureSession(Boolean(options.forceLogin));`,
    `      lastConnection = buildResult({ ok: true, baseUrl: health.baseUrl, health, session });`,
    `      return lastConnection;`,
    `    } catch (error) {`,
    `      lastConnection = buildResult({ health, error: error && (error.message || error.originalMessage) || 'LOGIN_FAILED' });`,
    `      return lastConnection;`,
    `    } finally {`,
    `      connectionPromise = null;`,
    `    }`,
    `  })();`,
    `  return connectionPromise;`,
    `}`,
    ``,
    `function clear() { lastConnection = null; }`,
    `function markUnavailable(error) {`,
    `  lastConnection = buildResult({ error: String(error && (error.errMsg || error.message) || 'BACKEND_UNAVAILABLE') });`,
    `}`,
    ``,
    `module.exports = { clear, connect, markUnavailable };`,
    ``
  ].join('\n');
}

function requestServiceModule() {
  return [
    `'use strict';`,
    ``,
    `const apiConfig = require('../config/api');`,
    `const authService = require('./auth-service');`,
    `const backendConnectionService = require('./backend-connection-service');`,
    `const { formatErrorMessage } = require('../utils/error-message');`,
    ``,
    `function createNetworkError(error) {`,
    `  const networkError = new Error(formatErrorMessage('BACKEND_UNAVAILABLE', '无法连接正式后端。' + apiConfig.getConnectionHint()));`,
    `  networkError.code = 'BACKEND_UNAVAILABLE';`,
    `  networkError.originalMessage = String(error && error.errMsg || '');`,
    `  return networkError;`,
    `}`,
    ``,
    `async function request(options, retried = false) {`,
    `  const connection = await backendConnectionService.connect({ force: retried, forceLogin: retried });`,
    `  if (!connection.ok) throw createNetworkError({ errMsg: connection.error || 'backend unavailable' });`,
    `  const session = connection.session || await authService.ensureSession(retried);`,
    `  return new Promise((resolve, reject) => {`,
    `    wx.request({`,
    `      ...options,`,
    `      url: apiConfig.buildUrl(options.path),`,
    `      timeout: options.timeout || apiConfig.timeout,`,
    `      header: {`,
    `        'Content-Type': 'application/json',`,
    `        Authorization: 'Bearer ' + session.token,`,
    `        ...(options.header || {})`,
    `      },`,
    `      success(response) {`,
    `        if (response.statusCode === 401 && !retried) {`,
    `          authService.clearSession();`,
    `          backendConnectionService.clear();`,
    `          request(options, true).then(resolve, reject);`,
    `          return;`,
    `        }`,
    `        if (response.statusCode < 200 || response.statusCode >= 300) {`,
    `          const code = response.data && response.data.code ? response.data.code : 'HTTP_' + response.statusCode;`,
    `          const rawMessage = response.data && response.data.message || '请求失败（' + response.statusCode + '）';`,
    `          const error = new Error(response.data && response.data.displayMessage || formatErrorMessage(code, rawMessage));`,
    `          error.code = code;`,
    `          error.rawMessage = rawMessage;`,
    `          error.statusCode = response.statusCode;`,
    `          reject(error);`,
    `          return;`,
    `        }`,
    `        resolve(response.data);`,
    `      },`,
    `      fail(error) { backendConnectionService.markUnavailable(error); reject(createNetworkError(error)); }`,
    `    });`,
    `  });`,
    `}`,
    ``,
    `module.exports = request;`,
    ``
  ].join('\n');
}

function productModeServiceModule() {
  return [
    `'use strict';`,
    ``,
    `function getProductMode() { return 'sample_only'; }`,
    `function isSampleOnly() { return true; }`,
    `function blockFullModePage() {`,
    `  wx.showModal({`,
    `    title: '当前版本未开放',`,
    `    content: '当前版本仅提供样票创建、核对和编辑。',`,
    `    showCancel: false,`,
    `    complete() { wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/daily/index' }) }); }`,
    `  });`,
    `  return true;`,
    `}`,
    ``,
    `module.exports = { blockFullModePage, getProductMode, isSampleOnly };`,
    ``
  ].join('\n');
}

function sampleErrorMessageModule() {
  const source = require(path.join(repositoryRoot, 'utils', 'error-message'));
  const disabledCode = /^(?:PAYMENT|QCC|ISSUER|ISSUE_JOB)/;
  const messages = Object.fromEntries(Object.entries(source.FRIENDLY_ERROR_MESSAGES || {})
    .filter(([code]) => !disabledCode.test(code)));
  return `'use strict';\n\n`
    + `const FRIENDLY_ERROR_MESSAGES = Object.freeze(${JSON.stringify(messages, null, 2)});\n\n`
    + `function normalizeErrorCode(code) { return String(code || '').trim() || 'UNKNOWN_ERROR'; }\n`
    + `function getFriendlyErrorText(code, defaultText) {\n`
    + `  return FRIENDLY_ERROR_MESSAGES[normalizeErrorCode(code)] || String(defaultText || '').trim() || FRIENDLY_ERROR_MESSAGES.UNKNOWN_ERROR;\n`
    + `}\n`
    + `function formatErrorMessage(code, defaultText) { return getFriendlyErrorText(code, defaultText); }\n\n`
    + `module.exports = { FRIENDLY_ERROR_MESSAGES, formatErrorMessage, getFriendlyErrorText, normalizeErrorCode };\n`;
}

function sampleTaxStandardConfigModule() {
  const source = require(path.join(repositoryRoot, 'utils', 'tax-standard-config'));
  const lifecycleField = /^(?:sourceBlueInvoiceId|blueInvoiceNumber|redConfirmationNo|buyerUsageConfirmed|buyerBooked|redInvoiceNumber|cancelConfirmationAllowed|reissueRequestId|redReason)$/;
  const sources = Object.fromEntries(Object.entries(source.taxStandardSources || {})
    .filter(([key]) => !/(?:red_letter|invoice_void)/i.test(key)));
  const fields = Object.fromEntries(Object.entries(source.invoiceFieldCatalog || {})
    .filter(([key, value]) => !lifecycleField.test(key)
      && (value.sourceIds || []).every((sourceId) => Object.hasOwn(sources, sourceId))));
  const scenarios = source.specialScenarioRegistry || {};
  const adjustments = source.invoiceAdjustmentDefinitions || {};
  return `'use strict';\n\n`
    + `const taxStandardSources = Object.freeze(${JSON.stringify(sources, null, 2)});\n`
    + `const invoiceFieldCatalog = Object.freeze(${JSON.stringify(fields, null, 2)});\n`
    + `const specialScenarioRegistry = Object.freeze(${JSON.stringify(scenarios, null, 2)});\n`
    + `const invoiceAdjustmentDefinitions = Object.freeze(${JSON.stringify(adjustments, null, 2)});\n`
    + `const invoiceLifecycleActionDefinitions = Object.freeze({});\n\n`
    + `function assertSourceIds(sourceIds, ownerKey) {\n`
    + `  (sourceIds || []).forEach((sourceId) => { if (!taxStandardSources[sourceId]) throw new Error(ownerKey + ' 引用了不存在的税务标准来源：' + sourceId); });\n`
    + `}\n`
    + `function getTaxStandardSnapshot() { return { sources: taxStandardSources, fieldCatalog: invoiceFieldCatalog, specialScenarios: specialScenarioRegistry, adjustments: invoiceAdjustmentDefinitions, lifecycleActions: invoiceLifecycleActionDefinitions }; }\n`
    + `function validateTaxStandardConfig() {\n`
    + `  Object.values(invoiceFieldCatalog).forEach((field) => assertSourceIds(field.sourceIds, field.key));\n`
    + `  Object.values(specialScenarioRegistry).forEach((scenario) => assertSourceIds(scenario.sourceIds, scenario.key));\n`
    + `  Object.values(invoiceAdjustmentDefinitions).forEach((definition) => assertSourceIds(definition.sourceIds, definition.key));\n`
    + `  return true;\n`
    + `}\n\n`
    + `module.exports = { invoiceAdjustmentDefinitions, invoiceFieldCatalog, invoiceLifecycleActionDefinitions, specialScenarioRegistry, taxStandardSources, assertSourceIds, getTaxStandardSnapshot, validateTaxStandardConfig };\n`;
}

function sampleDailyModule() {
  return [
    `const invoiceRequestService = require('../../services/invoice-request-service');`,
    `const sellerProfileService = require('../../services/seller-profile-service');`,
    `const invoiceMenuService = require('../../services/invoice-menu-service');`,
    `const onboardingService = require('../../services/onboarding-service');`,
    ``,
    `const MODULES = [`,
    `  { key: 'profile', title: '企业资料', desc: '销售方资料与样票权限', meta: '待加载', tone: 'teal', icon: '企', url: '/pages/company-settings/index?mode=settings' },`,
    `  { key: 'customers', title: '购方管理', desc: '购方资料、名称和税号', meta: '0 张', tone: 'indigo', icon: '客', url: '/pages/record/index' },`,
    `  { key: 'goods', title: '商品管理', desc: '项目库与税收分类', meta: '0 项', tone: 'green', icon: '品', url: '/pages/business/index' }`,
    `];`,
    `const QUICK_ACTIONS = [`,
    `  { key: 'manual', title: '手工填写', desc: '填写单张样票', url: '/pages/invoice/index?mode=manual' },`,
    `  { key: 'scan', title: '扫码填写', desc: '客户填写抬头', url: '/pages/scan/index' },`,
    `  { key: 'batch', title: '批量导入', desc: '批量创建样票', url: '/pages/batch/index?mode=import' }`,
    `];`,
    ``,
    `async function readOr(loader, defaultValue) { try { return await loader(); } catch (_) { return defaultValue; } }`,
    ``,
    `Page({`,
    `  data: {`,
    `    brandName: '趣创开票', companyName: '销售方资料未配置', taxNumber: '', taxpayerTypeText: '纳税人类型未配置',`,
    `    runningCount: 0, doneCount: 0, profileReady: false, sampleOnly: true, profileStatusText: '销售方资料待加载',`,
    `    onboardingStatus: 'agreements_required', onboardingStatusText: '请先查看并接受协议', quickActions: [], modules: MODULES`,
    `  },`,
    `  onShow() { this.loadWorkbench(); },`,
    `  async loadWorkbench() {`,
    `    const [profile, requestResult, menu, onboardingResult] = await Promise.all([`,
    `      readOr(() => sellerProfileService.getProfile(), {}),`,
    `      readOr(() => invoiceRequestService.listInvoiceRequests(), { requests: [] }),`,
    `      readOr(() => invoiceMenuService.getInvoiceMenu(), { categories: [] }),`,
    `      readOr(() => onboardingService.getOnboarding(), { onboarding: { status: 'agreements_required', allowedActions: {} } })`,
    `    ]);`,
    `    const onboarding = onboardingResult.onboarding || {};`,
    `    const allowed = onboarding.allowedActions || {};`,
    `    const verified = profile.sellerVerification && profile.sellerVerification.status === 'approved';`,
    `    const requests = requestResult.requests || [];`,
    `    const waiting = requests.filter((item) => ['rejected', 'needs_customer_info'].includes(item.status));`,
    `    const itemCount = (menu.categories || []).reduce((total, category) => total + (category.items || []).length, 0);`,
    `    const statusText = ({ agreements_required: '待签协议', profile_required: '待提交主体', subject_pending: '主体审核中', subject_rejected: '主体已退回', sample_enabled: '主体已核验', suspended: '服务已暂停' })[onboarding.status] || '状态待核验';`,
    `    const statusDetail = ({ agreements_required: '请先接受当前服务协议和隐私政策', profile_required: '请提交销售方主体资料和证明材料', subject_pending: '可保存手工单张未核验样票', subject_rejected: '请按审核意见修正主体资料', sample_enabled: '样票入口已按权限开放', suspended: '当前仅可查看已有资料和样票' })[onboarding.status] || '请检查企业资料状态';`,
    `    this.setData({`,
    `      companyName: profile.companyName || '销售方资料未配置', taxNumber: profile.taxNumber || '',`,
    `      taxpayerTypeText: profile.taxpayerType === 'general' ? '一般纳税人' : profile.taxpayerType === 'small_scale' ? '小规模纳税人' : '纳税人类型未配置',`,
    `      profileReady: verified, profileStatusText: statusText, onboardingStatus: onboarding.status || 'agreements_required', onboardingStatusText: statusDetail,`,
    `      runningCount: waiting.length, doneCount: requests.length,`,
    `      quickActions: QUICK_ACTIONS.filter((item) => ({ manual: allowed.createManualSample, scan: allowed.createScanSample, batch: allowed.createBatchSample })[item.key]),`,
    `      modules: MODULES.filter((item) => onboarding.status === 'sample_enabled' || item.key === 'profile' || (['subject_pending', 'subject_rejected'].includes(onboarding.status) && item.key === 'customers')).map((item) => ({ ...item, meta: item.key === 'profile' ? (verified ? '已核验' : '待处理') : item.key === 'customers' ? requests.length + ' 张样票' : itemCount + ' 项' }))`,
    `    });`,
    `  },`,
    `  openModule(event) { const url = event.currentTarget.dataset.url; if (url) wx.navigateTo({ url }); }`,
    `});`,
    ``
  ].join('\n');
}

function sampleTodoModule() {
  return [
    `const invoiceRequestService = require('../../services/invoice-request-service');`,
    `const sellerProfileService = require('../../services/seller-profile-service');`,
    `const { displayCustomerName, displaySourceChannel } = require('../../utils/display-format');`,
    ``,
    `function statusText(status) { return ({ draft: '样票草稿', pending: '待核对', claimed: '已受理', reviewing: '核对中', rejected: '已退回', cancelled: '已作废', needs_customer_info: '需补资料' })[status] || '样票记录'; }`,
    `function decorate(request) {`,
    `  const returned = ['rejected', 'needs_customer_info'].includes(request.status);`,
    `  return { id: request.id, requestNo: request.requestNo, company: displayCustomerName(request.buyer && request.buyer.companyName), type: displaySourceChannel(request.sourceChannel), reason: request.rejectionReason || request.manualActionRequired || request.nextActionDetail || '等待处理', time: String(request.updatedAt || request.createdAt || '').slice(0, 16).replace('T', ' '), status: statusText(request.status), rawStatus: request.status, group: returned || request.status === 'cancelled' ? 'done' : 'pending', tone: returned ? 'warn' : 'todo' };`,
    `}`,
    `function decorateChange(item) { return { id: item.id, requestNo: '企业身份变更', company: '销售方资料', type: '身份变更申请', reason: item.status === 'rejected' ? (item.rejectReason || '已退回') : (item.reason || '等待审核'), time: String(item.updatedAt || item.createdAt || '').slice(0, 16).replace('T', ' '), status: ({ pending: '待审核', approved: '已通过', rejected: '已退回' })[item.status] || item.status, rawStatus: item.status, group: item.status === 'pending' ? 'pending' : 'done', tone: item.status === 'rejected' ? 'warn' : (item.status === 'approved' ? 'ok' : 'todo') }; }`,
    ``,
    `Page({`,
    `  data: { sampleOnly: true, activeTab: 'pending', loading: false, allTasks: [], tasks: [], stats: [{ label: '待处理', value: 0 }, { label: '需补资料', value: 0 }, { label: '样票异常', value: 0 }] },`,
    `  onShow() { this.loadTasks(); },`,
    `  changeTab(event) { this.setData({ activeTab: event.currentTarget.dataset.key }, () => this.filterTasks()); },`,
    `  async loadTasks() {`,
    `    if (this.data.loading) return; this.setData({ loading: true });`,
    `    try { const [result, changes] = await Promise.all([invoiceRequestService.listInvoiceRequests(), sellerProfileService.listChangeRequests().catch(() => ({ requests: [] }))]); this.setData({ allTasks: [...(changes.requests || []).map(decorateChange), ...(result.requests || []).map(decorate)] }, () => this.filterTasks()); }`,
    `    catch (error) { wx.showToast({ title: error.message || '待办加载失败', icon: 'none' }); }`,
    `    finally { this.setData({ loading: false }); }`,
    `  },`,
    `  filterTasks() { const all = this.data.allTasks || []; const tab = this.data.activeTab; const tasks = all.filter((item) => tab === 'all' || (tab === 'returned' ? item.rawStatus === 'rejected' : item.group === 'pending')); this.setData({ tasks, stats: [{ label: '待处理', value: all.filter((item) => item.group === 'pending').length }, { label: '需补资料', value: all.filter((item) => item.rawStatus === 'needs_customer_info').length }, { label: '样票异常', value: all.filter((item) => item.rawStatus === 'rejected').length }] }); },`,
    `  openTask(event) { const task = this.data.allTasks.find((item) => item.id === event.currentTarget.dataset.id); if (task) wx.showModal({ title: task.requestNo || '样票待办', content: task.company + '\\n' + task.status + ' · ' + task.type + '\\n' + task.reason, showCancel: false }); }`,
    `});`,
    ``
  ].join('\n');
}

function sampleRecordModule() {
  return [
    `const invoiceRequestService = require('../../services/invoice-request-service');`,
    `const { displayCustomerName, displaySourceChannel } = require('../../utils/display-format');`,
    ``,
    `function statusText(status) { return ({ draft: '样票草稿', pending: '样票已保存', claimed: '样票核对中', reviewing: '样票核对中', rejected: '已退回', cancelled: '已作废', needs_customer_info: '待补资料' })[status] || '样票记录'; }`,
    `function decorate(item) { const returned = ['rejected', 'needs_customer_info'].includes(item.status); return { ...item, group: returned ? 'rejected' : 'submitted', statusText: statusText(item.status), buyerName: displayCustomerName(item.buyer && item.buyer.companyName), sourceText: displaySourceChannel(item.sourceChannel), amountText: item.totalAmount == null ? '-' : '¥' + item.totalAmount, createdText: String(item.createdAt || item.updatedAt || '').slice(0, 16).replace('T', ' ') }; }`,
    `function buildSummary(requests) { const customers = new Set(requests.map((item) => item.buyerName).filter(Boolean)); return [{ label: '客户/抬头', value: customers.size || requests.length }, { label: '样票记录', value: requests.filter((item) => item.group === 'submitted').length }, { label: '待补资料', value: requests.filter((item) => item.group === 'rejected').length }, { label: '样票总数', value: requests.length }]; }`,
    ``,
    `Page({`,
    `  data: { sampleOnly: true, tabs: [{ key: 'submitted', label: '样票记录' }, { key: 'rejected', label: '补退回' }], activeTab: 'submitted', loading: false, requests: [], visibleRequests: [], summaryCards: buildSummary([]) },`,
    `  onShow() { this.loadRequests(); },`,
    `  goBack() { wx.navigateBack({ fail: () => wx.navigateTo({ url: '/pages/business/index' }) }); },`,
    `  changeTab(event) { this.setData({ activeTab: event.currentTarget.dataset.key }, () => this.filterRequests()); },`,
    `  openBatchUpload() { wx.navigateTo({ url: '/pages/batch/index' }); },`,
    `  async loadRequests() { if (this.data.loading) return; this.setData({ loading: true }); try { const result = await invoiceRequestService.listInvoiceRequests(); const requests = (result.requests || []).map(decorate); this.setData({ requests, summaryCards: buildSummary(requests) }, () => this.filterRequests()); } catch (error) { wx.showToast({ title: error.message || '记录加载失败', icon: 'none' }); } finally { this.setData({ loading: false }); } },`,
    `  filterRequests() { this.setData({ visibleRequests: this.data.requests.filter((item) => item.group === this.data.activeTab) }); },`,
    `  openRequest(event) { const item = this.data.requests.find((entry) => entry.id === event.currentTarget.dataset.id); if (item) wx.showModal({ title: item.requestNo || '样票记录', content: item.buyerName + '\\n' + item.statusText + ' · ' + item.sourceText + ' · ' + item.amountText + '\\n' + (item.rejectionReason || '可到样票填写页查看详情和继续编辑。'), showCancel: false }); }`,
    `});`,
    ``
  ].join('\n');
}

function sampleRequestTimelineModule() {
  return [
    `function auditTime(request, actions) {`,
    `  const list = request && (request.auditTrail || request.auditEvents) || [];`,
    `  const hit = [...list].reverse().find((item) => actions.includes(item.action || item.type));`,
    `  return hit && (hit.createdAt || hit.at) || '';`,
    `}`,
    `function buildRequestTimeline(request) {`,
    `  if (!request) return [];`,
    `  const createdAt = request.createdAt || '';`,
    `  const updatedAt = request.updatedAt || createdAt;`,
    `  const revised = Number(request.revision || request.sampleSnapshot && request.sampleSnapshot.revision || 1) > 1;`,
    `  return [`,
    `    { key: 'created', label: '样票已创建', desc: '已冻结本次字段快照', time: auditTime(request, ['created', 'sample_created']) || createdAt, done: true },`,
    `    { key: 'saved', label: revised ? '样票已修订' : '样票已保存', desc: revised ? '已生成新的修订版本和快照哈希' : '可继续查看和编辑', time: updatedAt, done: true },`,
    `    { key: 'review', label: request.sellerVerification && request.sellerVerification.status === 'pending' ? '主体待核验' : '主体状态已记录', desc: request.sellerVerification && request.sellerVerification.status === 'pending' ? '当前样票带主体未核验标识' : '样票使用当前审核档案', time: '', done: true }`,
    `  ];`,
    `}`,
    `function requestTrustText(request) { if (!request) return ''; return request.sellerVerification && request.sellerVerification.status === 'pending' ? '销售方主体尚未核验，本样票不可查验或用于报销。' : '当前为免费样票版，可保存和修订样票，不会提交税务机关。'; }`,
    `module.exports = { buildRequestTimeline, requestTrustText };`,
    ``
  ].join('\n');
}

function sampleMeModule() {
  return [
    `const sellerProfileService = require('../../services/seller-profile-service');`,
    `const invoiceRequestService = require('../../services/invoice-request-service');`,
    `const sampleSubscriptionService = require('../../services/sample-subscription-service');`,
    ``,
    `Page({`,
    `  data: { institutionAccount: '趣创开票', taxNumber: '', sellerProfileReady: false, sampleOnly: true, sampleDraftQuota: { limit: 100, used: 0, remaining: 100, resetAt: '' }, requestCount: 0, sampleCount: 0, pendingCount: 0, riskCount: 0, profileStatusText: '主体资料待核验' },`,
    `  onShow() { this.loadAccount(); },`,
    `  async loadAccount() {`,
    `    const profile = await sellerProfileService.getProfile();`,
    `    let requests = { requests: [] }; let subscription = null;`,
    `    try { [requests, subscription] = await Promise.all([invoiceRequestService.listInvoiceRequestsRemote(), sampleSubscriptionService.getSubscription()]); } catch (_) { requests = requests || { requests: [] }; }`,
    `    const items = requests.requests || [];`,
    `    this.setData({ institutionAccount: profile.companyName || '趣创开票', taxNumber: profile.taxNumber || '', sellerProfileReady: profile.sellerProfileReady === true, profileStatusText: profile.sellerProfileReady === true ? '已就绪' : '需补齐', requestCount: items.length, sampleCount: items.filter((item) => item.sampleSnapshot).length, pendingCount: items.filter((item) => ['pending', 'claimed', 'reviewing'].includes(item.status)).length, riskCount: items.filter((item) => ['needs_customer_info', 'rejected', 'cancelled'].includes(item.status)).length, sampleDraftQuota: subscription && (subscription.sampleDraftQuota || subscription.subscription && subscription.subscription.sampleDraftQuota) || this.data.sampleDraftQuota });`,
    `  },`,
    `  openManual() { wx.navigateTo({ url: '/pages/invoice/index?mode=manual' }); },`,
    `  openRecords() { wx.navigateTo({ url: '/pages/record/index' }); },`,
    `  openCompanySettings() { wx.navigateTo({ url: '/pages/company-settings/index' }); },`,
    `  openBusiness() { wx.navigateTo({ url: '/pages/business/index' }); }`,
    `});`,
    ``
  ].join('\n');
}

function replaceRequired(source, searchValue, replacement, label) {
  const count = source.split(searchValue).length - 1;
  if (!count) throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', `未找到待移除的 ${label}`);
  return source.split(searchValue).join(replacement);
}

function transformProductionSources(outputRoot) {
  const transform = (relativePath, callback) => {
    const filePath = path.join(outputRoot, ...relativePath.split('/'));
    const source = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
    fs.writeFileSync(filePath, callback(source), 'utf8');
  };
  transform('services/batch-service.js', (source) => replaceRequired(
    source.replaceAll('无法连接本地后端', '无法连接正式后端'),
    `  if (apiConfig.isOfflineMode() || session.offline) throw createNetworkError({ errMsg: 'offline mode' });\n`,
    '',
    '批量导入离线分支'
  ));
  transform('services/invoice-menu-service.js', (source) => replaceRequired(
    source,
    `  if (apiConfig.isOfflineMode() || session.offline) throw new Error('无法连接本地后端');\n`,
    '',
    '商品导入离线分支'
  ));
  transform('services/miniprogram-code-service.js', (source) => replaceRequired(
    source,
    `  if (apiConfig.mode === 'demo' || apiConfig.isOfflineMode()) {\n    return Promise.reject(new Error('当前为本地演示模式，请点击“预览购方填写”测试流程；生成真实小程序码需配置 AppID 和后端接口。'));\n  }\n\n`,
    '',
    '小程序码演示分支'
  ));
  transform('utils/error-message.js', (source) => source.replaceAll(
    '本地后端没有连接成功，请先启动趣创开票后端或运行本地启动脚本，等待后端就绪后重试。',
    '正式服务暂时无法连接，请稍后重试；持续失败请联系平台支持。'
  ));
  transform('services/invoice-ocr-service.js', (source) => source.replaceAll('无法连接本地后端', '无法连接正式后端'));
  transform('pages/invoice/company-search-controller.js', (source) => source
    .replace(`    fallback: '本地兜底企业库',\n`, '')
    .replace(`    demo: '企业资料库',\n`, '')
    .replace(`    'qcc-demo': '企业查询服务'\n`, `    qcc: '企查查'\n`)
    .replace(`    qcc: '企查查',\n    qcc: '企查查'\n`, `    qcc: '企查查'\n`));
}

function removeFunctionAndExport(source, functionName) {
  const functionPattern = new RegExp(`\\n(?:async )?function ${functionName}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}\\n`);
  const withoutFunction = source.replace(functionPattern, '\n');
  if (withoutFunction === source) {
    throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', `未找到待移除函数：${functionName}`);
  }
  return withoutFunction.replace(new RegExp(`^\\s*${functionName},?\\r?\\n`, 'm'), '');
}

function replaceFunction(source, functionName, replacement) {
  const functionPattern = new RegExp(`\\n(?:async )?function ${functionName}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}\\n`);
  const result = source.replace(functionPattern, `\n${replacement.trim()}\n`);
  if (result === source) {
    throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', `未找到待替换函数：${functionName}`);
  }
  return result;
}

function replaceObjectMethod(source, methodName, replacement = '') {
  const methodPattern = new RegExp(`\\n  (?:async )?${methodName}\\([^\\n]*\\) \\{[\\s\\S]*?\\n  \\},?`);
  const result = source.replace(methodPattern, replacement ? `\n${replacement.trim()},` : '');
  if (result === source) {
    throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', `未找到待替换的对象方法：${methodName}`);
  }
  return result;
}

function removeViewBlock(source, marker, label) {
  const markerIndex = source.indexOf(marker);
  if (markerIndex < 0) throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', `未找到待移除界面：${label}`);
  const start = source.lastIndexOf('<view', markerIndex);
  if (start < 0) throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', `无法定位待移除界面：${label}`);
  const tags = /<\/?view\b[^>]*>/g;
  tags.lastIndex = start;
  let depth = 0;
  let match;
  while ((match = tags.exec(source))) {
    depth += match[0].startsWith('</') ? -1 : 1;
    if (depth === 0) {
      let end = tags.lastIndex;
      while (source[end] === '\r' || source[end] === '\n') end += 1;
      return `${source.slice(0, start)}${source.slice(end)}`;
    }
  }
  throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', `待移除界面未闭合：${label}`);
}

function stripCssRule(source, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return source.replace(new RegExp(`\\n${escaped}[^\\{]*\\{[^}]*\\}\\r?\\n`, 'g'), '\n');
}

function stripFormalInvoiceFileAccess(source) {
  let result = replaceFunction(source, 'listInvoiceRequestFiles', `
function listInvoiceRequestFiles() {
  return Promise.resolve({ files: [] });
}`);
  result = replaceFunction(result, 'downloadInvoiceFile', `
function downloadInvoiceFile() {
  const error = new Error('免费样票版不提供正式发票文件');
  error.code = 'PRODUCT_SAMPLE_ONLY';
  return Promise.reject(error);
}`);
  return result;
}

function stripSampleRequestService(source) {
  return removeFunctionAndExport(
    removeFunctionAndExport(
      removeFunctionAndExport(source, 'createRedLetterRequest'),
      'listInvoiceRequestFiles'
    ),
    'downloadInvoiceFile'
  );
}

function stripFullModePageReferences(source, kind) {
  if (kind === 'daily') {
    return source.split(/\r?\n/)
      .filter((line) => !/\{ key: '(inventory|reporting|red)'/.test(line))
      .join('\n');
  }
  if (kind === 'me') {
    const paymentStart = source.indexOf('\n  async buyPlan(event)');
    const manualStart = source.indexOf('\n  openManual()');
    if (paymentStart < 0 || manualStart < paymentStart) {
      throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', '无法移除“我的”页面支付入口');
    }
    let result = `${source.slice(0, paymentStart)}${source.slice(manualStart)}`;
    const start = result.indexOf('\n  openInventory()');
    const end = result.lastIndexOf('\n});');
    if (start < 0 || end < start) {
      throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', '无法移除“我的”页面 full-only 跳转');
    }
    return `${result.slice(0, start)}${result.slice(end)}`;
  }
  return source;
}

function stripMeFullModeJavascript(source) {
  let result = source.replace(
    "const paymentService = require('../../services/payment-service');",
    "const sampleSubscriptionService = require('../../services/sample-subscription-service');"
  );
  const loadStart = result.indexOf('\n  async loadAccount()');
  const buyStart = result.indexOf('\n  async buyPlan(event)');
  if (loadStart < 0 || buyStart < loadStart) {
    throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', '无法定位“我的”页面套餐与账户加载代码');
  }
  const loadAccount = `
  async loadAccount() {
    const profile = await sellerProfileService.getProfile();
    let requests = { requests: [] };
    let subscription = null;
    try {
      [requests, subscription] = await Promise.all([
        invoiceRequestService.listInvoiceRequestsRemote(),
        sampleSubscriptionService.getSubscription()
      ]);
    } catch (_) {
      requests = requests || { requests: [] };
    }
    const items = requests.requests || [];
    this.setData({
      institutionAccount: profile.companyName || '趣创开票',
      taxNumber: profile.taxNumber || '',
      sellerProfileReady: profile.sellerProfileReady === true,
      sampleOnly: true,
      profileStatusText: profile.sellerProfileReady === true ? '已就绪' : '需补齐',
      requestCount: items.length,
      issuedCount: items.filter((item) => item.sampleSnapshot).length,
      pendingCount: items.filter((item) => ['pending', 'claimed', 'reviewing', 'ready_to_issue'].includes(item.status)).length,
      riskCount: items.filter((item) => ['needs_customer_info', 'rejected', 'issue_failed', 'cancelled'].includes(item.status)).length,
      plansAvailable: false,
      plansUnavailableReason: '免费样票版不提供套餐购买',
      plans: [],
      subscription: subscription && subscription.subscription || null,
      sampleDraftQuota: subscription && (
        subscription.sampleDraftQuota
        || (subscription.subscription && subscription.subscription.sampleDraftQuota)
      ) || this.data.sampleDraftQuota
    });
  },
`;
  result = `${result.slice(0, loadStart)}${loadAccount}${result.slice(buyStart)}`;
  return stripFullModePageReferences(result, 'me');
}

function stripDailyFullModeJavascript(source) {
  let result = source
    .replace("const inventoryService = require('../../services/invoice-inventory-service');\n", '')
    .replace("const taxReportingService = require('../../services/tax-reporting-service');\n", '');
  result = stripFullModePageReferences(result, 'daily');
  result = result.replace(
    /sampleOnly \? Promise\.resolve\(\{ operations: \[\] \}\) : safeLoad\(\(\) => inventoryService\.listInventory\(\), \{ operations: \[\] \}\)/g,
    'Promise.resolve({ operations: [] })'
  );
  result = result.replace(
    /sampleOnly \? Promise\.resolve\(\{ records: \[\] \}\) : safeLoad\(\(\) => taxReportingService\.listTaxReporting\(\), \{ records: \[\] \}\)/g,
    'Promise.resolve({ records: [] })'
  );
  if (/inventoryService|taxReportingService|pages\/(?:inventory|tax-reporting|red-letter)/.test(result)) {
    throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', '首页仍包含 full 模式库存、申报或红冲依赖');
  }
  return result;
}

function stripMeFullModeMarkup(source) {
  const paidStart = source.indexOf('  <view wx:else class="section subscription-section">');
  const commonStart = source.indexOf('  <view class="section">\n    <view class="section-title">常用操作');
  if (paidStart < 0 || commonStart < paidStart) {
    throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', '无法移除套餐购买界面');
  }
  let result = `${source.slice(0, paidStart)}${source.slice(commonStart)}`;
  const fullStart = result.indexOf('  <view wx:if="{{!sampleOnly}}" class="section">');
  if (fullStart >= 0) {
    const pageEnd = result.lastIndexOf('\n</view>');
    if (pageEnd < fullStart) throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', '无法移除 full-only 运营界面');
    result = `${result.slice(0, fullStart)}${result.slice(pageEnd)}`;
  }
  return result;
}

function stripInvoiceIndexJavascript(source) {
  let result = source
    .replace(/const \{ ocrMethods \} = require\('\.\/ocr-controller'\);\r?\n/, '')
    .replace(/\n    ocrLoading: false,[\s\S]*?\n    totalAmount:/, '\n    totalAmount:')
    .replace(/\n    \/\/[^\n]*OCR[^\n]*\n    ocrEnabled:[\s\S]*?\n    missingFields:/, '\n    missingFields:')
    .replace(/\n  \.\.\.ocrMethods,\r?\n/, '\n')
    .replace(/\n      const providerCapabilities = onboardingResult\.onboarding\?\.providerCapabilities \|\| \{\};\n      const ocrEnabled = providerCapabilities\.licenseOcr\?\.enabled === true\n        \|\| providerCapabilities\.invoiceOcr\?\.enabled === true;\n/, '\n')
    .replace(/^\s*ocrEnabled(?:\s*:\s*false)?,\r?\n/gm, '')
    .replace(/^\s*(?:requestDetailFiles|requestDetailLoading|downloadingFileId):[^\n]*\r?\n/gm, '')
    .replaceAll('ocrMissingModalVisible', 'missingFieldsModalVisible');
  if (/\bocr(?:Methods|Enabled|Loading|Draft|Editor|Missing|Result)\b|ocr-controller/i.test(result)) {
    throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', '样票填写页仍包含图片识别运行代码');
  }
  return result;
}

function stripCompanySettingsJavascript(source) {
  let result = source
    .replace(/const licenseOcrService = require\('\.\.\/\.\.\/services\/license-ocr-service'\);\r?\n/, '')
    .replace(/^\s*ocrLoading: false,\r?\n/gm, '');
  result = replaceObjectMethod(result, 'recognizeLicense');
  if (/licenseOcr|\bocrLoading\b/i.test(result)) {
    throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', '企业资料页仍包含图片识别运行代码');
  }
  return result;
}

function stripInvoiceMarkup(source) {
  let result = source;
  for (const [marker, label] of [
    ['wx:if="{{ocrEnabled}}"', '购买方识别工具'],
    ['wx:if="{{ocrEditorVisible}}"', '识别结果编辑器'],
    ['wx:if="{{ocrMissingModalVisible}}"', '识别结果提示'],
    ['wx:if="{{!sampleOnly && requestDetail.status === \'issue_failed\'}}"', '失败状态'],
    ['wx:if="{{!sampleOnly && requestDetail.manualActionRequired}}"', '人工执行状态'],
    ['wx:if="{{!sampleOnly && requestDetail.status === \'issued\'}}"', '完成状态'],
    ['wx:if="{{!sampleOnly && requestDetail.postIssueActionRequired}}"', '完成后动作'],
    ['wx:if="{{!sampleOnly && requestDetail.formalInvoiceUrl && !requestDetailFiles.length}}"', '文件地址'],
    ['wx:if="{{!sampleOnly}}" class="request-file-section"', '文件下载区']
  ]) result = removeViewBlock(result, marker, label);
  result = result.replace(/\{\{sampleOnly \? '([^']*)' : '[^']*'\}\}/g, (_, text) => text);
  if (/\bOCR\b|\bocr[A-Z]|formalInvoice|downloadFormal|issue_failed|status === 'issued'/i.test(result)) {
    throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', '样票填写页标记仍包含未开放能力');
  }
  return result;
}

function stripInvoiceStyles(source) {
  let result = source;
  const recognitionStart = result.lastIndexOf('/*', result.indexOf('.invoice-ocr-button'));
  const recognitionEnd = result.indexOf('.type-badge', recognitionStart);
  if (recognitionStart < 0 || recognitionEnd < 0) {
    throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', '无法定位图片识别样式区');
  }
  result = `${result.slice(0, recognitionStart)}${result.slice(recognitionEnd)}`;
  for (const selector of [
    '.client-message.type-issued',
    '.request-detail-success',
    '.request-file-section',
    '.request-file-item',
    '.request-file-copy',
    '.request-file-name',
    '.request-file-meta',
    '.request-file-note',
    '.request-file-download',
    '.request-file-download::after',
    '.request-file-empty'
  ]) result = stripCssRule(result, selector);
  return result;
}

function stripRequestDetailController(source) {
  let result = source.replace(/const productModeService = require\('\.\.\/\.\.\/services\/product-mode-service'\);\r?\n/, '');
  result = replaceObjectMethod(result, 'openRequestDetail', `
  async openRequestDetail(event) {
    const requestId = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.requestId
      : '';
    let requestDetail = requestId
      ? this.data.recentInvoiceRequests.find((item) => item.id === requestId)
      : this.data.lastInvoiceRequest;
    if (!requestDetail && requestId) {
      try {
        const result = await invoiceRequestService.listInvoiceRequests();
        requestDetail = (result.requests || []).find((item) => item.id === requestId);
        this.setData({ recentInvoiceRequests: result.requests || [] });
      } catch (error) {
        wx.showToast({ title: error.message || '样票加载失败', icon: 'none' });
        return;
      }
    }
    if (!requestDetail) return;
    this.setData({ requestDetailVisible: true, requestDetail: this.decorateClientRequest(requestDetail) }, () => this.refreshRequestTimeline());
    this.startRequestDetailPolling();
  }`);
  result = replaceObjectMethod(result, 'loadRequestDetailFiles');
  result = replaceObjectMethod(result, 'downloadFormalInvoiceFile');
  result = replaceObjectMethod(result, 'decorateClientRequest', `
  decorateClientRequest(request) {
    if (!request) return request;
    const pendingSeller = request.sellerVerification && request.sellerVerification.status === 'pending';
    return {
      ...request,
      samplePreview: this.buildRequestSamplePreview(request),
      displayBuyerName: displayCustomerName(request.buyer && request.buyer.companyName),
      sourceText: displaySourceChannel(request.sourceChannel),
      nextAction: 'sample',
      nextActionLabel: pendingSeller ? '主体待核验，样票可编辑' : '样票已保存',
      nextActionDetail: pendingSeller
        ? '销售方资料来自待审核主体申请；下次保存会使用当时有效的主体档案。'
        : '当前记录仅用于样票查看和编辑。',
      canSupplement: Boolean(request.canSupplement),
      executionSummary: null
    };
  }`);
  result = replaceObjectMethod(result, 'refreshRequestTimeline', `
  refreshRequestTimeline() {
    this.setData({
      requestTimeline: buildRequestTimeline(this.data.requestDetail),
      requestDetailTrustText: requestTrustText(this.data.requestDetail)
    });
  }`);
  result = result
    .replace(/^\s*(?:requestDetailFiles|requestDetailLoading|downloadingFileId):[^\n]*\r?\n/gm, '')
    .replace(/backendConnected: true,\s*\n\s*backendError: ''/, "backendConnected: false,\n          backendError: error.message || '服务暂不可用'");
  if (/formalInvoice|downloadFormal|listInvoiceRequestFiles|issue_failed|status === 'issued'|ready_to_issue/.test(result)) {
    throw failure('MINIPROGRAM_TRANSFORM_CONTRACT_CHANGED', '样票详情仍包含未开放生命周期代码');
  }
  return result;
}

function stripPreviewSubmitController(source) {
  let result = source.replaceAll('ocrMissingModalVisible', 'missingFieldsModalVisible');
  result = replaceObjectMethod(result, 'confirmIssue', `
  confirmIssue() {
    if (this.data.preSubmitBlockingCount > 0) {
      wx.showToast({ title: '请先处理红色阻断项', icon: 'none' });
      return;
    }
    if (this.data.preSubmitCustomerAckRequiredCount > 0 && !this.data.warningAcknowledged) {
      wx.showToast({ title: '请先确认经营事实', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '确认保存样票',
      content: '请确认购买方、商品服务和金额无误。本次仅保存可继续编辑的样票。',
      confirmText: '保存样票',
      success: async ({ confirm }) => {
        if (!confirm) return;
        wx.showLoading({ title: '正在保存' });
        try {
          const attachmentIds = this.data.attachments.map((item) => item.id);
          const result = this.data.editingRequestId
            ? await invoiceRequestService.submitEditedInvoiceRequest(this.data.editingRequestId, this.data.preview, this.data.previewQuality.warnings, attachmentIds)
            : await invoiceRequestService.createInvoiceRequest(this.data.preview, this.data.previewQuality.warnings, attachmentIds);
          const request = this.decorateClientRequest(result.request);
          this.setData({ previewVisible: false, editingRequestId: '', lastInvoiceRequest: request, recentInvoiceRequests: [request].concat((this.data.recentInvoiceRequests || []).filter((item) => item.id !== request.id)) }, () => {
            wx.showModal({ title: '样票已保存', content: '样票编号：' + request.requestNo + '\\n当前状态：' + request.statusLabel + '\\n\\n可立即回看和继续编辑。', cancelText: '稍后', confirmText: '查看样票', success: ({ confirm: viewSample }) => { if (viewSample) this.openRequestDetail({ currentTarget: { dataset: { requestId: request.id } } }); } });
          });
        } catch (error) {
          wx.showModal({ title: '保存失败', content: error.message || '请检查服务后重试', showCancel: false });
        } finally {
          wx.hideLoading();
        }
      }
    });
  }`);
  return result;
}

function stripSampleMarkup(source, kind) {
  let result = source.replace(/\{\{sampleOnly \? '([^']*)' : '[^']*'\}\}/g, (_, text) => text);
  if (kind === 'todo') result = removeViewBlock(result, 'wx:if="{{!sampleOnly}}"', '失败状态筛选');
  if (kind === 'record') {
    result = removeViewBlock(result, 'wx:if="{{!sampleOnly && item.formalInvoiceNumber}}"', '票号显示');
    result = result.replaceAll('issueFailureReason || ', '');
  }
  if (kind === 'me') {
    result = result
      .replaceAll('{{issuedCount}}', '{{sampleCount}}')
      .replaceAll('；正式提交与支付已关闭', '')
      .replaceAll('资料待补齐 · 请到中控台维护', '资料待补齐 · 请在企业资料页完善');
  }
  return result;
}

function applyProductionOverlays(outputRoot, apiBaseUrl) {
  const write = (relativePath, content) => {
    const filePath = path.join(outputRoot, ...relativePath.split('/'));
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf8');
  };
  const read = (relativePath) => fs.readFileSync(path.join(outputRoot, ...relativePath.split('/')), 'utf8');

  transformProductionSources(outputRoot);
  fs.mkdirSync(path.join(outputRoot, 'config'), { recursive: true });
  write('config/api.js', productionApiModule(apiBaseUrl));
  write('config/api.production.js', productionConfigModule(apiBaseUrl));
  write('services/account-service.js', accountServiceModule());
  write('services/sample-subscription-service.js', sampleSubscriptionServiceModule());
  write('services/auth-service.js', authServiceModule());
  write('services/backend-health-service.js', backendHealthServiceModule());
  write('services/backend-connection-service.js', backendConnectionServiceModule());
  write('services/request.js', requestServiceModule());
  write('services/product-mode-service.js', productModeServiceModule());
  write('services/invoice-request-service.js', stripSampleRequestService(read('services/invoice-request-service.js')));
  write('utils/error-message.js', sampleErrorMessageModule());
  write('utils/tax-standard-config.js', sampleTaxStandardConfigModule());
  write('utils/display-format.js', read('utils/display-format.js').split(/\r?\n/)
    .filter((line) => !line.includes('red_letter:'))
    .join('\n'));
  write('utils/invoice-types-config.js', read('utils/invoice-types-config.js').replaceAll('OCR', '图片识别'));
  write('utils/invoice-submission-safety.js', read('utils/invoice-submission-safety.js')
    .replaceAll('企业查询/OCR', '已选购方资料')
    .replace(/请点击[^']*营业执照 OCR[^']*/g, '请核对购买方企业全称和税号，避免简称或输入错误。'));
  write('utils/invoice-sample-template-config.js', read('utils/invoice-sample-template-config.js')
    .replaceAll('/assets/invoice-samples/generated/', `${apiBaseUrl}/assets/invoice-samples/generated/`)
    .replaceAll("'agent_candidate'", "'runtime_geometry'")
    .replaceAll("'agent_reviewed_candidate'", "'runtime_geometry'")
    .replace(/\s*coordinateSource: millimeterSource[\s\S]*?: 'legacy_percent',/, "\n    coordinateSource: 'runtime_geometry',")
    .replace(/if \(parts\[1\] === 'invoiceNumber'\) return preview\.isFormal === true \? \(preview\.formalInvoiceNumber \|\| ''\) : '不可用';/, "if (parts[1] === 'invoiceNumber') return '不可用';"));

  write('services/company-service.js', replaceFunction(read('services/company-service.js'), 'searchRemoteCompanies', `
function searchRemoteCompanies(keyword) {
  return request({ path: apiConfig.companySearchPath, method: 'GET', data: { keyword } })
    .then((data) => ({
      results: (data.results || []).map(normalizeCompany),
      source: data.source || 'remote',
      quota: data.quota || null
    }));
}`));
  write('pages/invoice/company-search-controller.js', read('pages/invoice/company-search-controller.js')
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:fallback|demo|'qcc-demo')\s*:/.test(line))
    .join('\n')
    .replace('result.fallbackReasonMessage || getSearchSourceLabel(result.source)', 'getSearchSourceLabel(result.source)'));

  write('pages/daily/index.js', sampleDailyModule());
  write('pages/todo/index.js', sampleTodoModule());
  write('pages/record/index.js', sampleRecordModule());
  write('pages/me/index.js', sampleMeModule());
  write('pages/invoice/request-timeline.js', sampleRequestTimelineModule());
  write('pages/invoice/request-detail-controller.js', stripRequestDetailController(read('pages/invoice/request-detail-controller.js')));
  write('pages/invoice/preview-submit-controller.js', stripPreviewSubmitController(read('pages/invoice/preview-submit-controller.js')));
  write('pages/invoice/attachment-controller.js', read('pages/invoice/attachment-controller.js').replace("['rejected', 'needs_customer_info', 'issue_failed']", "['rejected', 'needs_customer_info']"));
  write('pages/invoice/index.js', stripInvoiceIndexJavascript(read('pages/invoice/index.js')));
  write('pages/company-settings/index.js', stripCompanySettingsJavascript(read('pages/company-settings/index.js')));

  write('pages/invoice/index.wxml', stripInvoiceMarkup(read('pages/invoice/index.wxml')));
  write('pages/company-settings/index.wxml', read('pages/company-settings/index.wxml')
    .replace(/\s*<button wx:if="\{\{onboarding\.providerCapabilities\.licenseOcr\.enabled\}\}"[^>]*>[\s\S]*?<\/button>/, ''));
  write('pages/daily/index.wxml', stripSampleMarkup(read('pages/daily/index.wxml'), 'daily'));
  write('pages/todo/index.wxml', stripSampleMarkup(read('pages/todo/index.wxml'), 'todo'));
  write('pages/record/index.wxml', stripSampleMarkup(read('pages/record/index.wxml'), 'record'));
  write('pages/me/index.wxml', stripSampleMarkup(stripMeFullModeMarkup(read('pages/me/index.wxml')), 'me'));
  write('pages/invoice/index.wxss', stripInvoiceStyles(read('pages/invoice/index.wxss')));
  write('pages/me/index.wxss', read('pages/me/index.wxss').replaceAll('payment-closed', 'sample-plan-note').replaceAll('refund-note', 'sample-note'));

  write('pages/batch/submit-controller.js', read('pages/batch/submit-controller.js')
    .replaceAll('提交后会生成开票申请，进入中控台受理。', '保存后会生成可继续编辑的样票记录。')
    .replace(/\$\{\(result\.invoiceRequests \|\| \[\]\)\.length\} 张开票申请已送达中控台。/g, '${(result.invoiceRequests || []).length} 张样票已保存。'));
}

function listFiles(root) {
  const result = [];
  const walk = (current) => {
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw failure('MINIPROGRAM_SYMLINK_FORBIDDEN', `产物包含软链接：${current}`);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(current).sort()) walk(path.join(current, entry));
      return;
    }
    result.push(normalizeRelative(path.relative(root, current)));
  };
  walk(root);
  return result.sort();
}

function normalizeRouteCandidate(value) {
  let normalized = String(value || '')
    .split('?')[0]
    .replace(/\/+$/, '');
  const placeholder = '__MINIPROGRAM_ROUTE_PARAM__';
  const firstPlaceholder = normalized.indexOf(placeholder);
  if (firstPlaceholder >= 0 && normalized[firstPlaceholder - 1] !== '/') {
    normalized = normalized.slice(0, firstPlaceholder);
  }
  return normalized
    .replaceAll(placeholder, ':param')
    .replace(/\/+$/, '');
}

function routeAllowed(candidate, contractPath) {
  const actual = normalizeRouteCandidate(candidate).split('/').filter(Boolean);
  const expected = normalizeRouteCandidate(contractPath).split('/').filter(Boolean);
  for (let index = 0; index < expected.length; index += 1) {
    if (expected[index] === '**') return true;
    if (actual[index] === undefined) return false;
    if (expected[index].startsWith(':') || actual[index].startsWith(':')) continue;
    if (expected[index] !== actual[index]) return false;
  }
  return actual.length === expected.length;
}

function extractApiRoutes(text) {
  let collapsed = String(text || '');
  const placeholder = '__MINIPROGRAM_ROUTE_PARAM__';
  for (let pass = 0; pass < 8 && /\$\{/.test(collapsed); pass += 1) {
    const next = collapsed.replace(/\$\{[^{}]*\}/g, placeholder);
    if (next === collapsed) break;
    collapsed = next;
  }
  const found = collapsed.match(/\/v1\/[A-Za-z0-9_.\/-]*(?:__MINIPROGRAM_ROUTE_PARAM__[A-Za-z0-9_.\/-]*)*/g) || [];
  return [...new Set(found.map(normalizeRouteCandidate).filter((item) => item.startsWith('/v1/')))];
}

function verifyManifest(inputRoot, files) {
  const manifestPath = path.join(inputRoot, manifestName);
  const digestPath = path.join(inputRoot, manifestDigestName);
  if (!fs.existsSync(manifestPath) || !fs.existsSync(digestPath)) {
    throw failure('MINIPROGRAM_MANIFEST_MISSING', '生产包缺少逐文件 SHA256 清单或清单摘要');
  }
  const manifest = readJson(manifestPath, 'MINIPROGRAM_MANIFEST_INVALID');
  const expectedDigest = String(fs.readFileSync(digestPath, 'utf8')).trim().split(/\s+/)[0].toLowerCase();
  const actualDigest = sha256File(manifestPath);
  if (expectedDigest !== actualDigest) throw failure('MINIPROGRAM_MANIFEST_DIGEST_MISMATCH', '产物清单摘要不匹配');
  const payloadFiles = files.filter((item) => ![manifestName, manifestDigestName].includes(item));
  const entries = Array.isArray(manifest.files) ? manifest.files : [];
  if (entries.length !== payloadFiles.length
    || entries.some((entry, index) => entry.path !== payloadFiles[index])) {
    throw failure('MINIPROGRAM_MANIFEST_FILESET_MISMATCH', '逐文件 SHA256 清单与实际产物文件集不一致');
  }
  for (const entry of entries) {
    const filePath = path.join(inputRoot, ...entry.path.split('/'));
    const stat = fs.statSync(filePath);
    if (Number(entry.size) !== stat.size || entry.sha256 !== sha256File(filePath)) {
      throw failure('MINIPROGRAM_MANIFEST_FILE_HASH_MISMATCH', `文件哈希不匹配：${entry.path}`);
    }
  }
  return { manifest, manifestSha256: actualDigest };
}

function auditPackage(options = {}) {
  const inputRoot = path.resolve(options.inputRoot || '');
  if (!options.inputRoot || !fs.existsSync(inputRoot) || !fs.statSync(inputRoot).isDirectory()) {
    throw failure('MINIPROGRAM_PACKAGE_MISSING', '必须提供存在的生产小程序包目录');
  }
  const contractRecord = loadContract(options.contractFile || defaultContractFile);
  const contract = contractRecord.value;
  const files = listFiles(inputRoot);
  for (const relative of files) assertNotForbidden(relative, contract);
  const app = readJson(path.join(inputRoot, 'app.json'), 'MINIPROGRAM_APP_CONFIG_INVALID');
  if (JSON.stringify(app.pages) !== JSON.stringify(contract.miniProgramPages)) {
    throw failure('MINIPROGRAM_PAGE_SURFACE_MISMATCH', 'app.json 页面必须与 surface contract 精确一致');
  }
  if ((app.subPackages && app.subPackages.length) || (app.subpackages && app.subpackages.length)) {
    throw failure('MINIPROGRAM_PAGE_SURFACE_MISMATCH', 'sample-only 生产包禁止通过分包注册额外页面');
  }
  const registeredPages = new Set(app.pages || []);
  for (const item of app.tabBar && app.tabBar.list || []) {
    if (!registeredPages.has(item.pagePath)) {
      throw failure('MINIPROGRAM_TAB_PAGE_NOT_REGISTERED', `tabBar 页面未注册：${item.pagePath}`);
    }
  }
  const project = readJson(path.join(inputRoot, 'project.config.json'), 'MINIPROGRAM_PROJECT_CONFIG_INVALID');
  if (project.compileType !== 'miniprogram' || project.miniprogramRoot !== './'
    || !/^wx[a-zA-Z0-9]{16}$/.test(String(project.appid || ''))
    || !project.setting || project.setting.urlCheck !== true
    || project.setting.compileHotReLoad !== false || project.setting.uploadWithSourceMap !== false) {
    throw failure('MINIPROGRAM_PROJECT_CONFIG_NOT_PRODUCTION_SAFE', '生产项目配置必须启用域名校验并关闭热重载和上传 source map');
  }
  const sitemap = readJson(path.join(inputRoot, 'sitemap.json'), 'MINIPROGRAM_SITEMAP_INVALID');
  if (!Array.isArray(sitemap.rules) || sitemap.rules.length !== 1
    || sitemap.rules[0].action !== 'disallow' || sitemap.rules[0].page !== '*') {
    throw failure('MINIPROGRAM_SITEMAP_NOT_CLOSED', 'sample-only 生产包必须关闭微信搜索索引');
  }
  const apiFile = path.join(inputRoot, 'config', 'api.js');
  const apiSource = fs.readFileSync(apiFile, 'utf8');
  const baseUrlMatch = apiSource.match(/^const BASE_URL = ("(?:[^"\\]|\\.)*");$/m);
  if (!baseUrlMatch) {
    throw failure('MINIPROGRAM_API_NOT_PRODUCTION_LOCKED', '生产 API 配置缺少静态 HTTPS origin');
  }
  const apiBaseUrl = validatePublicHttpsBaseUrl(JSON.parse(baseUrlMatch[1]));
  if (apiSource !== productionApiModule(apiBaseUrl)
    || fs.readFileSync(path.join(inputRoot, 'config', 'api.production.js'), 'utf8') !== productionConfigModule(apiBaseUrl)) {
    throw failure('MINIPROGRAM_API_NOT_PRODUCTION_LOCKED', '生产 API 配置必须是不可覆盖的 sample-only 静态配置');
  }
  const allowedRoutes = contract.routes.filter((item) => item.hostClass === 'public').map((item) => item.path);
  const explicitForbiddenMarkers = [
    'api.local.generated',
    'api.env.generated',
    'invoice_api_base_url',
    'invoice_api_offline_mode',
    '/v1/batches/demo',
    '/v1/invoice-files',
    'red-letter-request',
    'LOCAL_DEMO_',
    'createOfflineSession',
    'local-virtual-session',
    'apiConfig.isOfflineMode()',
    'session.offline',
    "mode === 'demo'",
    'invoice_demo_account_id',
    'isVirtualProfile',
    '样票测试客户',
    '样票测试资料',
    'Quchuang Full Link'
  ];
  const forbiddenSemanticPatterns = [
    { marker: 'ocr_runtime', pattern: /\bOCR\b|VisionKit|createVKSession|runOCRAction|invoice-ocr|license-ocr|ocr-controller/i },
    { marker: 'provider_fallback', pattern: /fallbackReason|shouldFallbackToVisionKit/ },
    { marker: 'coordinate_provenance', pattern: /agent_candidate|agent_reviewed_candidate|legacy_percent/ },
    { marker: 'formal_invoice_surface', pattern: /正式票号|正式发票文件|正式文件|送达中控台|进入中控台|formalInvoice/ },
    { marker: 'disabled_payment_surface', pattern: /支付功能|完成支付|微信支付|套餐购买|退款|PAYMENT_REQUIRED/ },
    { marker: 'disabled_red_letter_surface', pattern: /红冲|red_letter|red-letter/ },
    { marker: 'disabled_inventory_reporting_surface', pattern: /发票库存|税务申报|pages\/inventory|pages\/tax-reporting|invoice-inventory|tax-reporting/ },
    { marker: 'full_lifecycle_status', pattern: /ready_to_issue|issue_failed|status\s*===\s*['"]issued['"]/ }
  ];
  const forbiddenPageReferences = contract.forbiddenArtifactPaths
    .filter((item) => item.startsWith('pages/'))
    .map((item) => `/${normalizeRelative(item)}`);
  const routeIssues = [];
  const contentIssues = [];
  for (const relative of files) {
    if (/(?:^|\/)(?:ocr-controller|invoice-ocr(?:-parser|-service)?|license-ocr-service)\.js$/i.test(relative)) {
      contentIssues.push({ path: relative, marker: 'ocr_runtime_file' });
    }
    if (!textExtensions.has(path.extname(relative).toLowerCase())) continue;
    const text = fs.readFileSync(path.join(inputRoot, ...relative.split('/')), 'utf8');
    const marker = explicitForbiddenMarkers.concat(forbiddenPageReferences).find((item) => text.includes(item));
    if (marker) contentIssues.push({ path: relative, marker });
    const semanticIssue = forbiddenSemanticPatterns.find((item) => item.pattern.test(text));
    if (semanticIssue) contentIssues.push({ path: relative, marker: semanticIssue.marker });
    if (/http:\/\//i.test(text)) contentIssues.push({ path: relative, marker: 'plain_http_url' });
    if (/\blocalhost\b|\b127\.\d{1,3}\.\d{1,3}\.\d{1,3}\b|\b10\.\d{1,3}\.\d{1,3}\.\d{1,3}\b|\b192\.168\.\d{1,3}\.\d{1,3}\b|\b172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}\b/i.test(text)) {
      contentIssues.push({ path: relative, marker: 'local_or_private_network_literal' });
    }
    for (const route of extractApiRoutes(text)) {
      if (!allowedRoutes.some((pattern) => routeAllowed(route, pattern))) routeIssues.push({ path: relative, route });
    }
  }
  if (contentIssues.length) {
    throw failure('MINIPROGRAM_FORBIDDEN_CONTENT', '生产小程序包含本地、离线、Demo 或已关闭页面引用', { issues: contentIssues });
  }
  if (routeIssues.length) {
    throw failure('MINIPROGRAM_ROUTE_NOT_ALLOWED', '生产小程序调用了 surface contract 未开放的 API', { issues: routeIssues });
  }
  const reachable = collectReachableFiles(inputRoot, contract);
  const unreachableFiles = files.filter((item) => (
    ![manifestName, manifestDigestName].includes(item) && !reachable.has(item)
  ));
  if (unreachableFiles.length) {
    throw failure(
      'MINIPROGRAM_UNREACHABLE_FILE_FORBIDDEN',
      '生产小程序包包含未进入页面、组件或模块依赖链的文件',
      { files: unreachableFiles }
    );
  }
  const manifest = options.verifyManifest === false ? null : verifyManifest(inputRoot, files);
  if (manifest && manifest.manifest.wechatAppId !== project.appid) {
    throw failure('MINIPROGRAM_WECHAT_APP_ID_MISMATCH', '产物清单与 project.config.json 的微信 AppID 不一致');
  }
  return {
    ok: true,
    productMode: 'sample_only',
    buildChannel: 'production_sample_only',
    apiBaseUrl,
    contractSha256: contractRecord.sha256,
    pages: app.pages,
    fileCount: files.length,
    manifestSha256: manifest && manifest.manifestSha256 || ''
  };
}

function writeArtifactManifest(outputRoot, contractRecord, apiBaseUrl, wechatAppId, generatedAt) {
  const payloadFiles = listFiles(outputRoot).filter((item) => ![manifestName, manifestDigestName].includes(item));
  const entries = payloadFiles.map((relative) => {
    const filePath = path.join(outputRoot, ...relative.split('/'));
    return { path: relative, size: fs.statSync(filePath).size, sha256: sha256File(filePath) };
  });
  const manifest = {
    schemaVersion: 1,
    artifactKind: 'wechat_miniprogram',
    buildChannel: 'production_sample_only',
    productMode: 'sample_only',
    generatedAt,
    apiBaseUrl,
    wechatAppId,
    surfaceContractSha256: contractRecord.sha256,
    fileCount: entries.length,
    files: entries
  };
  const manifestPath = path.join(outputRoot, manifestName);
  writeJson(manifestPath, manifest);
  const digest = sha256File(manifestPath);
  fs.writeFileSync(path.join(outputRoot, manifestDigestName), `${digest}  ${manifestName}\n`, 'utf8');
  return digest;
}

function buildPackage(options = {}) {
  const outputRoot = path.resolve(options.outputRoot || '');
  if (!options.outputRoot || !path.isAbsolute(options.outputRoot)) {
    throw failure('MINIPROGRAM_OUTPUT_ABSOLUTE_REQUIRED', '--output 必须是绝对路径');
  }
  if (isInside(repositoryRoot, outputRoot)) {
    throw failure('MINIPROGRAM_OUTPUT_OUTSIDE_REPOSITORY_REQUIRED', '生产小程序 staging 目录必须位于代码仓库外');
  }
  if (path.parse(outputRoot).root === outputRoot) {
    throw failure('MINIPROGRAM_OUTPUT_UNSAFE', '生产小程序 staging 目录不能是磁盘根目录');
  }
  const apiBaseUrl = validatePublicHttpsBaseUrl(options.apiBaseUrl);
  const wechatAppId = String(options.wechatAppId || '').trim();
  if (!/^wx[a-zA-Z0-9]{16}$/.test(wechatAppId)) {
    throw failure('MINIPROGRAM_WECHAT_APP_ID_REQUIRED', '生产小程序构建必须显式绑定正式 WECHAT_APP_ID');
  }
  const generatedAt = String(options.generatedAt || '').trim();
  if (!generatedAt || !Number.isFinite(Date.parse(generatedAt))) {
    throw failure('MINIPROGRAM_GENERATED_AT_REQUIRED', '生产小程序构建必须显式传入确定性的 --generated-at');
  }
  const contractRecord = loadContract(options.contractFile || defaultContractFile);
  const contract = contractRecord.value;
  if (fs.existsSync(outputRoot)) {
    const outputStat = fs.lstatSync(outputRoot);
    if (outputStat.isSymbolicLink()) {
      throw failure('MINIPROGRAM_OUTPUT_UNSAFE', '生产小程序 staging 目录不能是软链接或目录联接');
    }
    const existingManifest = path.join(outputRoot, manifestName);
    const existingEntries = outputStat.isDirectory() ? fs.readdirSync(outputRoot) : [];
    if (!outputStat.isDirectory()
      || (existingEntries.length && (!fs.existsSync(existingManifest)
        || readJson(existingManifest, 'MINIPROGRAM_OUTPUT_UNSAFE').artifactKind !== 'wechat_miniprogram'))) {
      throw failure('MINIPROGRAM_OUTPUT_UNSAFE', '拒绝覆盖非本工具生成的已有目录');
    }
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
  fs.mkdirSync(outputRoot, { recursive: true });
  try {
    for (const rootFile of ['app.js', 'app.wxss']) {
      copyFile(path.join(repositoryRoot, rootFile), outputRoot, rootFile, contract);
    }
    copyDirectory(repositoryRoot, outputRoot, 'assets', contract);
    copyDirectory(repositoryRoot, outputRoot, 'components', contract);
    copyDirectory(repositoryRoot, outputRoot, 'services', contract);
    copyDirectory(repositoryRoot, outputRoot, 'utils', contract, {
      exclude: (relative) => relative === 'utils/invoice-menu-config.js'
    });
    const copiedPageDirectories = new Set();
    for (const page of contract.miniProgramPages) {
      const directory = path.posix.dirname(page);
      if (!copiedPageDirectories.has(directory)) {
        copyDirectory(repositoryRoot, outputRoot, directory, contract);
        copiedPageDirectories.add(directory);
      }
    }
    const sourceApp = readJson(path.join(repositoryRoot, 'app.json'), 'MINIPROGRAM_APP_CONFIG_INVALID');
    const app = {
      ...sourceApp,
      pages: [...contract.miniProgramPages],
      tabBar: {
        ...(sourceApp.tabBar || {}),
        list: (sourceApp.tabBar && sourceApp.tabBar.list || [])
          .filter((item) => contract.miniProgramPages.includes(item.pagePath))
      }
    };
    writeJson(path.join(outputRoot, 'app.json'), app);
    writeJson(path.join(outputRoot, 'sitemap.json'), {
      desc: '生产 sample-only 小程序不参与微信搜索索引',
      rules: [{ action: 'disallow', page: '*' }]
    });
    const sourceProject = readJson(path.join(repositoryRoot, 'project.config.json'), 'MINIPROGRAM_PROJECT_CONFIG_INVALID');
    writeJson(path.join(outputRoot, 'project.config.json'), {
      ...sourceProject,
      appid: wechatAppId,
      description: '趣创开票 sample-only 生产包',
      projectname: 'quchuang-invoice-sample-only-production',
      miniprogramRoot: './',
      packOptions: { ignore: [], include: [] },
      setting: {
        ...(sourceProject.setting || {}),
        urlCheck: true,
        compileHotReLoad: false,
        uploadWithSourceMap: false
      }
    });
    applyProductionOverlays(outputRoot, apiBaseUrl);
    pruneUnreachableFiles(outputRoot, contract);
    auditPackage({ inputRoot: outputRoot, contractFile: contractRecord.filePath, verifyManifest: false });
    const manifestSha256 = writeArtifactManifest(
      outputRoot,
      contractRecord,
      apiBaseUrl,
      wechatAppId,
      new Date(generatedAt).toISOString()
    );
    const report = auditPackage({ inputRoot: outputRoot, contractFile: contractRecord.filePath, verifyManifest: true });
    return { ...report, outputRoot, manifestSha256 };
  } catch (error) {
    fs.rmSync(outputRoot, { recursive: true, force: true });
    throw error;
  }
}

function parseArguments(argv = process.argv.slice(2)) {
  const result = {};
  for (const item of argv) {
    const match = String(item).match(/^--([a-z0-9-]+)=(.*)$/i);
    if (match) result[match[1]] = match[2];
  }
  return result;
}

module.exports = {
  auditPackage,
  buildPackage,
  defaultContractFile,
  loadContract,
  parseArguments,
  validatePublicHttpsBaseUrl
};
