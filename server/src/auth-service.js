const crypto = require('node:crypto');
const config = require('./config');
const { readStore, updateStore } = require('./store');
const { exchangeCode } = require('./wechat-auth-provider');
const { appendAuditEventInStore } = require('./audit-event-service');
const { ensureClientTenantInStore } = require('./rbac-service');

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function validDemoId(value) {
  return /^[A-Za-z0-9_-]{8,80}$/.test(String(value || ''));
}

function isSharedDemoAccount(accountId) {
  return String(accountId || '') === config.demoSharedAccountId;
}

function tenantIdForNewUser(mode, input, providerKey) {
  if (mode === 'demo' && isSharedDemoAccount(input.legacyAccountId)) {
    return config.demoSharedTenantId;
  }
  return `tenant_${hash(providerKey).slice(0, 24)}`;
}

function publicSession(session, token) {
  return {
    token,
    expiresAt: session.expiresAt,
    account: {
      accountId: session.accountId,
      tenantId: session.tenantId
    }
  };
}

async function login(input = {}) {
  let providerUserId;
  let unionid = '';
  let mode = config.authMode;

  if (mode === 'wechat') {
    const code = String(input.code || '').trim();
    if (!code) {
      const error = new Error('缺少微信登录 code');
      error.statusCode = 400;
      throw error;
    }
    const identity = await exchangeCode(code);
    providerUserId = identity.openid;
    unionid = identity.unionid;
  } else {
    mode = 'demo';
    const legacyId = validDemoId(input.legacyAccountId) ? input.legacyAccountId : '';
    const deviceId = validDemoId(input.deviceId) ? input.deviceId : '';
    providerUserId = legacyId || deviceId;
    if (!providerUserId) {
      const error = new Error('开发模式缺少设备标识');
      error.statusCode = 400;
      throw error;
    }
  }

  const providerKey = `${mode}:${providerUserId}`;
  return updateStore((store) => {
    const existingUser = Object.values(store.users).find(
      (user) => user.providerKey === providerKey
    );
    if (existingUser && existingUser.status === 'locked') {
      throw Object.assign(new Error('账号不可用'), { statusCode: 403, code: 'ACCOUNT_LOCKED' });
    }
    const accountId = existingUser
      ? existingUser.accountId
      : mode === 'demo' && validDemoId(input.legacyAccountId)
        ? input.legacyAccountId
        : `acct_${hash(providerKey).slice(0, 24)}`;
    const tenantId = existingUser
      ? existingUser.tenantId
      : tenantIdForNewUser(mode, input, providerKey);
    const now = Date.now();
    const user = {
      accountId,
      tenantId,
      provider: mode,
      providerKey,
      unionid: unionid || (existingUser && existingUser.unionid) || '',
      status: existingUser ? existingUser.status : 'active',
      createdAt: existingUser ? existingUser.createdAt : new Date(now).toISOString(),
      lastLoginAt: new Date(now).toISOString()
    };
    store.users[accountId] = user;
    ensureClientTenantInStore(store, {
      accountId,
      tenantId,
      displayName: input.displayName || accountId
    });

    if (!existingUser) {
      appendAuditEventInStore(store, {
        tenantId,
        accountId,
        actorRole: 'tenant_owner',
        action: 'user_registered',
        targetType: 'user',
        targetId: accountId,
        requestId: input.requestId,
        metadata: { provider: mode }
      });
    }
    appendAuditEventInStore(store, {
      tenantId,
      accountId,
      actorRole: 'tenant_owner',
      action: 'user_login',
      targetType: 'session',
      requestId: input.requestId,
      metadata: { provider: mode }
    });

    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hash(token);
    const session = {
      tokenHash,
      accountId,
      tenantId,
      createdAt: now,
      expiresAt: now + config.sessionTtlMs
    };
    store.sessions[tokenHash] = session;

    Object.keys(store.sessions).forEach((key) => {
      if (store.sessions[key].expiresAt <= now) delete store.sessions[key];
    });
    return publicSession(session, token);
  });
}

async function authenticate(request) {
  const authorization = String(request.headers.authorization || '');
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    const error = new Error('请先登录');
    error.statusCode = 401;
    error.code = 'AUTH_REQUIRED';
    throw error;
  }
  const store = await readStore();
  const session = store.sessions[hash(match[1])];
  if (!session || session.expiresAt <= Date.now()) {
    const error = new Error('登录状态已失效，请重新进入小程序');
    error.statusCode = 401;
    error.code = 'SESSION_EXPIRED';
    throw error;
  }
  const user = store.users[session.accountId];
  if (!user || user.status === 'locked') {
    const error = new Error('账号不可用');
    error.statusCode = 403;
    throw error;
  }
  return {
    accountId: session.accountId,
    tenantId: session.tenantId
  };
}

module.exports = { authenticate, login };
