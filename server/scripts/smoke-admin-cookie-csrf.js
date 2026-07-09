'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

const COOKIE_NAME = '__Host-quchuang_admin_session';
const MAX_RESPONSE_BYTES = 1024 * 1024;

function required(value, name) {
  const result = String(value || '').trim();
  if (!result) throw new Error(`${name} is required`);
  return result;
}

function parseJson(buffer, label) {
  try { return JSON.parse(buffer.toString('utf8')); } catch (_) { throw new Error(`${label} did not return JSON`); }
}

function validDnsName(value) {
  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(String(value || ''));
}

function validateSmokeTarget(baseUrl, adminHost, candidateHostSuffix) {
  const parsedBase = new URL(required(baseUrl, 'ADMIN_SMOKE_BASE_URL'));
  const trustedAdminHost = required(adminHost, 'ADMIN_HOST').toLowerCase();
  const trustedCandidateSuffix = required(candidateHostSuffix, 'CLOUDBASE_CANDIDATE_HOST_SUFFIX').toLowerCase();
  const hostname = parsedBase.hostname.toLowerCase();
  if (!validDnsName(trustedAdminHost) || !validDnsName(trustedCandidateSuffix)
      || parsedBase.protocol !== 'https:' || parsedBase.username || parsedBase.password || parsedBase.port
      || !['', '/'].includes(parsedBase.pathname) || parsedBase.search || parsedBase.hash
      || !validDnsName(hostname)
      || !(hostname === trustedAdminHost || hostname === trustedCandidateSuffix
        || hostname.endsWith(`.${trustedCandidateSuffix}`))) {
    throw new Error('ADMIN_SMOKE_BASE_URL is outside the trusted admin and CloudBase candidate origins');
  }
  return { parsedBase, adminHost: trustedAdminHost, candidateHostSuffix: trustedCandidateSuffix };
}

function assertSessionCookie(setCookie) {
  const values = Array.isArray(setCookie) ? setCookie : [setCookie];
  const value = String(values.find((item) => String(item || '').startsWith(`${COOKIE_NAME}=`)) || '');
  if (!value.startsWith(`${COOKIE_NAME}=`)
    || !/;\s*Path=\/(?:;|$)/i.test(value)
    || !/;\s*Secure(?:;|$)/i.test(value)
    || !/;\s*HttpOnly(?:;|$)/i.test(value)
    || !/;\s*SameSite=Strict(?:;|$)/i.test(value)
    || /;\s*Domain=/i.test(value)) {
    throw new Error('Gateway did not preserve the required admin Set-Cookie attributes');
  }
  const cookie = value.split(';', 1)[0];
  if (!new RegExp(`^${COOKIE_NAME}=[A-Za-z0-9_-]{32,}$`).test(cookie)) {
    throw new Error('Gateway returned an invalid admin session cookie');
  }
  return cookie;
}

function assertClearedSessionCookie(setCookie) {
  const values = Array.isArray(setCookie) ? setCookie : [setCookie];
  const value = String(values.find((item) => String(item || '').startsWith(`${COOKIE_NAME}=`)) || '');
  if (!value || !/;\s*Max-Age=0(?:;|$)/i.test(value)
    || !/;\s*Path=\/(?:;|$)/i.test(value)
    || !/;\s*Secure(?:;|$)/i.test(value)
    || !/;\s*HttpOnly(?:;|$)/i.test(value)
    || !/;\s*SameSite=Strict(?:;|$)/i.test(value)
    || /;\s*Domain=/i.test(value)) {
    throw new Error('Gateway did not preserve the required clearing Set-Cookie attributes');
  }
}

function requestResponse(baseUrl, pathname, options = {}) {
  const url = new URL(pathname, `${String(baseUrl).replace(/\/+$/, '')}/`);
  const transport = url.protocol === 'https:' ? https : http;
  const payload = options.body === undefined ? null : Buffer.from(JSON.stringify(options.body), 'utf8');
  const headers = {
    Accept: 'application/json',
    'User-Agent': 'sample-only-gateway-smoke/1',
    ...options.headers,
    ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) } : {})
  };
  return new Promise((resolve, reject) => {
    const request = transport.request(url, {
      method: options.method || 'GET',
      headers,
      timeout: 30000
    }, (response) => {
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          request.destroy(new Error('Gateway smoke response exceeded 1 MiB'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({
        status: Number(response.statusCode || 0),
        headers: response.headers,
        bodyBuffer: Buffer.concat(chunks)
      }));
    });
    request.on('timeout', () => request.destroy(new Error('Gateway smoke request timed out')));
    request.on('error', reject);
    if (payload) request.write(payload);
    request.end();
  });
}

async function requestJson(baseUrl, pathname, options = {}) {
  const response = await requestResponse(baseUrl, pathname, options);
  return { ...response, body: parseJson(response.bodyBuffer, pathname) };
}

async function runSmoke(input = {}) {
  const baseUrl = required(input.baseUrl, 'ADMIN_SMOKE_BASE_URL');
  const adminHost = required(input.adminHost, 'ADMIN_HOST');
  const accountId = required(input.accountId, 'RELEASE_SMOKE_ACCOUNT_ID');
  const password = required(input.password, 'RELEASE_SMOKE_PASSWORD');
  const gatewayAuthorization = required(input.gatewayAuthorization, 'CANDIDATE_GATEWAY_AUTHORIZATION');
  validateSmokeTarget(baseUrl, adminHost, input.candidateHostSuffix);
  const origin = `https://${adminHost}`;
  const common = {
    Authorization: gatewayAuthorization,
    Host: adminHost,
    Origin: origin
  };
  const withoutGatewayAuth = await requestResponse(baseUrl, '/admin/auth/login', {
    method: 'POST',
    headers: { Host: adminHost, Origin: origin },
    body: { tenantId: 'platform', accountId, password }
  });
  if (![401, 403].includes(withoutGatewayAuth.status)) {
    throw new Error('Admin route remained reachable without cloud gateway authorization');
  }
  const login = await requestJson(baseUrl, '/admin/auth/login', {
    method: 'POST',
    headers: common,
    body: { tenantId: 'platform', accountId, password }
  });
  if (login.status !== 200 || login.body.token !== undefined || !login.body.csrfToken) {
    throw new Error('Admin login did not return the cookie-session contract');
  }
  if (!/^no-store(?:,|$)/i.test(String(login.headers['cache-control'] || ''))) {
    throw new Error('Admin login response is cacheable');
  }
  const cookie = assertSessionCookie(login.headers['set-cookie']);
  const csrfToken = String(login.body.csrfToken);
  if (!/^[A-Za-z0-9_-]{32,}$/.test(csrfToken)) {
    throw new Error('Admin login returned an invalid CSRF token');
  }

  const me = await requestJson(baseUrl, '/admin/auth/me', {
    headers: { ...common, Cookie: cookie }
  });
  if (me.status !== 200 || me.body.identity?.accountId !== accountId || me.body.token !== undefined) {
    throw new Error('Gateway did not preserve the admin Cookie header');
  }

  const missingCsrf = await requestJson(baseUrl, '/admin/auth/logout', {
    method: 'POST',
    headers: { ...common, Cookie: cookie }
  });
  if (missingCsrf.status !== 403 || missingCsrf.body.code !== 'CSRF_INVALID') {
    throw new Error('Missing CSRF header was not rejected');
  }

  const wrongOrigin = await requestJson(baseUrl, '/admin/auth/logout', {
    method: 'POST',
    headers: {
      ...common,
      Cookie: cookie,
      Origin: 'https://invalid.example',
      'X-CSRF-Token': csrfToken
    }
  });
  if (wrongOrigin.status !== 403 || wrongOrigin.body.code !== 'CSRF_ORIGIN_INVALID') {
    throw new Error('Gateway did not preserve the Origin header for application validation');
  }

  const logout = await requestJson(baseUrl, '/admin/auth/logout', {
    method: 'POST',
    headers: { ...common, Cookie: cookie, 'X-CSRF-Token': csrfToken }
  });
  if (logout.status !== 200) throw new Error('Gateway did not preserve Origin or X-CSRF-Token');
  assertClearedSessionCookie(logout.headers['set-cookie']);

  const revoked = await requestJson(baseUrl, '/admin/auth/me', {
    headers: { ...common, Cookie: cookie }
  });
  if (revoked.status !== 401 || !['SESSION_EXPIRED', 'AUTH_REQUIRED'].includes(revoked.body.code)) {
    throw new Error('Logged-out admin cookie remained usable');
  }
  return {
    schemaVersion: 1,
    artifactClass: 'sample_only_gateway_cookie_csrf_smoke',
    ok: true,
    checkedAt: new Date().toISOString(),
    adminHost,
    credentialClass: 'release_scoped_ephemeral',
    gatewayAuthorizationRequired: true,
    setCookie: true,
    cookie: true,
    origin: true,
    csrfHeader: true,
    revoked: true
  };
}

function writeSanitizedReport(file, result) {
  const target = path.resolve(required(file, 'GATEWAY_SMOKE_REPORT_FILE'));
  const report = {
    schemaVersion: 1,
    artifactClass: 'sample_only_gateway_cookie_csrf_smoke',
    ok: result.ok === true,
    checkedAt: String(result.checkedAt || ''),
    adminHost: String(result.adminHost || ''),
    credentialClass: result.credentialClass === 'release_scoped_ephemeral' ? result.credentialClass : '',
    checks: {
      gatewayAuthorizationRequired: result.gatewayAuthorizationRequired === true,
      setCookie: result.setCookie === true,
      cookie: result.cookie === true,
      origin: result.origin === true,
      csrfHeader: result.csrfHeader === true,
      revoked: result.revoked === true
    }
  };
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  fs.writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  return report;
}

async function main() {
  const result = await runSmoke({
    baseUrl: process.env.ADMIN_SMOKE_BASE_URL,
    adminHost: process.env.ADMIN_HOST,
    accountId: process.env.RELEASE_SMOKE_ACCOUNT_ID,
    password: process.env.RELEASE_SMOKE_PASSWORD,
    gatewayAuthorization: process.env.CANDIDATE_GATEWAY_AUTHORIZATION,
    candidateHostSuffix: process.env.CLOUDBASE_CANDIDATE_HOST_SUFFIX
  });
  const report = process.env.GATEWAY_SMOKE_REPORT_FILE
    ? writeSanitizedReport(process.env.GATEWAY_SMOKE_REPORT_FILE, result)
    : result;
  console.log(JSON.stringify(report));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Admin gateway smoke failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  assertClearedSessionCookie,
  assertSessionCookie,
  requestJson,
  requestResponse,
  runSmoke,
  validateSmokeTarget,
  writeSanitizedReport
};
