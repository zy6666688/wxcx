let csrfToken = '';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function acceptSession(payload = {}) {
  csrfToken = String(payload.csrfToken || '');
  const identity = payload.identity;
  const normalized = identity ? {
    expiresAt: payload.expiresAt,
    member: {
      id: identity.memberId,
      accountId: identity.accountId,
      tenantId: identity.tenantId,
      displayName: identity.displayName,
      roles: identity.roles || []
    },
    permissions: identity.permissions || [],
    allTenants: identity.allTenants === true,
    onboardingAllTenants: identity.onboardingAllTenants === true
  } : payload;
  const { token: _legacyToken, csrfToken: _csrfToken, ...session } = normalized;
  return session;
}

export function clearSession() {
  csrfToken = '';
}

function authHeaders(method, extra = {}) {
  const headers = { 'Content-Type': 'application/json', ...extra };
  if (!SAFE_METHODS.has(method) && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  return headers;
}

export function issuerErrorMessage(data = {}) {
  if (data.code === 'AUTH_REQUIRED' || data.code === 'SESSION_EXPIRED') {
    return data.message || '中控台登录已过期，请重新登录。';
  }
  return data.message || data.displayMessage || '请求失败';
}

export async function api(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const headers = authHeaders(method, options.headers || {});
  const response = await fetch(path, { ...options, method, headers, credentials: 'same-origin' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(issuerErrorMessage(data));
    error.status = response.status;
    error.code = data.code || '';
    error.payload = data;
    throw error;
  }
  if (data.csrfToken) csrfToken = String(data.csrfToken);
  return data;
}

export async function restoreSession() {
  return acceptSession(await api('/admin/auth/me'));
}
