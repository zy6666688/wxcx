'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');

const temporaryDirectory = path.join(os.tmpdir(), `admin-cookie-csrf-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'test-admin-key';

const { createServer } = require('../src/server');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await request(baseUrl, '/admin/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        adminKey: 'test-admin-key',
        tenantId: 'default',
        accountId: 'owner',
        displayName: 'Cookie CSRF test owner'
      })
    });
    assert.equal(login.response.status, 200, JSON.stringify(login.data));
    const setCookie = login.response.headers.get('set-cookie') || '';
    assert.match(setCookie, /^__Host-quchuang_admin_session=/);
    assert.match(setCookie, /;\s*Path=\/(?:;|$)/i);
    assert.match(setCookie, /;\s*Secure(?:;|$)/i);
    assert.match(setCookie, /;\s*HttpOnly(?:;|$)/i);
    assert.match(setCookie, /;\s*SameSite=Strict(?:;|$)/i);
    assert.doesNotMatch(setCookie, /;\s*Domain=/i);
    assert.equal(login.response.headers.get('cache-control'), 'no-store');
    assert.equal(Object.hasOwn(login.data, 'token'), false);
    const session = adminSessionFromLogin(login);

    const bearerOnly = await request(baseUrl, '/admin/auth/me', {
      headers: { Authorization: `Bearer ${session.cookie.split('=')[1]}` }
    });
    assert.equal(bearerOnly.response.status, 401);
    assert.equal(bearerOnly.data.code, 'AUTH_REQUIRED');

    const me = await request(baseUrl, '/admin/auth/me', {
      headers: adminHeaders(session)
    });
    assert.equal(me.response.status, 200, JSON.stringify(me.data));
    assert.equal(me.data.identity.accountId, 'owner');
    assert.equal(Object.hasOwn(me.data, 'token'), false);
    assert.equal(me.response.headers.get('cache-control'), 'no-store');

    const missingCsrf = await request(baseUrl, '/admin/auth/logout', {
      method: 'POST',
      headers: adminHeaders(session)
    });
    assert.equal(missingCsrf.response.status, 403);
    assert.equal(missingCsrf.data.code, 'CSRF_INVALID');

    const wrongCsrf = await request(baseUrl, '/admin/auth/logout', {
      method: 'POST',
      headers: { ...adminHeaders(session), 'X-CSRF-Token': `${session.csrfToken}wrong` }
    });
    assert.equal(wrongCsrf.response.status, 403);
    assert.equal(wrongCsrf.data.code, 'CSRF_INVALID');

    const logout = await request(baseUrl, '/admin/auth/logout', {
      method: 'POST',
      headers: adminHeaders(session, 'POST')
    });
    assert.equal(logout.response.status, 200, JSON.stringify(logout.data));
    assert.match(logout.response.headers.get('set-cookie') || '', /Max-Age=0/i);

    const revoked = await request(baseUrl, '/admin/auth/me', {
      headers: adminHeaders(session)
    });
    assert.equal(revoked.response.status, 401);
    assert.equal(revoked.data.code, 'SESSION_EXPIRED');

    console.log('admin cookie + CSRF tests passed');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
