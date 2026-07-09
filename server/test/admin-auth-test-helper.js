'use strict';

const assert = require('node:assert/strict');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function adminSessionFromLogin(result) {
  const headers = result && result.response && result.response.headers;
  const setCookie = headers && typeof headers.get === 'function'
    ? headers.get('set-cookie')
    : headers && headers['set-cookie'];
  const firstCookie = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  const cookie = String(firstCookie || '').split(';', 1)[0];
  const csrfToken = String(result && result.data && result.data.csrfToken || '');
  assert.match(cookie, /^[^=]+=.+$/, 'admin login must set a session cookie');
  assert.ok(csrfToken, 'admin login must return a CSRF token');
  return { cookie, csrfToken };
}

function adminHeaders(session, method = 'GET', extra = {}) {
  const unsafe = !SAFE_METHODS.has(String(method).toUpperCase());
  return {
    Cookie: session.cookie,
    ...(unsafe
      ? {
          'X-CSRF-Token': session.csrfToken,
          ...(process.env.ADMIN_HOST ? { Origin: `https://${process.env.ADMIN_HOST}` } : {})
        }
      : {}),
    ...extra
  };
}

module.exports = { adminHeaders, adminSessionFromLogin };
