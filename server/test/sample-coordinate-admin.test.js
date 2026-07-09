'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');

const temporaryDirectory = path.join(os.tmpdir(), `sample-coordinate-admin-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';
process.env.PRODUCT_MODE = 'sample_only';
process.env.BUILD_CHANNEL = 'production_sample_only';
process.env.NODE_ENV = 'test';
process.env.ADMIN_KEY = '';
process.env.ADMIN_HOST = '127.0.0.1';
process.env.PUBLIC_API_HOST = '127.0.0.1';

const { createServer } = require('../src/server');
const { updateBusinessState } = require('../src/repositories/business-repository');
const {
  PLATFORM_ONBOARDING_ROLE,
  PLATFORM_RELEASE_ROLE,
  ROLE_PERMISSIONS,
  hashPassword
} = require('../src/rbac-service');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const text = await response.text();
  return { response, data: text ? JSON.parse(text) : {} };
}

async function seedMember(store, role, accountId, password) {
  const now = new Date().toISOString();
  const tenantId = 'platform';
  const roleId = `${tenantId}:${role}`;
  const memberId = `${role}:${accountId}`;
  store.tenants ||= {};
  store.roles ||= [];
  store.tenantMembers ||= [];
  store.memberRoles ||= [];
  store.tenants[tenantId] ||= { id: tenantId, name: '平台', status: 'active', createdAt: now, updatedAt: now };
  store.roles.push({ id: roleId, tenantId, name: role, permissions: ROLE_PERMISSIONS[role], createdAt: now, updatedAt: now });
  store.tenantMembers.push({
    id: memberId,
    tenantId,
    accountId,
    displayName: accountId,
    status: 'active',
    passwordHash: await hashPassword(password),
    createdAt: now,
    updatedAt: now
  });
  store.memberRoles.push({ id: `binding:${memberId}`, tenantId, memberId, roleId, createdAt: now });
}

async function login(baseUrl, accountId, password) {
  const result = await request(baseUrl, '/admin/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tenantId: 'platform', accountId, password })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return adminSessionFromLogin(result);
}

async function run() {
  const releasePassword = 'ReleaseCoordinate123!';
  const reviewerPassword = 'ReviewerCoordinate123!';
  await fs.mkdir(temporaryDirectory, { recursive: true });
  await updateBusinessState(async (store) => {
    await seedMember(store, PLATFORM_RELEASE_ROLE, 'coordinate-release', releasePassword);
    await seedMember(store, PLATFORM_ONBOARDING_ROLE, 'coordinate-reviewer', reviewerPassword);
    return true;
  });
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const endpoint = '/admin/api/system/sample-coordinate-drafts';
  try {
    const anonymous = await request(baseUrl, endpoint);
    assert.equal(anonymous.response.status, 401);

    const release = await login(baseUrl, 'coordinate-release', releasePassword);
    const reviewer = await login(baseUrl, 'coordinate-reviewer', reviewerPassword);
    const forbidden = await request(baseUrl, endpoint, { headers: adminHeaders(reviewer) });
    assert.equal(forbidden.response.status, 403);
    assert.equal(forbidden.data.code, 'RBAC_FORBIDDEN');

    const workspace = await request(baseUrl, endpoint, { headers: adminHeaders(release) });
    assert.equal(workspace.response.status, 200, JSON.stringify(workspace.data));
    assert.equal(workspace.data.summary.variantCount, 36);
    assert.equal(workspace.data.summary.coordinateCount, 742);
    const variant = workspace.data.variants[0];
    const body = JSON.stringify({
      templateKey: variant.templateKey,
      variantKey: variant.variantKey,
      baseContractSha256: variant.baseContractSha256,
      expectedRevision: 0,
      fields: variant.fields.map(({ fieldPath, x, y, w, h }) => ({ fieldPath, x, y, w, h }))
    });
    const missingCsrf = await request(baseUrl, endpoint, {
      method: 'PUT',
      headers: adminHeaders(release, 'GET', { 'Content-Type': 'application/json' }),
      body
    });
    assert.equal(missingCsrf.response.status, 403);
    assert.equal(missingCsrf.data.code, 'CSRF_INVALID');

    const saved = await request(baseUrl, endpoint, {
      method: 'PUT',
      headers: adminHeaders(release, 'PUT', { 'Content-Type': 'application/json' }),
      body
    });
    assert.equal(saved.response.status, 200, JSON.stringify(saved.data));
    assert.equal(saved.data.draft.status, 'human_manual_draft');

    const exported = await request(baseUrl, `${endpoint}/export`, { headers: adminHeaders(release) });
    assert.equal(exported.response.status, 200, JSON.stringify(exported.data));
    assert.equal(exported.data.document.officialEvidence, false);
    assert.equal(exported.data.document.runtimePromotion, false);

    const removed = await request(baseUrl, endpoint, {
      method: 'DELETE',
      headers: adminHeaders(release, 'DELETE', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        templateKey: variant.templateKey,
        variantKey: variant.variantKey,
        expectedRevision: 1
      })
    });
    assert.equal(removed.response.status, 200, JSON.stringify(removed.data));
    console.log('sample coordinate admin API tests passed');
    if (process.env.SAMPLE_COORDINATE_SMOKE_HOLD === '1') {
      console.log(JSON.stringify({
        smokeUrl: `${baseUrl}/issuer`,
        tenantId: 'platform',
        accountId: 'coordinate-release',
        password: releasePassword
      }));
      await new Promise((resolve) => {
        process.once('SIGINT', resolve);
        process.once('SIGTERM', resolve);
      });
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
