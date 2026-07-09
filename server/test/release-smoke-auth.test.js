'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `release-smoke-auth-${process.pid}-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';
process.env.NODE_ENV = 'production';
process.env.PRODUCT_MODE = 'sample_only';
process.env.BUILD_CHANNEL = 'production_sample_only';
process.env.ADMIN_HOST = 'admin.example.com';

function configureCredential({ issuedAt, expiresAt, password, credentialId = 'abcdefghijklmnopqrstuvwx' }) {
  const contract = {
    accountId: `release-smoke-${credentialId}`,
    credentialId,
    expiresAt: expiresAt.toISOString(),
    issuedAt: issuedAt.toISOString(),
    passwordSha256: crypto.createHash('sha256').update(password).digest('hex')
  };
  process.env.RELEASE_SMOKE_CREDENTIAL_ID = contract.credentialId;
  process.env.RELEASE_SMOKE_ACCOUNT_ID = contract.accountId;
  process.env.RELEASE_SMOKE_ISSUED_AT = contract.issuedAt;
  process.env.RELEASE_SMOKE_EXPIRES_AT = contract.expiresAt;
  process.env.RELEASE_SMOKE_PASSWORD_SHA256 = contract.passwordSha256;
  process.env.RELEASE_SMOKE_CONTRACT_SHA256 = crypto.createHash('sha256')
    .update(JSON.stringify(contract))
    .digest('hex');
  return contract;
}

function requestFor(session, method = 'GET') {
  return {
    method,
    headers: {
      cookie: `__Host-quchuang_admin_session=${session.token}`,
      ...(method === 'GET' ? {} : {
        origin: `https://${process.env.ADMIN_HOST}`,
        'x-csrf-token': session.csrfToken
      })
    }
  };
}

async function run() {
  const password = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const contract = configureCredential({
    issuedAt: new Date(now - 60 * 1000),
    expiresAt: new Date(now + 60 * 60 * 1000),
    password
  });
  const {
    authenticateIssuer,
    getAdminMe,
    inspectReleaseSmokeCredential,
    loginAdmin
  } = require('../src/rbac-service');

  assert.equal(inspectReleaseSmokeCredential().active, true);
  await assert.rejects(loginAdmin({
    tenantId: 'platform',
    accountId: contract.accountId,
    password: `${password}-wrong`
  }), (error) => error.code === 'AUTH_REQUIRED');

  const session = await loginAdmin({
    tenantId: 'platform',
    accountId: contract.accountId,
    password
  });
  assert.equal(session.releaseSmoke, true);
  assert.deepEqual(session.permissions, []);
  assert.equal(session.allTenants, false);

  const me = await getAdminMe(requestFor(session));
  assert.equal(me.identity.authType, 'release_smoke');
  assert.equal(me.identity.tenantId, 'platform');
  assert.deepEqual(me.identity.permissions, []);
  await assert.rejects(
    authenticateIssuer(requestFor(session), new URL('https://admin.example.com/admin/api/system'), 'platform.release.view'),
    (error) => error.code === 'RBAC_FORBIDDEN'
  );

  configureCredential({
    issuedAt: new Date(now - 3 * 60 * 1000),
    expiresAt: new Date(now - 60 * 1000),
    password,
    credentialId: contract.credentialId
  });
  assert.equal(inspectReleaseSmokeCredential().active, false);
  await assert.rejects(getAdminMe(requestFor(session)), (error) => error.code === 'SESSION_EXPIRED');

  await fs.rm(temporaryDirectory, { recursive: true, force: true });
  process.stdout.write('Release-scoped smoke authentication tests passed.\n');
}

run().catch(async (error) => {
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
  console.error(error);
  process.exitCode = 1;
});
