const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const config = require('./config');
const { assertRuntimeConfig, validateRuntimeConfig } = require('./runtime-config');
const {
  readJson,
  sendJson
} = require('./http-utils');
const { authenticate } = require('./auth-service');
const { listAccounts, updateAccount } = require('./account-service');
const { getSellerProfile, saveSellerProfile } = require('./seller-profile-service');
const {
  createTenantCustomer,
  createTenantInvitation,
  generateTenantCustomerEntryCode,
  getTenantSettings,
  listTenantCustomers,
  listTenantInvitations,
  updateTenantCustomer,
  updateTenantInvitation,
  updateTenantSettings
} = require('./tenant-ops-service');
const {
  authenticateIssuer,
  createMember,
  deleteMember,
  getAdminMe,
  listMembers,
  loginAdmin,
  logoutAdmin,
  resetMemberPassword,
  updateMember
} = require('./rbac-service');
const { publish, subscribe } = require('./issuance-events');
const { formatErrorMessage } = require('../../utils/error-message');
const {
  applyIssuerProviderCallback,
  verifyIssuerProviderCallback
} = require('./invoice-issuer-adapter');
const {
  getStorageHealth,
  verifyStorage
} = require('./db/storage-admin');
const { getProductionReadiness } = require('./production-readiness-service');
const {
  createRequestContext,
  logRequestError,
  logRequestFinished
} = require('./structured-logger');
const { acquireRuntimeLock } = require('./runtime-lock');
const { handleAdminRoute } = require('./routes/admin-routes');
const { handleAutomationRoute } = require('./routes/automation-routes');
const { handleClientRoute } = require('./routes/client-routes');
const { handleIssuerRequestRoute } = require('./routes/issuer-request-routes');
const { handleKnowledgeRoute } = require('./routes/knowledge-routes');

function codeFromStatus(statusCode) {
  if (statusCode === 400) return 'REQUEST_INVALID';
  if (statusCode === 401) return 'AUTH_REQUIRED';
  if (statusCode === 403) return 'FORBIDDEN';
  if (statusCode === 404) return 'NOT_FOUND';
  if (statusCode === 409) return 'CONFLICT';
  if (statusCode === 413) return 'PAYLOAD_TOO_LARGE';
  if (statusCode === 429) return 'RATE_LIMITED';
  if (statusCode === 503) return 'SERVICE_UNAVAILABLE';
  if (statusCode >= 500) return 'INTERNAL_ERROR';
  return 'UNKNOWN_ERROR';
}

async function requireIssuer(request, url, permission = 'invoice.request.view_tenant') {
  return authenticateIssuer(request, url, permission);
}

function tenantIdForSellerProfile(identity, inputTenantId = '') {
  if (identity.allTenants) {
    return String(inputTenantId || identity.tenantId || 'default').trim().slice(0, 80) || 'default';
  }
  return identity.tenantId;
}

async function route(request, response) {
  if (request.method === 'OPTIONS') {
    sendJson(response, 204, {});
    return;
  }
  const url = new URL(request.url, `http://${request.headers.host}`);

  if (request.method === 'GET' && url.pathname === '/health') {
    const readiness = validateRuntimeConfig();
    sendJson(response, 200, {
      ok: readiness.ok,
      productionLike: readiness.productionLike,
      modes: readiness.modes,
      storage: readiness.storage,
      warnings: readiness.warnings,
      errors: readiness.errors
    });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/admin/auth/login') {
    sendJson(response, 200, await loginAdmin(await readJson(request)));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/admin/auth/logout') {
    sendJson(response, 200, await logoutAdmin(request, url));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/auth/me') {
    sendJson(response, 200, await getAdminMe(request));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/issuer-provider/callback') {
    verifyIssuerProviderCallback(request);
    sendJson(response, 200, await applyIssuerProviderCallback(await readJson(request)));
    return;
  }
  if (await handleAutomationRoute(request, response, url, { requireIssuer })) {
    return;
  }
  if (await handleAdminRoute(request, response, url, { requireIssuer })) {
    return;
  }
  if (await handleKnowledgeRoute(request, response, url, { authenticate, requireIssuer })) {
    return;
  }
  if (await handleClientRoute(request, response, url, { authenticate, publish })) {
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin') {
    const html = await fs.readFile(path.join(__dirname, '..', 'public', 'admin.html'));
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(html);
    return;
  }
  if (request.method === 'GET' && url.pathname.startsWith('/assets/')) {
    const assetsRoot = path.resolve(__dirname, '..', 'public', 'assets');
    const assetPath = path.resolve(assetsRoot, decodeURIComponent(url.pathname.replace(/^\/assets\//, '')));
    if (!assetPath.startsWith(assetsRoot + path.sep) || path.extname(assetPath).toLowerCase() !== '.png') {
      sendJson(response, 404, { message: 'asset_not_found' });
      return;
    }
    let image;
    try {
      image = await fs.readFile(assetPath);
    } catch (_) {
      sendJson(response, 404, { message: 'asset_not_found' });
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'image/png',
      'Cache-Control': 'no-store'
    });
    response.end(image);
    return;
  }
  if (request.method === 'GET' && url.pathname === '/issuer') {
    const html = await fs.readFile(path.join(__dirname, '..', 'public', 'issuer.html'));
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(html);
    return;
  }
  if (await handleIssuerRequestRoute(request, response, url, { requireIssuer, publish, subscribe })) {
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/members') {
    const identity = await requireIssuer(request, url, 'member.manage');
    sendJson(response, 200, await listMembers(identity));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/system/storage-health') {
    await requireIssuer(request, url, 'audit.view');
    sendJson(response, 200, await getStorageHealth());
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/system/data-integrity') {
    await requireIssuer(request, url, 'audit.view');
    sendJson(response, 200, await verifyStorage());
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/system/production-readiness') {
    await requireIssuer(request, url, 'audit.view');
    sendJson(response, 200, await getProductionReadiness({
      strict: url.searchParams.get('strict') === '1'
    }));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/tenant/settings') {
    const identity = await requireIssuer(request, url, 'audit.view');
    sendJson(response, 200, await getTenantSettings(identity));
    return;
  }
  if (request.method === 'PUT' && url.pathname === '/admin/api/tenant/settings') {
    const identity = await requireIssuer(request, url, 'member.manage');
    sendJson(response, 200, await updateTenantSettings(identity, await readJson(request)));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/tenant/seller-profile') {
    const identity = await requireIssuer(request, url, 'seller_profile.manage');
    const tenantId = tenantIdForSellerProfile(identity, url.searchParams.get('tenantId'));
    sendJson(response, 200, { profile: await getSellerProfile(tenantId) });
    return;
  }
  if (request.method === 'PUT' && url.pathname === '/admin/api/tenant/seller-profile') {
    const identity = await requireIssuer(request, url, 'seller_profile.manage');
    const body = await readJson(request);
    const tenantId = tenantIdForSellerProfile(identity, body.tenantId);
    sendJson(response, 200, { profile: await saveSellerProfile(tenantId, body) });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/tenant/invitations') {
    const identity = await requireIssuer(request, url, 'member.manage');
    sendJson(response, 200, await listTenantInvitations(identity, {
      status: url.searchParams.get('status')
    }));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/admin/api/tenant/invitations') {
    const identity = await requireIssuer(request, url, 'member.manage');
    sendJson(response, 201, await createTenantInvitation(identity, await readJson(request)));
    return;
  }
  const tenantInvitationMatch = url.pathname.match(/^\/admin\/api\/tenant\/invitations\/([^/]+)$/);
  if (request.method === 'PATCH' && tenantInvitationMatch) {
    const identity = await requireIssuer(request, url, 'member.manage');
    sendJson(response, 200, await updateTenantInvitation(
      identity,
      decodeURIComponent(tenantInvitationMatch[1]),
      await readJson(request)
    ));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/customers') {
    const identity = await requireIssuer(request, url, 'buyer_company.manage');
    sendJson(response, 200, await listTenantCustomers(identity, {
      status: url.searchParams.get('status'),
      keyword: url.searchParams.get('keyword')
    }));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/admin/api/customers') {
    const identity = await requireIssuer(request, url, 'buyer_company.manage');
    sendJson(response, 201, await createTenantCustomer(identity, await readJson(request)));
    return;
  }
  const tenantCustomerMatch = url.pathname.match(/^\/admin\/api\/customers\/([^/]+)$/);
  if (request.method === 'PATCH' && tenantCustomerMatch) {
    const identity = await requireIssuer(request, url, 'buyer_company.manage');
    sendJson(response, 200, await updateTenantCustomer(
      identity,
      decodeURIComponent(tenantCustomerMatch[1]),
      await readJson(request)
    ));
    return;
  }
  const tenantCustomerEntryCodeMatch = url.pathname.match(/^\/(?:admin|issuer)\/api\/customers\/([^/]+)\/entry-code$/);
  if (request.method === 'POST' && tenantCustomerEntryCodeMatch) {
    const identity = await requireIssuer(request, url, 'buyer_company.manage');
    sendJson(response, 200, await generateTenantCustomerEntryCode(
      identity,
      decodeURIComponent(tenantCustomerEntryCodeMatch[1]),
      await readJson(request)
    ));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/admin/api/members') {
    const identity = await requireIssuer(request, url, 'member.manage');
    sendJson(response, 201, await createMember(identity, await readJson(request)));
    return;
  }
  const memberMatch = url.pathname.match(/^\/admin\/api\/members\/([^/]+)$/);
  if (request.method === 'PATCH' && memberMatch) {
    const identity = await requireIssuer(request, url, 'member.manage');
    sendJson(response, 200, await updateMember(
      identity,
      decodeURIComponent(memberMatch[1]),
      await readJson(request)
    ));
    return;
  }
  if (request.method === 'DELETE' && memberMatch) {
    const identity = await requireIssuer(request, url, 'member.manage');
    sendJson(response, 200, await deleteMember(identity, decodeURIComponent(memberMatch[1])));
    return;
  }
  const resetMemberMatch = url.pathname.match(/^\/admin\/api\/members\/([^/]+)\/reset-password$/);
  if (request.method === 'POST' && resetMemberMatch) {
    const identity = await requireIssuer(request, url, 'member.manage');
    sendJson(response, 200, await resetMemberPassword(
      identity,
      decodeURIComponent(resetMemberMatch[1]),
      await readJson(request)
    ));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/accounts') {
    await requireIssuer(request, url, 'buyer_company.manage');
    sendJson(response, 200, { accounts: await listAccounts() });
    return;
  }
  const accountMatch = url.pathname.match(/^\/admin\/api\/accounts\/([^/]+)$/);
  if (request.method === 'PATCH' && accountMatch) {
    await requireIssuer(request, url, 'buyer_company.manage');
    const body = await readJson(request);
    const quota = await updateAccount(decodeURIComponent(accountMatch[1]), body);
    sendJson(response, 200, { quota });
    return;
  }
  sendJson(response, 404, { message: '接口不存在' });
}

function createServer() {
  return http.createServer((request, response) => {
    const context = createRequestContext(request);
    let statusCode = 200;
    const originalWriteHead = response.writeHead;
    response.writeHead = function patchedWriteHead(code, ...args) {
      statusCode = Number(code) || statusCode;
      response.setHeader('X-Request-Id', context.requestId);
      return originalWriteHead.call(this, code, ...args);
    };
    response.on('finish', () => {
      logRequestFinished(context, { statusCode });
    });
    route(request, response).catch((error) => {
      if (!error.statusCode || error.statusCode >= 500) console.error(error);
      logRequestError(context, error);
      const statusCode = error.statusCode || 500;
      const code = error.code || codeFromStatus(statusCode);
      const message = error.message || '服务器错误';
      sendJson(response, error.statusCode || 500, {
        code,
        message,
        displayMessage: formatErrorMessage(code, message)
      });
    });
  });
}

if (require.main === module) {
  const readiness = assertRuntimeConfig();
  acquireRuntimeLock(config.runtimeLockFile);
  createServer().listen(config.port, config.host, () => {
    console.log(`API: http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
    console.log(`管理后台: http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}/admin`);
    readiness.warnings.forEach((warning) => console.warn(`[配置提示] ${warning}`));
  });
}

module.exports = {
  createServer
};
