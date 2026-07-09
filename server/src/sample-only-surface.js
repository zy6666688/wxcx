'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const contract = require('../sample-only-surface-contract.json');
const { isProductionSampleOnly } = require('./product-mode');

function escapePattern(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compilePath(path) {
  if (path.endsWith('/**')) {
    return new RegExp(`^${escapePattern(path.slice(0, -3))}(?:/.*)?$`);
  }
  const source = path.split('/').map((part) => (
    part.startsWith(':') ? '[^/]+' : escapePattern(part)
  )).join('/');
  return new RegExp(`^${source}$`);
}

const routes = contract.routes.map((route) => ({ ...route, regex: compilePath(route.path) }));
const contractFile = path.resolve(__dirname, '..', 'sample-only-surface-contract.json');
const contractSha256 = crypto.createHash('sha256')
  .update(fs.readFileSync(contractFile))
  .digest('hex');

function cleanHost(value) {
  return String(value || '').trim().toLowerCase().split(',')[0].replace(/:\d+$/, '');
}

function requestHost(request) {
  // CloudBase custom-domain routing must preserve/overwrite Host at the trusted
  // gateway. Never let a client-supplied X-Forwarded-Host cross the public/admin
  // surface boundary.
  return cleanHost(request.headers.host);
}

function expectedHosts(hostClass) {
  if (hostClass === 'shared') {
    return [...new Set([
      cleanHost(process.env.PUBLIC_API_HOST),
      cleanHost(process.env.ADMIN_HOST)
    ].filter(Boolean))];
  }
  return [cleanHost(hostClass === 'admin' ? process.env.ADMIN_HOST : process.env.PUBLIC_API_HOST)]
    .filter(Boolean);
}

function assertAdminWriteOrigin(request, route) {
  const method = String(request.method || '').toUpperCase();
  if (!['production', 'staging'].includes(String(process.env.NODE_ENV || '').toLowerCase())) return;
  if (route.hostClass !== 'admin' || ['GET', 'HEAD', 'OPTIONS'].includes(method)) return;
  const adminHost = cleanHost(process.env.ADMIN_HOST);
  const expectedOrigin = adminHost ? `https://${adminHost}` : '';
  const suppliedOrigin = String(request.headers.origin || '').trim().toLowerCase();
  if (!expectedOrigin || suppliedOrigin !== expectedOrigin) {
    throw Object.assign(new Error('后台写请求来源校验失败'), {
      statusCode: 403,
      code: 'CSRF_ORIGIN_INVALID'
    });
  }
}

function matchingRoute(method, pathname) {
  return routes.find((route) => route.method === method && route.regex.test(pathname));
}

function assertProductionSampleOnlySurface(request, url) {
  if (!isProductionSampleOnly()) return;
  const method = request.method === 'OPTIONS'
    ? String(request.headers['access-control-request-method'] || '').trim().toUpperCase()
    : request.method;
  const route = matchingRoute(method, url.pathname);
  if (!route) {
    throw Object.assign(new Error('当前样票版未开放此接口'), {
      statusCode: 403,
      code: 'PRODUCT_SAMPLE_ONLY'
    });
  }
  const expected = expectedHosts(route.hostClass);
  if (!expected.length) {
    throw Object.assign(new Error('sample-only 生产访问域名未配置'), {
      statusCode: 503,
      code: 'HOST_SURFACE_NOT_CONFIGURED'
    });
  }
  if (!expected.includes(requestHost(request))) {
    throw Object.assign(new Error('请求域名与接口访问面不匹配'), {
      statusCode: 403,
      code: 'HOST_SURFACE_FORBIDDEN'
    });
  }
  assertAdminWriteOrigin(request, route);
}

module.exports = {
  assertProductionSampleOnlySurface,
  contract,
  contractSha256,
  matchingRoute,
  requestHost
};
