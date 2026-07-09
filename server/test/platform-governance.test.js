const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-platform-governance-${Date.now()}`);
process.env.STORAGE_BACKEND = 'sqlite';
process.env.SQLITE_DB_FILE = path.join(temporaryDirectory, 'store.sqlite');
process.env.LOCAL_STORAGE_DIR = path.join(temporaryDirectory, 'objects');
process.env.FILE_STORAGE_PROVIDER = 'local';
process.env.DATA_FILE = path.join(temporaryDirectory, 'legacy-store.json');
process.env.ADMIN_KEY = '';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';

const { createServer } = require('../src/server');
const { closeSqliteStore } = require('../src/db/sqlite-store');
const { updateBusinessState } = require('../src/repositories/business-repository');
const {
  PLATFORM_RELEASE_ROLE,
  ROLE_PERMISSIONS,
  hashPassword
} = require('../src/rbac-service');
const { acceptTenantInvitation } = require('../src/tenant-ops-service');
const { defaultComplianceCatalog } = require('../../utils/compliance-rules');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function login(baseUrl, tenantId, accountId, password) {
  const result = await request(baseUrl, '/admin/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tenantId, accountId, password })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return {
    result,
    headers: adminHeaders(adminSessionFromLogin(result), 'POST', { 'Content-Type': 'application/json' })
  };
}

async function run() {
  const tenantId = 'tenant-governance-test';
  const platformPassword = 'PlatformPass123!';
  const ownerPassword = 'OwnerPass123!';
  const capabilityKey = 'a'.repeat(64);
  const ownerPasswordHash = await hashPassword(ownerPassword);

  const seed = spawnSync(process.execPath, ['src/db/seed-admin.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      ADMIN_TENANT_ID: 'platform',
      ADMIN_ACCOUNT: 'release-manager',
      ADMIN_PASSWORD: platformPassword,
      ADMIN_DISPLAY_NAME: '平台发布负责人',
      ADMIN_ROLE: PLATFORM_RELEASE_ROLE
    },
    encoding: 'utf8'
  });
  assert.equal(seed.status, 0, seed.stderr);
  const seedResult = JSON.parse(seed.stdout);
  assert.equal(seedResult.role, PLATFORM_RELEASE_ROLE);
  assert.equal(seedResult.login.password, undefined);
  assert.equal(seed.stdout.includes(platformPassword), false);

  const unsafeProductionSeed = spawnSync(process.execPath, ['src/db/seed-admin.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ADMIN_TENANT_ID: 'platform',
      ADMIN_ACCOUNT: 'unsafe-owner',
      ADMIN_PASSWORD: platformPassword,
      ADMIN_DISPLAY_NAME: '不允许的生产租户管理员',
      ADMIN_ROLE: 'tenant_owner'
    },
    encoding: 'utf8'
  });
  assert.notEqual(unsafeProductionSeed.status, 0);
  assert.match(unsafeProductionSeed.stderr, /生产种子命令仅允许/);

  const defaultProductionSeed = spawnSync(process.execPath, ['src/db/seed-admin.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ADMIN_TENANT_ID: '',
      ADMIN_ACCOUNT: '',
      ADMIN_PASSWORD: '',
      ADMIN_DISPLAY_NAME: '',
      ADMIN_ROLE: ''
    },
    encoding: 'utf8'
  });
  assert.notEqual(defaultProductionSeed.status, 0);
  assert.match(defaultProductionSeed.stderr, /必须显式配置 ADMIN_TENANT_ID/);

  const invalidSeed = spawnSync(process.execPath, ['src/db/seed-admin.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      ADMIN_TENANT_ID: tenantId,
      ADMIN_ACCOUNT: 'invalid-release-manager',
      ADMIN_PASSWORD: platformPassword,
      ADMIN_ROLE: PLATFORM_RELEASE_ROLE
    },
    encoding: 'utf8'
  });
  assert.notEqual(invalidSeed.status, 0);

  await updateBusinessState((store) => {
    const now = new Date().toISOString();
    store.tenants = store.tenants || {};
    store.tenantMembers = store.tenantMembers || [];
    store.roles = store.roles || [];
    store.memberRoles = store.memberRoles || [];
    store.tenantInvitations = store.tenantInvitations || [];
    store.tenants[tenantId] = { id: tenantId, name: '治理测试租户', status: 'active', createdAt: now, updatedAt: now };

    const ownerRoleId = `${tenantId}:tenant_owner`;
    store.roles.push({ id: ownerRoleId, tenantId, name: 'tenant_owner', permissions: ROLE_PERMISSIONS.tenant_owner, createdAt: now, updatedAt: now });
    const ownerMember = {
      id: 'member_tenant_owner', tenantId, accountId: 'tenant-owner', displayName: '租户负责人',
      status: 'active', passwordHash: ownerPasswordHash, createdAt: now, updatedAt: now
    };
    store.tenantMembers.push(ownerMember);
    store.memberRoles.push({ id: 'member_role_owner', tenantId, memberId: ownerMember.id, roleId: ownerRoleId, createdAt: now });
    store.invoiceRequests = store.invoiceRequests || [];
    store.invoiceRequests.push({
      id: 'request_sensitive_candidate',
      tenantId,
      buyer: { companyName: '不应泄露的购方名称' },
      totalAmount: '999.99',
      executionDecision: {
        capabilityKey,
        binding: {
          regionKey: 'jiangsu-suzhou',
          invoiceType: '增值税电子普通发票',
          businessScenario: 'normal',
          actionType: 'blue',
          tenantId,
          buyerName: '不应泄露的购方名称'
        }
      }
    });
    store.opsRunReports = [{
      id: 'ops_report_platform', type: 'backup', status: 'pass', summary: '备份脚本执行通过', detail: {}, createdBy: 'backup-script', createdAt: now
    }];
    store.tenantSettings = store.tenantSettings || {};
    store.tenantSettings[tenantId] = {
      automationPolicy: { enabled: true, status: 'active', expiresAt: '2026-12-31T00:00:00.000Z' },
      providerModes: { paymentMode: 'wechat', issuerMode: 'http' }
    };
    store.tenantInvitations.push({
      id: 'legacy_platform_invite', tenantId, accountId: 'legacy-platform', displayName: '遗留邀请',
      roles: [PLATFORM_RELEASE_ROLE], inviteCode: 'legacy-code', status: 'active',
      expiresAt: new Date(Date.now() + 60_000).toISOString(), createdAt: now, updatedAt: now
    });
    return true;
  });

  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const platform = await login(baseUrl, 'platform', 'release-manager', platformPassword);
    const owner = await login(baseUrl, tenantId, 'tenant-owner', ownerPassword);
    assert.equal(platform.result.data.allTenants, true);
    assert.deepEqual(platform.result.data.permissions.sort(), ['platform.release.manage', 'platform.release.view']);
    assert.equal(owner.result.data.permissions.includes('menu.manage'), false);
    assert.equal(owner.result.data.permissions.includes('compliance.reference.view'), true);

    const me = await request(baseUrl, '/admin/auth/me', { headers: platform.headers });
    assert.equal(me.response.status, 200);
    assert.equal(me.data.identity.allTenants, true);

    const readiness = await request(baseUrl, '/admin/api/system/production-readiness?strict=1', { headers: platform.headers });
    assert.equal(readiness.response.status, 200, JSON.stringify(readiness.data));
    assert.ok(readiness.data.checks.every((check) => check.category && check.owner));

    const capabilities = await request(baseUrl, '/admin/api/automation/capabilities', { headers: platform.headers });
    assert.equal(capabilities.response.status, 200);
    assert.deepEqual(capabilities.data.states, ['not_configured', 'precheck', 'verified', 'auto_open', 'paused']);
    assert.deepEqual(capabilities.data.transitions.not_configured, ['precheck', 'paused']);
    assert.equal(capabilities.data.capabilities.length, 1);
    assert.equal(capabilities.data.capabilities[0].count, 1);
    assert.equal(capabilities.data.capabilities[0].binding.tenantId, undefined);
    assert.equal(capabilities.data.capabilities[0].binding.buyerName, undefined);
    assert.equal(JSON.stringify(capabilities.data).includes('不应泄露的购方名称'), false);

    const reports = await request(baseUrl, '/admin/api/ops/reports', { headers: platform.headers });
    assert.equal(reports.response.status, 200);
    assert.equal(reports.data.reports.length, 1);

    const businessRequests = await request(baseUrl, '/issuer/api/requests', { headers: platform.headers });
    assert.equal(businessRequests.response.status, 403);
    assert.equal(businessRequests.data.code, 'RBAC_FORBIDDEN');

    const forbiddenRuleImport = await request(baseUrl, '/issuer/api/compliance/rules/import', {
      method: 'POST', headers: owner.headers, body: JSON.stringify({ catalog: defaultComplianceCatalog() })
    });
    assert.equal(forbiddenRuleImport.response.status, 403);
    assert.equal(forbiddenRuleImport.data.code, 'RBAC_FORBIDDEN');

    const platformRuleImport = await request(baseUrl, '/issuer/api/compliance/rules/import', {
      method: 'POST', headers: platform.headers, body: JSON.stringify({ catalog: defaultComplianceCatalog() })
    });
    assert.equal(platformRuleImport.response.status, 200, JSON.stringify(platformRuleImport.data));
    assert.equal(platformRuleImport.data.taxPolicyRules
      .find((rule) => rule.id === 'small-scale-real-estate-lease-2026').defaultTaxRate, '3%');

    const currentTaxPolicies = await request(baseUrl, '/issuer/api/tax-policies', { headers: owner.headers });
    assert.equal(currentTaxPolicies.response.status, 200);
    const forbiddenTaxPolicyUpdate = await request(baseUrl, '/issuer/api/tax-policies', {
      method: 'PUT', headers: owner.headers, body: JSON.stringify({ rules: currentTaxPolicies.data.rules })
    });
    assert.equal(forbiddenTaxPolicyUpdate.response.status, 403);
    assert.equal(forbiddenTaxPolicyUpdate.data.code, 'RBAC_FORBIDDEN');
    const platformTaxPolicyUpdate = await request(baseUrl, '/issuer/api/tax-policies', {
      method: 'PUT', headers: platform.headers, body: JSON.stringify({ rules: currentTaxPolicies.data.rules })
    });
    assert.equal(platformTaxPolicyUpdate.response.status, 200, JSON.stringify(platformTaxPolicyUpdate.data));

    const currentInvoiceMenu = await request(baseUrl, '/issuer/api/invoice-menu', { headers: owner.headers });
    assert.equal(currentInvoiceMenu.response.status, 200, JSON.stringify(currentInvoiceMenu.data));
    const forbiddenInvoiceMenuUpdate = await request(baseUrl, '/issuer/api/invoice-menu', {
      method: 'PUT',
      headers: owner.headers,
      body: JSON.stringify({
        categories: currentInvoiceMenu.data.menu.categories,
        items: currentInvoiceMenu.data.menu.items
      })
    });
    assert.equal(forbiddenInvoiceMenuUpdate.response.status, 403);
    assert.equal(forbiddenInvoiceMenuUpdate.data.code, 'RBAC_FORBIDDEN');
    const platformInvoiceMenuUpdate = await request(baseUrl, '/issuer/api/invoice-menu', {
      method: 'PUT',
      headers: platform.headers,
      body: JSON.stringify({
        categories: currentInvoiceMenu.data.menu.categories,
        items: currentInvoiceMenu.data.menu.items
      })
    });
    assert.equal(platformInvoiceMenuUpdate.response.status, 200, JSON.stringify(platformInvoiceMenuUpdate.data));

    const currentTaxMappings = await request(baseUrl, '/issuer/api/tax-mappings', { headers: owner.headers });
    assert.equal(currentTaxMappings.response.status, 200, JSON.stringify(currentTaxMappings.data));
    const forbiddenTaxMappingUpdate = await request(baseUrl, '/issuer/api/tax-mappings', {
      method: 'PUT',
      headers: owner.headers,
      body: JSON.stringify({ mappings: currentTaxMappings.data.mappings })
    });
    assert.equal(forbiddenTaxMappingUpdate.response.status, 403);
    assert.equal(forbiddenTaxMappingUpdate.data.code, 'RBAC_FORBIDDEN');
    const platformTaxMappingUpdate = await request(baseUrl, '/issuer/api/tax-mappings', {
      method: 'PUT',
      headers: platform.headers,
      body: JSON.stringify({ mappings: currentTaxMappings.data.mappings })
    });
    assert.equal(platformTaxMappingUpdate.response.status, 200, JSON.stringify(platformTaxMappingUpdate.data));

    const forbiddenArchiveWrite = await request(baseUrl, '/admin/api/files/archive-jobs/run', {
      method: 'POST', headers: owner.headers, body: JSON.stringify({ fileIds: [] })
    });
    assert.equal(forbiddenArchiveWrite.response.status, 403);
    assert.equal(forbiddenArchiveWrite.data.code, 'RBAC_FORBIDDEN');

    const managedStatusUpdate = await request(baseUrl, '/issuer/api/tax-policies', {
      method: 'PUT',
      headers: platform.headers,
      body: JSON.stringify({
        rules: currentTaxPolicies.data.rules.map((rule) => (
          rule.id === 'small-scale-real-estate-lease-2026'
            ? { ...rule, verificationStatus: 'verified' }
            : rule
        ))
      })
    });
    assert.equal(managedStatusUpdate.response.status, 409);
    assert.equal(managedStatusUpdate.data.code, 'TAX_POLICY_BASELINE_STATUS_MANAGED');
    const forbiddenActivation = await request(baseUrl, '/admin/api/system/tax-policy-baseline/activate', {
      method: 'POST', headers: owner.headers
    });
    assert.equal(forbiddenActivation.response.status, 403);
    assert.equal(forbiddenActivation.data.code, 'RBAC_FORBIDDEN');
    const unsignedActivation = await request(baseUrl, '/admin/api/system/tax-policy-baseline/activate', {
      method: 'POST', headers: platform.headers
    });
    assert.equal(unsignedActivation.response.status, 409);
    assert.equal(unsignedActivation.data.code, 'TAX_POLICY_BASELINE_APPROVAL_REQUIRED');
    const missingBaselineTaxPolicyUpdate = await request(baseUrl, '/issuer/api/tax-policies', {
      method: 'PUT',
      headers: platform.headers,
      body: JSON.stringify({
        rules: currentTaxPolicies.data.rules.filter((rule) => rule.id !== 'small-scale-real-estate-lease-2026')
      })
    });
    assert.equal(missingBaselineTaxPolicyUpdate.response.status, 400);
    assert.equal(missingBaselineTaxPolicyUpdate.data.code, 'TAX_POLICY_RULE_INVALID');

    for (const pathname of [
      '/admin/api/system/production-readiness?strict=1',
      '/admin/api/automation/capabilities',
      '/admin/api/ops/reports'
    ]) {
      const forbidden = await request(baseUrl, pathname, { headers: owner.headers });
      assert.equal(forbidden.response.status, 403, pathname);
      assert.equal(forbidden.data.code, 'RBAC_FORBIDDEN');
    }

    const subscription = await request(baseUrl, '/admin/api/tenant/subscription?tenantId=other-tenant', { headers: owner.headers });
    assert.equal(subscription.response.status, 200);
    assert.equal(subscription.data.subscription.tenantId, tenantId);
    assert.equal(subscription.data.subscription.automationPolicy.enabled, true);
    assert.equal(subscription.data.subscription.runtime.issuerMode, 'http');

    const platformSubscription = await request(baseUrl, '/admin/api/tenant/subscription', { headers: platform.headers });
    assert.equal(platformSubscription.response.status, 403);

    const seedOnlyMember = await request(baseUrl, '/admin/api/members', {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({ accountId: 'forbidden-platform', password: 'Forbidden123!', roles: [PLATFORM_RELEASE_ROLE] })
    });
    assert.equal(seedOnlyMember.response.status, 403);
    assert.equal(seedOnlyMember.data.code, 'PLATFORM_ROLE_SEED_ONLY');

    const normalMember = await request(baseUrl, '/admin/api/members', {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({ accountId: 'normal-issuer', password: 'NormalPass123!', roles: ['issuer'] })
    });
    assert.equal(normalMember.response.status, 201);
    const forbiddenRoleUpdate = await request(baseUrl, `/admin/api/members/${normalMember.data.member.id}`, {
      method: 'PATCH',
      headers: owner.headers,
      body: JSON.stringify({ roles: [PLATFORM_RELEASE_ROLE] })
    });
    assert.equal(forbiddenRoleUpdate.response.status, 403);
    assert.equal(forbiddenRoleUpdate.data.code, 'PLATFORM_ROLE_SEED_ONLY');

    const forbiddenInvitation = await request(baseUrl, '/admin/api/tenant/invitations', {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({ accountId: 'invite-platform', roles: [PLATFORM_RELEASE_ROLE] })
    });
    assert.equal(forbiddenInvitation.response.status, 403);
    assert.equal(forbiddenInvitation.data.code, 'PLATFORM_ROLE_SEED_ONLY');

    await assert.rejects(
      acceptTenantInvitation({ accountId: 'legacy-platform' }, {
        invitationId: 'legacy_platform_invite', inviteCode: 'legacy-code', password: 'LegacyPass123!'
      }),
      (error) => error.code === 'PLATFORM_ROLE_SEED_ONLY'
    );

    const precheck = await request(baseUrl, '/admin/api/automation/capabilities', {
      method: 'PUT', headers: platform.headers, body: JSON.stringify({ capabilityKey, status: 'precheck' })
    });
    assert.equal(precheck.response.status, 200, JSON.stringify(precheck.data));

    const missingEvidence = await request(baseUrl, '/admin/api/automation/capabilities', {
      method: 'PUT', headers: platform.headers, body: JSON.stringify({ capabilityKey, status: 'verified' })
    });
    assert.equal(missingEvidence.response.status, 409);
    assert.equal(missingEvidence.data.code, 'CAPABILITY_EVIDENCE_REQUIRED');

    const evidence = { evidenceReference: 'https://evidence.example.test/capability', evidenceHash: 'b'.repeat(64) };
    const verified = await request(baseUrl, '/admin/api/automation/capabilities', {
      method: 'PUT', headers: platform.headers, body: JSON.stringify({ capabilityKey, status: 'verified', ...evidence })
    });
    assert.equal(verified.response.status, 200, JSON.stringify(verified.data));

    const openMissingEvidence = await request(baseUrl, '/admin/api/automation/capabilities', {
      method: 'PUT', headers: platform.headers, body: JSON.stringify({ capabilityKey, status: 'auto_open' })
    });
    assert.equal(openMissingEvidence.response.status, 409);
    assert.equal(openMissingEvidence.data.code, 'CAPABILITY_EVIDENCE_REQUIRED');

    const opened = await request(baseUrl, '/admin/api/automation/capabilities', {
      method: 'PUT', headers: platform.headers, body: JSON.stringify({ capabilityKey, status: 'auto_open', ...evidence })
    });
    assert.equal(opened.response.status, 200, JSON.stringify(opened.data));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    closeSqliteStore();
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }

  console.log('platform-governance.test.js passed');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
