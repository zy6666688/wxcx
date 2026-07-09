const crypto = require('node:crypto');
const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { appendAuditEventInStore } = require('./audit-event-service');
const { isSampleOnlyBuild } = require('./runtime-artifact-contract');
const devAdminKeyAuth = isSampleOnlyBuild()
  ? null
  : require('./full/dev-admin-key-auth');

const PLATFORM_TENANT_ID = 'platform';
const PLATFORM_RELEASE_ROLE = 'platform_release_manager';
const PLATFORM_ONBOARDING_ROLE = 'platform_onboarding_reviewer';
const RELEASE_SMOKE_ROLE = 'release_smoke';
const ADMIN_SESSION_COOKIE = '__Host-quchuang_admin_session';
const RELEASE_SMOKE_MAX_TTL_MS = 4 * 60 * 60 * 1000;
const SAMPLE_ONLY_PERMISSIONS = new Set([
  'invoice.request.create',
  'invoice.request.view_own',
  'invoice.request.view_tenant',
  'invoice.request.review',
  'invoice.request.export',
  'seller_profile.manage',
  'seller_profile.review',
  'buyer_company.manage',
  'compliance.reference.view',
  'member.manage',
  'audit.view',
  'ops.metadata.view',
  'platform.release.view',
  'platform.release.manage'
]);

const ROLE_PERMISSIONS = {
  tenant_owner: [
    'invoice.request.create',
    'invoice.request.view_own',
    'invoice.request.view_tenant',
    'invoice.request.review',
    'invoice.request.issue',
    'invoice.request.manual_intervene',
    'invoice.request.reject',
    'invoice.request.retry',
    'invoice.request.export',
    'invoice.inventory.manage',
    'tax_reporting.manage',
    'seller_profile.manage',
    'buyer_company.manage',
    'compliance.reference.view',
    'member.manage',
    'payment.manage',
    'provider.manage',
    'audit.view'
  ],
  finance_manager: [
    'invoice.request.view_tenant',
    'invoice.request.review',
    'invoice.request.issue',
    'invoice.request.manual_intervene',
    'invoice.request.reject',
    'invoice.request.retry',
    'invoice.request.export',
    'invoice.inventory.manage',
    'tax_reporting.manage',
    'seller_profile.manage',
    'buyer_company.manage',
    'compliance.reference.view',
    'payment.manage',
    'provider.manage',
    'audit.view'
  ],
  issuer: [
    'invoice.request.view_tenant',
    'invoice.request.issue',
    'invoice.request.retry',
    'invoice.request.export'
  ],
  manual_intervention_operator: [
    'invoice.request.view_tenant',
    'invoice.request.issue',
    'invoice.request.manual_intervene',
    'invoice.request.retry',
    'invoice.request.export'
  ],
  reviewer: [
    'invoice.request.view_tenant',
    'invoice.request.review',
    'invoice.request.reject',
    'audit.view'
  ],
  support: [
    'ops.metadata.view'
  ],
  [PLATFORM_RELEASE_ROLE]: [
    'platform.release.view',
    'platform.release.manage'
  ],
  [PLATFORM_ONBOARDING_ROLE]: [
    'seller_profile.review'
  ],
  client_user: [
    'invoice.request.create',
    'invoice.request.view_own'
  ]
};

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function releaseSmokeContractSha256(contract = {}) {
  return hash(JSON.stringify({
    accountId: String(contract.accountId || ''),
    credentialId: String(contract.credentialId || ''),
    expiresAt: String(contract.expiresAt || ''),
    issuedAt: String(contract.issuedAt || ''),
    passwordSha256: String(contract.passwordSha256 || '').toLowerCase()
  }));
}

function inspectReleaseSmokeCredential(environment = process.env, now = Date.now()) {
  const enabled = String(environment.NODE_ENV || '').trim() === 'production'
    && String(environment.PRODUCT_MODE || '').trim() === 'sample_only'
    && String(environment.BUILD_CHANNEL || '').trim() === 'production_sample_only';
  if (!enabled) return { configured: false, valid: true, active: false };
  const credentialId = String(environment.RELEASE_SMOKE_CREDENTIAL_ID || '').trim();
  const accountId = String(environment.RELEASE_SMOKE_ACCOUNT_ID || '').trim();
  const issuedAt = String(environment.RELEASE_SMOKE_ISSUED_AT || '').trim();
  const expiresAt = String(environment.RELEASE_SMOKE_EXPIRES_AT || '').trim();
  const passwordSha256 = String(environment.RELEASE_SMOKE_PASSWORD_SHA256 || '').trim().toLowerCase();
  const expectedContractSha256 = String(environment.RELEASE_SMOKE_CONTRACT_SHA256 || '').trim().toLowerCase();
  const issuedMs = Date.parse(issuedAt);
  const expiresMs = Date.parse(expiresAt);
  const contract = { credentialId, accountId, issuedAt, expiresAt, passwordSha256 };
  const contractSha256 = releaseSmokeContractSha256(contract);
  const valid = /^[A-Za-z0-9_-]{20,80}$/.test(credentialId)
    && accountId === `release-smoke-${credentialId}`
    && /^[a-f0-9]{64}$/.test(passwordSha256)
    && /^[a-f0-9]{64}$/.test(expectedContractSha256)
    && contractSha256 === expectedContractSha256
    && Number.isFinite(issuedMs) && Number.isFinite(expiresMs)
    && expiresMs > issuedMs
    && expiresMs - issuedMs <= RELEASE_SMOKE_MAX_TTL_MS;
  return {
    configured: Boolean(credentialId || accountId || issuedAt || expiresAt || passwordSha256 || expectedContractSha256),
    valid,
    active: valid && issuedMs <= now + 5 * 60 * 1000 && expiresMs > now,
    ...contract,
    contractSha256,
    issuedMs,
    expiresMs
  };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('base64url');
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, 64, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(`scrypt:${salt}:${derivedKey.toString('base64url')}`);
    });
  });
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return Promise.resolve(false);
  const [, salt, digest] = parts;
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), salt, 64, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(crypto.timingSafeEqual(
        Buffer.from(digest, 'base64url'),
        Buffer.from(derivedKey.toString('base64url'), 'base64url')
      ));
    });
  });
}

function createTemporaryPassword() {
  return `Tmp-${crypto.randomBytes(6).toString('base64url')}`;
}

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxLength = 120) {
  return String(value || '').trim().slice(0, maxLength);
}

function cookieValue(request, name) {
  const values = String(request.headers.cookie || '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`))
    .map((part) => part.slice(name.length + 1));
  return values.length === 1 ? values[0] : '';
}

function constantTimeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left || ''));
  const rightBuffer = Buffer.from(String(right || ''));
  return leftBuffer.length === rightBuffer.length
    && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function assertAdminCsrf(request, session) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(String(request.method || '').toUpperCase())) return;
  const supplied = String(request.headers['x-csrf-token'] || '');
  if (!supplied || !constantTimeEqual(supplied, session.csrfToken)) {
    throw Object.assign(new Error('CSRF 校验失败'), { statusCode: 403, code: 'CSRF_INVALID' });
  }
}

function adminSessionCookie(session) {
  const maxAge = Math.max(0, Math.floor((Number(session.expiresAt) - Date.now()) / 1000));
  return `${ADMIN_SESSION_COOKIE}=${session.token}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Strict`;
}

function clearAdminSessionCookie() {
  return `${ADMIN_SESSION_COOKIE}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=Strict`;
}

function publicAdminSession(session) {
  return {
    expiresAt: session.expiresAt,
    csrfToken: session.csrfToken,
    member: session.member,
    permissions: session.permissions,
    allTenants: session.allTenants,
    ...(session.demoAuth ? { demoAuth: true } : {})
  };
}

function validateAssignableRoles(input = [], currentRoles = []) {
  const roles = Array.from(new Set(input.map((role) => cleanText(role, 80)).filter(Boolean)));
  if (roles.some((role) => !Object.prototype.hasOwnProperty.call(ROLE_PERMISSIONS, role))) {
    throw Object.assign(new Error('成员角色不支持'), { statusCode: 400, code: 'RBAC_ROLE_INVALID' });
  }
  if (roles.some((role) => [PLATFORM_RELEASE_ROLE, PLATFORM_ONBOARDING_ROLE].includes(role))) {
    throw Object.assign(new Error('平台角色只能通过受控种子命令创建'), {
      statusCode: 403,
      code: 'PLATFORM_ROLE_SEED_ONLY'
    });
  }
  if (roles.includes('support') && roles.length !== 1) {
    throw Object.assign(new Error('客服角色只能单独使用，不能同时授予业务内容权限'), {
      statusCode: 400,
      code: 'SUPPORT_ROLE_EXCLUSIVE'
    });
  }
  if (currentRoles.includes('support') && !(roles.length === 1 && roles[0] === 'support')) {
    throw Object.assign(new Error('客服账号不能直接提升为业务角色；请使用单独账号和审批授权'), {
      statusCode: 409,
      code: 'SUPPORT_ROLE_PROMOTION_FORBIDDEN'
    });
  }
  return roles;
}

function ensureDefaults(store, tenantId = 'default') {
  store.tenants = store.tenants || {};
  store.tenantMembers = store.tenantMembers || [];
  store.roles = store.roles || [];
  store.memberRoles = store.memberRoles || [];
  store.adminSessions = store.adminSessions || {};

  if (!store.tenants[tenantId]) {
    store.tenants[tenantId] = {
      id: tenantId,
      name: tenantId === 'default' ? '默认租户' : tenantId,
      status: 'active',
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
  }

  Object.entries(ROLE_PERMISSIONS).forEach(([roleName, permissions]) => {
    if ([PLATFORM_RELEASE_ROLE, PLATFORM_ONBOARDING_ROLE].includes(roleName) && tenantId !== PLATFORM_TENANT_ID) return;
    const roleId = `${tenantId}:${roleName}`;
    const role = store.roles.find((item) => item.id === roleId);
    if (role) {
      role.permissions = permissions;
      role.updatedAt = nowIso();
    } else {
      store.roles.push({
        id: roleId,
        tenantId,
        name: roleName,
        permissions,
        createdAt: nowIso(),
        updatedAt: nowIso()
      });
    }
  });
}

function publicMember(member, roles = []) {
  return {
    id: member.id,
    tenantId: member.tenantId,
    accountId: member.accountId,
    displayName: member.displayName,
    status: member.status,
    roles,
    createdAt: member.createdAt,
    updatedAt: member.updatedAt
  };
}

function getMemberRoles(store, memberId) {
  const roleIds = (store.memberRoles || [])
    .filter((item) => item.memberId === memberId)
    .map((item) => item.roleId);
  return (store.roles || [])
    .filter((role) => roleIds.includes(role.id))
    .map((role) => role.name);
}

function permissionsForRoles(roleNames, tenantId = '') {
  const permissions = Array.from(new Set(
    roleNames
      .filter((roleName) => ![PLATFORM_RELEASE_ROLE, PLATFORM_ONBOARDING_ROLE].includes(roleName) || tenantId === PLATFORM_TENANT_ID)
      .flatMap((roleName) => ROLE_PERMISSIONS[roleName] || [])
  ));
  return config.productMode === 'sample_only'
    ? permissions.filter((permission) => SAMPLE_ONLY_PERMISSIONS.has(permission))
    : permissions;
}

function isPlatformReleaseManager(tenantId, roleNames = []) {
  return tenantId === PLATFORM_TENANT_ID && roleNames.includes(PLATFORM_RELEASE_ROLE);
}

function isPlatformOnboardingReviewer(tenantId, roleNames = []) {
  return tenantId === PLATFORM_TENANT_ID && roleNames.includes(PLATFORM_ONBOARDING_ROLE);
}

function assertTenantOwnerMemberInStore(store, identity = {}) {
  const tenantId = cleanText(identity.tenantId, 80);
  const accountId = cleanText(identity.accountId, 120);
  if (!tenantId || !accountId || tenantId === PLATFORM_TENANT_ID) {
    throw Object.assign(new Error('当前微信账号不能配置中控台登录'), {
      statusCode: 403,
      code: 'CONTROL_CENTER_ACCESS_FORBIDDEN'
    });
  }
  const member = (store.tenantMembers || []).find((item) => (
    item.tenantId === tenantId
    && item.accountId === accountId
    && item.status === 'active'
  ));
  const roles = member ? getMemberRoles(store, member.id) : [];
  if (!member || !roles.includes('tenant_owner')) {
    throw Object.assign(new Error('仅当前租户负责人可以配置自己的中控台登录'), {
      statusCode: 403,
      code: 'CONTROL_CENTER_ACCESS_FORBIDDEN'
    });
  }
  return { member, roles, tenantId, accountId };
}

function controlCenterUrl() {
  const host = String(process.env.ADMIN_HOST || '').trim().toLowerCase();
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return '';
  return `https://${host}/issuer`;
}

function publicControlCenterAccess(member) {
  return {
    tenantId: member.tenantId,
    accountId: member.accountId,
    role: 'tenant_owner',
    controlCenterUrl: controlCenterUrl(),
    hasPassword: Boolean(member.passwordHash),
    passwordUpdatedAt: member.passwordUpdatedAt || ''
  };
}

function validateControlCenterPassword(input = {}, identity = {}) {
  for (const field of ['tenantId', 'accountId', 'memberId', 'roles']) {
    if (Object.prototype.hasOwnProperty.call(input, field)) {
      throw Object.assign(new Error('此接口只能设置当前微信账号自己的中控台密码'), {
        statusCode: 400,
        code: 'SELF_SERVICE_SCOPE_FORBIDDEN'
      });
    }
  }
  const password = typeof input.password === 'string' ? input.password : '';
  const categoryCount = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/]
    .filter((pattern) => pattern.test(password)).length;
  const normalized = password.toLowerCase();
  const containsIdentity = [identity.accountId, identity.tenantId]
    .map((value) => String(value || '').trim().toLowerCase())
    .filter((value) => value.length >= 4)
    .some((value) => normalized.includes(value));
  if (password.length < 12 || password.length > 128
    || /\s/.test(password)
    || categoryCount < 3
    || containsIdentity
    || /(password|qwerty|123456|admin)/i.test(password)) {
    throw Object.assign(new Error('密码需为 12 至 128 位，至少包含大写字母、小写字母、数字、特殊字符中的三类，且不能含账号或常见弱密码'), {
      statusCode: 400,
      code: 'CONTROL_CENTER_PASSWORD_WEAK'
    });
  }
  return password;
}

async function getOwnControlCenterAccess(identity = {}) {
  const store = await readBusinessState();
  const { member } = assertTenantOwnerMemberInStore(store, identity);
  return { access: publicControlCenterAccess(member) };
}

async function setOwnControlCenterPassword(identity = {}, input = {}) {
  const password = validateControlCenterPassword(input, identity);
  const passwordHash = await hashPassword(password);
  return updateBusinessState((store) => {
    const { member, tenantId, accountId } = assertTenantOwnerMemberInStore(store, identity);
    const action = member.passwordHash
      ? 'control_center_password_reset'
      : 'control_center_password_created';
    const changedAt = nowIso();
    member.passwordHash = passwordHash;
    member.passwordUpdatedAt = changedAt;
    member.updatedBy = accountId;
    member.updatedAt = changedAt;
    let revokedSessionCount = 0;
    Object.entries(store.adminSessions || {}).forEach(([tokenHash, session]) => {
      if (session.memberId === member.id) {
        delete store.adminSessions[tokenHash];
        revokedSessionCount += 1;
      }
    });
    appendAuditEventInStore(store, {
      tenantId,
      accountId,
      actorRole: 'tenant_owner',
      action,
      targetType: 'tenant_member_credential',
      targetId: accountId,
      requestId: input.requestId,
      metadata: {
        authSurface: 'issuer',
        revokedSessionCount
      }
    });
    return { access: publicControlCenterAccess(member) };
  });
}

function ensureClientTenantInStore(store, identity = {}) {
  const tenantId = cleanText(identity.tenantId, 80);
  const accountId = cleanText(identity.accountId, 120);
  if (!tenantId || !accountId) {
    throw Object.assign(new Error('客户端账号缺少租户身份'), { statusCode: 500, code: 'CLIENT_TENANT_IDENTITY_INVALID' });
  }
  ensureDefaults(store, tenantId);
  const tenant = store.tenants[tenantId];
  if (!tenant.onboardingStatus) tenant.onboardingStatus = 'agreements_required';
  tenant.updatedAt = nowIso();
  let member = store.tenantMembers.find((item) => item.tenantId === tenantId && item.accountId === accountId);
  if (!member) {
    member = {
      id: createId('member'),
      tenantId,
      accountId,
      displayName: cleanText(identity.displayName || accountId, 120),
      status: 'active',
      passwordHash: '',
      passwordUpdatedAt: '',
      createdBy: accountId,
      updatedBy: accountId,
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    store.tenantMembers.push(member);
  }
  const roleId = `${tenantId}:tenant_owner`;
  if (!store.memberRoles.some((item) => item.memberId === member.id && item.roleId === roleId)) {
    store.memberRoles.push({
      id: createId('member_role'),
      tenantId,
      memberId: member.id,
      roleId,
      createdAt: nowIso()
    });
  }
  return { member, tenant };
}

function createAdminSessionInStore(store, member, input = {}) {
  const tenantId = cleanText(input.tenantId || 'default', 80) || 'default';
  const token = crypto.randomBytes(32).toString('base64url');
  const csrfToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hash(token);
  const expiresAt = Date.now() + config.sessionTtlMs;
  store.adminSessions[tokenHash] = {
    tokenHash,
    tenantId: member.tenantId || tenantId,
    accountId: member.accountId,
    memberId: member.id,
    createdAt: Date.now(),
    expiresAt,
    csrfToken
  };
  const roles = getMemberRoles(store, member.id);
  return {
    token,
    csrfToken,
    expiresAt,
    member: publicMember(member, roles),
    permissions: permissionsForRoles(roles, member.tenantId),
    allTenants: isPlatformReleaseManager(member.tenantId, roles)
  };
}

function createReleaseSmokeSessionInStore(store, credential) {
  ensureDefaults(store, PLATFORM_TENANT_ID);
  const token = crypto.randomBytes(32).toString('base64url');
  const csrfToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hash(token);
  const expiresAt = Math.min(credential.expiresMs, Date.now() + config.sessionTtlMs);
  const member = {
    id: `release-smoke:${credential.credentialId}`,
    tenantId: PLATFORM_TENANT_ID,
    accountId: credential.accountId,
    displayName: 'Release gateway smoke',
    status: 'active',
    createdAt: credential.issuedAt,
    updatedAt: credential.issuedAt
  };
  store.adminSessions[tokenHash] = {
    tokenHash,
    tenantId: PLATFORM_TENANT_ID,
    accountId: credential.accountId,
    memberId: member.id,
    releaseSmokeCredentialId: credential.credentialId,
    createdAt: Date.now(),
    expiresAt,
    csrfToken
  };
  return {
    token,
    csrfToken,
    expiresAt,
    member: publicMember(member, [RELEASE_SMOKE_ROLE]),
    permissions: [],
    allTenants: false,
    releaseSmoke: true
  };
}

async function loginWithReleaseSmokeCredential(input = {}) {
  const credential = inspectReleaseSmokeCredential();
  if (!credential.configured || cleanText(input.tenantId, 80) !== PLATFORM_TENANT_ID
      || cleanText(input.accountId, 120) !== credential.accountId) return null;
  const passwordMatches = credential.valid
    && constantTimeEqual(hash(String(input.password || '')), credential.passwordSha256);
  if (!credential.active || !passwordMatches) {
    throw Object.assign(new Error('Release smoke credential is unavailable'), {
      statusCode: 401,
      code: 'AUTH_REQUIRED'
    });
  }
  return updateBusinessState((store) => createReleaseSmokeSessionInStore(store, credential));
}

async function loginWithPassword(input = {}) {
  const tenantId = cleanText(input.tenantId || 'default', 80) || 'default';
  const accountId = cleanText(input.accountId, 120);
  const password = String(input.password || '');
  if (!accountId || !password) {
    const error = new Error('请输入后台账号和密码');
    error.statusCode = 401;
    error.code = 'AUTH_REQUIRED';
    throw error;
  }
  const store = await readBusinessState();
  ensureDefaults(store, tenantId);
  const member = (store.tenantMembers || []).find(
    (item) => item.tenantId === tenantId && item.accountId === accountId
  );
  if (!member || member.status !== 'active' || !member.passwordHash) {
    const error = new Error('后台账号或密码不正确');
    error.statusCode = 401;
    error.code = 'AUTH_REQUIRED';
    throw error;
  }
  if (!await verifyPassword(password, member.passwordHash)) {
    const error = new Error('后台账号或密码不正确');
    error.statusCode = 401;
    error.code = 'AUTH_REQUIRED';
    throw error;
  }
  return updateBusinessState((draft) => {
    ensureDefaults(draft, tenantId);
    const current = draft.tenantMembers.find((item) => item.id === member.id);
    current.lastLoginAt = nowIso();
    return createAdminSessionInStore(draft, current, { tenantId });
  });
}

async function loginAdmin(input = {}) {
  if (devAdminKeyAuth && devAdminKeyAuth.matchesAdminLogin(input, config)) {
    return devAdminKeyAuth.login(input, {
      cleanText,
      createAdminSessionInStore,
      createId,
      ensureDefaults,
      nowIso,
      updateBusinessState
    });
  }
  const releaseSmokeSession = await loginWithReleaseSmokeCredential(input);
  if (releaseSmokeSession) return releaseSmokeSession;
  return loginWithPassword(input);
}

async function logoutAdmin(request) {
  const { tokenHash } = await resolveAdminSession(request, 'admin.login');
  await updateBusinessState((store) => {
    if (store.adminSessions) delete store.adminSessions[tokenHash];
    return true;
  });
  return { ok: true };
}

async function resolveAdminSession(request, requiredPermission) {
  const token = cookieValue(request, ADMIN_SESSION_COOKIE);
  if (!token) {
    const error = new Error('请先登录接收端后台');
    error.statusCode = 401;
    error.code = 'AUTH_REQUIRED';
    throw error;
  }

  const store = await readBusinessState();
  const tokenHash = hash(token);
  const session = (store.adminSessions || {})[tokenHash];
  if (!session || session.expiresAt <= Date.now() || !session.csrfToken) {
    const error = new Error('后台登录状态已失效');
    error.statusCode = 401;
    error.code = 'SESSION_EXPIRED';
    throw error;
  }
  assertAdminCsrf(request, session);
  if (session.releaseSmokeCredentialId) {
    const credential = inspectReleaseSmokeCredential();
    if (!credential.active
        || session.releaseSmokeCredentialId !== credential.credentialId
        || session.accountId !== credential.accountId
        || requiredPermission !== 'admin.login') {
      const error = new Error(requiredPermission === 'admin.login'
        ? 'Release smoke session has expired'
        : 'Release smoke session cannot access business or governance data');
      error.statusCode = requiredPermission === 'admin.login' ? 401 : 403;
      error.code = requiredPermission === 'admin.login' ? 'SESSION_EXPIRED' : 'RBAC_FORBIDDEN';
      throw error;
    }
    const identity = {
      accountId: credential.accountId,
      tenantId: PLATFORM_TENANT_ID,
      memberId: `release-smoke:${credential.credentialId}`,
      displayName: 'Release gateway smoke',
      roles: [RELEASE_SMOKE_ROLE],
      permissions: [],
      allTenants: false,
      onboardingAllTenants: false,
      authType: 'release_smoke'
    };
    return { identity, session, tokenHash };
  }
  const member = (store.tenantMembers || []).find((item) => item.id === session.memberId);
  if (!member || member.status !== 'active') {
    const error = new Error('后台账号不可用');
    error.statusCode = 403;
    error.code = 'FORBIDDEN';
    throw error;
  }
  const roles = getMemberRoles(store, member.id);
  const permissions = permissionsForRoles(roles, member.tenantId);
  if (requiredPermission !== 'admin.login' && !permissions.includes(requiredPermission)) {
    const error = new Error('当前账号没有此操作权限');
    error.statusCode = 403;
    error.code = 'RBAC_FORBIDDEN';
    throw error;
  }
  const identity = {
    accountId: member.accountId,
    tenantId: member.tenantId,
    memberId: member.id,
    displayName: member.displayName,
    roles,
    permissions,
    allTenants: isPlatformReleaseManager(member.tenantId, roles),
    onboardingAllTenants: isPlatformOnboardingReviewer(member.tenantId, roles),
    authType: 'rbac'
  };
  return { identity, session, tokenHash };
}

async function authenticateIssuer(request, url, requiredPermission = 'invoice.request.view_tenant') {
  const devIdentity = devAdminKeyAuth && devAdminKeyAuth.issuerIdentity(request, url, config);
  if (devIdentity) return devIdentity;
  return (await resolveAdminSession(request, requiredPermission)).identity;
}

async function getAdminMe(request) {
  const { identity, session } = await resolveAdminSession(request, 'admin.login');
  return { identity, csrfToken: session.csrfToken, expiresAt: session.expiresAt };
}

async function listMembers(identity) {
  const store = await readBusinessState();
  const members = (store.tenantMembers || [])
    .filter((item) => identity.allTenants || item.tenantId === identity.tenantId)
    .map((member) => publicMember(member, getMemberRoles(store, member.id)));
  return { members };
}

async function createMember(identity, input = {}) {
  if (!identity.allTenants && !identity.permissions.includes('member.manage')) {
    const error = new Error('当前账号不能管理成员');
    error.statusCode = 403;
    error.code = 'RBAC_FORBIDDEN';
    throw error;
  }
  const tenantId = identity.allTenants
    ? cleanText(input.tenantId || identity.tenantId || 'default', 80)
    : cleanText(identity.tenantId, 80);
  if (!tenantId) throw Object.assign(new Error('当前账号缺少租户身份'), { statusCode: 403, code: 'TENANT_REQUIRED' });
  const accountId = cleanText(input.accountId, 120);
  const displayName = cleanText(input.displayName || accountId, 120);
  const roles = validateAssignableRoles(
    Array.isArray(input.roles) && input.roles.length ? input.roles : ['issuer']
  );
  if (!accountId) throw Object.assign(new Error('成员账号不能为空'), { statusCode: 400 });
  const temporaryPassword = input.password ? '' : createTemporaryPassword();
  const passwordHash = await hashPassword(input.password || temporaryPassword);

  const member = await updateBusinessState((store) => {
    ensureDefaults(store, tenantId);
    const duplicate = store.tenantMembers.find(
      (item) => item.tenantId === tenantId && item.accountId === accountId
    );
    if (duplicate) {
      const error = new Error('该成员已存在');
      error.statusCode = 409;
      throw error;
    }
    const created = {
      id: createId('member'),
      tenantId,
      accountId,
      displayName,
      status: 'active',
      passwordHash,
      passwordUpdatedAt: nowIso(),
      createdBy: identity.accountId,
      updatedBy: identity.accountId,
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    store.tenantMembers.push(created);
    roles.forEach((roleName) => {
      const roleId = `${tenantId}:${roleName}`;
      if (store.roles.some((role) => role.id === roleId)) {
        store.memberRoles.push({
          id: createId('member_role'),
          tenantId,
          memberId: created.id,
          roleId,
          createdAt: nowIso()
        });
      }
    });
    return publicMember(created, getMemberRoles(store, created.id));
  });

  return temporaryPassword ? { member, temporaryPassword } : { member };
}

async function updateMember(identity, memberId, input = {}) {
  const nextPasswordHash = input.password ? await hashPassword(input.password) : '';
  const updated = await updateBusinessState((store) => {
    const member = (store.tenantMembers || []).find((item) => item.id === memberId);
    if (!member || (!identity.allTenants && member.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('成员不存在'), { statusCode: 404 });
    }
    member.displayName = cleanText(input.displayName || member.displayName, 120);
    member.status = cleanText(input.status || member.status, 40);
    if (nextPasswordHash) {
      member.passwordHash = nextPasswordHash;
      member.passwordUpdatedAt = nowIso();
    }
    member.updatedBy = identity.accountId;
    member.updatedAt = nowIso();
    if (Array.isArray(input.roles)) {
      const roles = validateAssignableRoles(input.roles, getMemberRoles(store, member.id));
      store.memberRoles = store.memberRoles.filter((item) => item.memberId !== member.id);
      roles.forEach((roleName) => {
        const roleId = `${member.tenantId}:${roleName}`;
        if (store.roles.some((role) => role.id === roleId)) {
          store.memberRoles.push({
            id: createId('member_role'),
            tenantId: member.tenantId,
            memberId: member.id,
            roleId,
            createdAt: nowIso()
          });
        }
      });
    }
    return publicMember(member, getMemberRoles(store, member.id));
  });
  return { member: updated };
}

async function deleteMember(identity, memberId) {
  await updateBusinessState((store) => {
    const member = (store.tenantMembers || []).find((item) => item.id === memberId);
    if (!member || (!identity.allTenants && member.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('成员不存在'), { statusCode: 404 });
    }
    member.status = 'disabled';
    member.updatedBy = identity.accountId;
    member.updatedAt = nowIso();
    return true;
  });
  return { ok: true };
}

async function resetMemberPassword(identity, memberId, input = {}) {
  if (!identity.allTenants && !identity.permissions.includes('member.manage')) {
    const error = new Error('当前账号不能管理成员');
    error.statusCode = 403;
    error.code = 'RBAC_FORBIDDEN';
    throw error;
  }
  const temporaryPassword = input.password ? '' : createTemporaryPassword();
  const passwordHash = await hashPassword(input.password || temporaryPassword);
  const member = await updateBusinessState((store) => {
    const item = (store.tenantMembers || []).find((entry) => entry.id === memberId);
    if (!item || (!identity.allTenants && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('成员不存在'), { statusCode: 404 });
    }
    item.passwordHash = passwordHash;
    item.passwordUpdatedAt = nowIso();
    item.updatedBy = identity.accountId;
    item.updatedAt = nowIso();
    return publicMember(item, getMemberRoles(store, item.id));
  });
  return temporaryPassword ? { member, temporaryPassword } : { member };
}

module.exports = {
  ADMIN_SESSION_COOKIE,
  PLATFORM_RELEASE_ROLE,
  PLATFORM_ONBOARDING_ROLE,
  PLATFORM_TENANT_ID,
  ROLE_PERMISSIONS,
  adminSessionCookie,
  authenticateIssuer,
  clearAdminSessionCookie,
  createMember,
  deleteMember,
  getAdminMe,
  hashPassword,
  inspectReleaseSmokeCredential,
  ensureClientTenantInStore,
  getOwnControlCenterAccess,
  listMembers,
  loginAdmin,
  logoutAdmin,
  publicAdminSession,
  resetMemberPassword,
  setOwnControlCenterPassword,
  updateMember,
  validateAssignableRoles
};
