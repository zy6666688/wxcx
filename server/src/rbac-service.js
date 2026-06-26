const crypto = require('node:crypto');
const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');

const ROLE_PERMISSIONS = {
  tenant_owner: [
    'invoice.request.create',
    'invoice.request.view_own',
    'invoice.request.view_tenant',
    'invoice.request.review',
    'invoice.request.issue',
    'invoice.request.reject',
    'invoice.request.retry',
    'invoice.request.export',
    'seller_profile.manage',
    'buyer_company.manage',
    'menu.manage',
    'member.manage',
    'payment.manage',
    'provider.manage',
    'audit.view'
  ],
  finance_manager: [
    'invoice.request.view_tenant',
    'invoice.request.review',
    'invoice.request.issue',
    'invoice.request.reject',
    'invoice.request.retry',
    'invoice.request.export',
    'seller_profile.manage',
    'buyer_company.manage',
    'menu.manage',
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
  reviewer: [
    'invoice.request.view_tenant',
    'invoice.request.review',
    'invoice.request.reject',
    'audit.view'
  ],
  support: [
    'invoice.request.view_tenant',
    'invoice.request.reject',
    'buyer_company.manage'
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
    const roleId = `${tenantId}:${roleName}`;
    if (!store.roles.some((role) => role.id === roleId)) {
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

function permissionsForRoles(roleNames) {
  return Array.from(new Set(
    roleNames.flatMap((roleName) => ROLE_PERMISSIONS[roleName] || [])
  ));
}

function createAdminSessionInStore(store, member, input = {}) {
  const tenantId = cleanText(input.tenantId || 'default', 80) || 'default';
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hash(token);
  const expiresAt = Date.now() + config.sessionTtlMs;
  store.adminSessions[tokenHash] = {
    tokenHash,
    tenantId: member.tenantId || tenantId,
    accountId: member.accountId,
    memberId: member.id,
    createdAt: Date.now(),
    expiresAt
  };
  return {
    token,
    expiresAt,
    member: publicMember(member, getMemberRoles(store, member.id)),
    permissions: permissionsForRoles(getMemberRoles(store, member.id))
  };
}

async function loginWithAdminKey(input = {}) {
  if (config.nodeEnv === 'production') {
    const error = new Error('生产环境已禁用管理员密钥登录');
    error.statusCode = 403;
    error.code = 'ADMIN_KEY_DISABLED';
    throw error;
  }
  const tenantId = cleanText(input.tenantId || 'default', 80) || 'default';
  const accountId = cleanText(input.accountId || 'admin', 120) || 'admin';
  const displayName = cleanText(input.displayName || '系统管理员', 120) || '系统管理员';
  return updateBusinessState((store) => {
    ensureDefaults(store, tenantId);
    let member = store.tenantMembers.find(
      (item) => item.tenantId === tenantId && item.accountId === accountId
    );
    if (!member) {
      member = {
        id: createId('member'),
        tenantId,
        accountId,
        displayName,
        status: 'active',
        passwordHash: '',
        passwordUpdatedAt: '',
        createdBy: accountId,
        updatedBy: accountId,
        createdAt: nowIso(),
        updatedAt: nowIso()
      };
      store.tenantMembers.push(member);
      store.memberRoles.push({
        id: createId('member_role'),
        tenantId,
        memberId: member.id,
        roleId: `${tenantId}:tenant_owner`,
        createdAt: nowIso()
      });
    }
    return {
      ...createAdminSessionInStore(store, member, { tenantId }),
      demoAuth: true
    };
  });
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
  const suppliedAdminKey = cleanText(input.adminKey || '', 200);
  if (suppliedAdminKey && suppliedAdminKey === config.adminKey) {
    return loginWithAdminKey(input);
  }
  if (!suppliedAdminKey && input.password === config.adminKey && config.nodeEnv !== 'production') {
    return loginWithAdminKey(input);
  }
  return loginWithPassword(input);
}

async function logoutAdmin(request, url) {
  const queryToken = url && url.searchParams.get('adminToken');
  const authorization = String(
    request.headers.authorization || (queryToken ? `Bearer ${queryToken}` : '')
  );
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) return { ok: true };
  await updateBusinessState((store) => {
    if (store.adminSessions) delete store.adminSessions[hash(match[1])];
    return true;
  });
  return { ok: true };
}

async function authenticateIssuer(request, url, requiredPermission = 'invoice.request.view_tenant') {
  const suppliedKey = request.headers['x-admin-key'] || (url && url.searchParams.get('adminKey'));
  if (suppliedKey === config.adminKey && config.nodeEnv !== 'production') {
    return {
      accountId: 'admin-key',
      tenantId: '',
      memberId: '',
      displayName: '本地管理员',
      permissions: ['*'],
      allTenants: true,
      authType: 'admin_key'
    };
  }

  const queryToken = url && url.searchParams.get('adminToken');
  const authorization = String(
    request.headers.authorization || (queryToken ? `Bearer ${queryToken}` : '')
  );
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    const error = new Error('请先登录接收端后台');
    error.statusCode = 401;
    error.code = 'AUTH_REQUIRED';
    throw error;
  }

  const store = await readBusinessState();
  const session = (store.adminSessions || {})[hash(match[1])];
  if (!session || session.expiresAt <= Date.now()) {
    const error = new Error('后台登录状态已失效');
    error.statusCode = 401;
    error.code = 'SESSION_EXPIRED';
    throw error;
  }
  const member = (store.tenantMembers || []).find((item) => item.id === session.memberId);
  if (!member || member.status !== 'active') {
    const error = new Error('后台账号不可用');
    error.statusCode = 403;
    error.code = 'FORBIDDEN';
    throw error;
  }
  const roles = getMemberRoles(store, member.id);
  const permissions = permissionsForRoles(roles);
  if (!permissions.includes(requiredPermission)) {
    const error = new Error('当前账号没有此操作权限');
    error.statusCode = 403;
    error.code = 'RBAC_FORBIDDEN';
    throw error;
  }
  return {
    accountId: member.accountId,
    tenantId: member.tenantId,
    memberId: member.id,
    displayName: member.displayName,
    roles,
    permissions,
    allTenants: false,
    authType: 'rbac'
  };
}

async function getAdminMe(request) {
  const identity = await authenticateIssuer(request, null, 'invoice.request.view_tenant');
  return { identity };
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
  const tenantId = cleanText(input.tenantId || identity.tenantId || 'default', 80);
  const accountId = cleanText(input.accountId, 120);
  const displayName = cleanText(input.displayName || accountId, 120);
  const roles = Array.isArray(input.roles) && input.roles.length
    ? input.roles.map((role) => cleanText(role, 80)).filter(Boolean)
    : ['issuer'];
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
      store.memberRoles = store.memberRoles.filter((item) => item.memberId !== member.id);
      input.roles.map((role) => cleanText(role, 80)).filter(Boolean).forEach((roleName) => {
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
  ROLE_PERMISSIONS,
  authenticateIssuer,
  createMember,
  deleteMember,
  getAdminMe,
  hashPassword,
  listMembers,
  loginAdmin,
  logoutAdmin,
  resetMemberPassword,
  updateMember
};
