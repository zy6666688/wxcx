const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const config = require('./config');
const { isSampleOnlyBuild } = require('./runtime-artifact-contract');
const sampleOnlyBuild = isSampleOnlyBuild();
const { assertRuntimeConfig, runtimeImageDigest, validateRuntimeConfig } = require('./runtime-config');
const {
  assertProductionSampleOnlySurface,
  contractSha256: sampleOnlySurfaceContractSha256
} = require('./sample-only-surface');
const {
  readJson,
  sendJson
} = require('./http-utils');
const runIdempotentCommand = sampleOnlyBuild
  ? async (_request, _response, options, work) => ({
      statusCode: options.statusCode || 200,
      body: await work()
    })
  : require('./idempotency-service').runIdempotentCommand;
const { authenticate } = require('./auth-service');
const { listAccounts, updateAccount } = require('./account-service');
const { getSellerProfile, saveSellerProfile } = require('./seller-profile-runtime');
const { getSupportRuntimeMetadata } = require('./support-metadata-service');
const getInvoiceQuota = sampleOnlyBuild
  ? null
  : require('./subscription-billing-service').getInvoiceQuota;
const automationCapabilityRegistry = sampleOnlyBuild
  ? null
  : require('./automation-capability-registry-service');
const { createSellerProfileChangeRequest } = require('./seller-profile-change-service');
const automationPolicyApproval = sampleOnlyBuild
  ? null
  : require('./automation-policy-approval-service');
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
} = require('./tenant-ops-runtime');

function contentTypeFor(filePath) {
  return ({
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2'
  })[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

async function readIfExists(filePath) {
  try {
    return await fs.readFile(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
const {
  adminSessionCookie,
  authenticateIssuer,
  clearAdminSessionCookie,
  createMember,
  deleteMember,
  getAdminMe,
  listMembers,
  loginAdmin,
  logoutAdmin,
  publicAdminSession,
  resetMemberPassword,
  updateMember
} = require('./rbac-service');
const issuanceEvents = sampleOnlyBuild
  ? { publish: () => {}, subscribe: () => () => {} }
  : require('./issuance-events');
const { publish, subscribe } = issuanceEvents;
const { formatErrorMessage } = require('../../utils/error-message');
const { reasonFromError } = require('./blocking-reason-service');
const issuerProviderAdapter = sampleOnlyBuild ? null : require('./invoice-issuer-adapter');
const {
  getStorageHealth,
  verifyStorage
} = require('./db/storage-admin');
const { checkRedis } = require('./redis-health');
const getPostgresPoolStats = sampleOnlyBuild
  ? () => ({ total: 0, idle: 0, waiting: 0, max: 0 })
  : require('./db/postgres-store').getPostgresPoolStats;
const hotRepositoryStats = sampleOnlyBuild
  ? () => ({ versionConflicts: 0, idempotencyReplays: 0, idempotencyConflicts: 0, idempotencyInProgress: 0 })
  : require('./repositories/postgres-hot-repository').hotRepositoryStats;
const { getProductionReadiness } = require('./production-readiness-service');
const {
  createRequestContext,
  logRequestError,
  logRequestFinished
} = require('./structured-logger');
const { acquireRuntimeLock } = require('./runtime-lock');
const { handleAdminRoute } = sampleOnlyBuild
  ? require('./routes/sample-only-admin-routes')
  : require('./routes/admin-routes');
const handleAutomationRoute = sampleOnlyBuild
  ? async () => false
  : require('./routes/automation-routes').handleAutomationRoute;
const { handleClientRoute } = sampleOnlyBuild
  ? require('./routes/sample-only-client-routes')
  : require('./routes/client-routes');
const { handleIssuerRequestRoute } = sampleOnlyBuild
  ? require('./routes/sample-only-issuer-routes')
  : require('./routes/issuer-request-routes');
const { handleKnowledgeRoute } = sampleOnlyBuild
  ? require('./routes/sample-only-knowledge-routes')
  : require('./routes/knowledge-routes');
const { createMiniProgramCode } = require('./miniprogram-code-service');
const { assertRealIssuanceAllowed, isSampleOnly } = require('./product-mode');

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

function releaseMetadata() {
  return {
    target: config.deploymentTarget,
    buildChannel: String(process.env.BUILD_CHANNEL || '').trim(),
    imageDigest: runtimeImageDigest(),
    revision: String(process.env.K_REVISION || process.env.CLOUD_RUN_REVISION || '').trim(),
    sampleOnlySurfaceContractSha256
  };
}

function healthPayload(runtime, extra = {}) {
  return {
    ok: runtime.ok,
    checkedAt: new Date().toISOString(),
    productionLike: runtime.productionLike,
    demoAdminKeyAllowed: runtime.demoAdminKeyAllowed,
    modes: runtime.modes,
    storage: runtime.storage,
    deployment: releaseMetadata(),
    warnings: runtime.warnings,
    errors: runtime.errors,
    ...extra
  };
}

async function collectReadinessHealth() {
  const runtime = validateRuntimeConfig();
  let storageProbe;
  try {
    const detail = await getStorageHealth();
    storageProbe = {
      ok: detail && detail.ok !== false,
      backend: detail && detail.backend || config.storageBackend,
      usesFormalTables: Boolean(detail && detail.usesFormalTables),
      appStatePresent: Boolean(detail && detail.appStatePresent)
    };
  } catch (error) {
    storageProbe = {
      ok: false,
      code: error.code || 'STORAGE_UNAVAILABLE',
      message: error.message
    };
  }

  const redisRequired = ['staging', 'production'].includes(config.nodeEnv) || Boolean(config.redisUrl);
  const redisProbe = redisRequired
    ? await checkRedis()
    : { ok: true, configured: false, skipped: true, code: 'REDIS_NOT_REQUIRED' };
  let productionGate = null;
  if (config.nodeEnv === 'production' && isSampleOnly()) {
    try {
      const report = await getProductionReadiness({ strict: true, profile: 'sample_only' });
      productionGate = {
        ok: report.productionReady === true,
        profile: report.profile,
        failedChecks: (report.checks || [])
          .filter((check) => check.status !== 'pass')
          .map((check) => check.name)
      };
    } catch (error) {
      productionGate = {
        ok: false,
        code: error.code || 'PRODUCTION_GATE_FAILED',
        message: error.message
      };
    }
  }
  const ok = runtime.ok && storageProbe.ok && redisProbe.ok
    && (!productionGate || productionGate.ok);
  const outbox = issuanceEvents.outboxStats
    ? await issuanceEvents.outboxStats().catch((error) => ({ error: error.code || error.message }))
    : { pending: 0, oldestAgeSeconds: 0 };
  const events = {
    ...(issuanceEvents.eventStats?.() || {}),
    outbox
  };
  return healthPayload(runtime, {
    ok,
    probe: 'readiness',
    dependencies: {
      storage: storageProbe,
      redis: redisProbe,
      postgresPool: getPostgresPoolStats(),
      hotRepository: hotRepositoryStats(),
      events,
      productionGate
    },
    errors: [
      ...runtime.errors,
      ...(storageProbe.ok ? [] : [`storage: ${storageProbe.message || storageProbe.code}`]),
      ...(redisProbe.ok ? [] : [`redis: ${redisProbe.message || redisProbe.code}`]),
      ...(!productionGate || productionGate.ok ? [] : [
        `production_gate: ${productionGate.message || (productionGate.failedChecks || []).join(',') || productionGate.code}`
      ])
    ]
  });
}

function publicReadinessPayload(payload, { includeProductMode = false } = {}) {
  const result = {
    ok: payload && payload.ok === true,
    probe: 'readiness'
  };
  const imageDigest = String(payload && payload.deployment && payload.deployment.imageDigest || '').trim();
  if (/^sha256:[a-f0-9]{64}$/i.test(imageDigest)) {
    result.deployment = { imageDigest: imageDigest.toLowerCase() };
  }
  if (includeProductMode) {
    const configuredMode = String(payload && payload.modes && payload.modes.product || '').trim();
    result.modes = {
      product: ['sample_only', 'full'].includes(configuredMode) ? configuredMode : 'unknown'
    };
  }
  return result;
}

function shouldAcquireRuntimeLock(runtime = config) {
  return runtime.storageBackend === 'sqlite' && runtime.deploymentTarget !== 'wechat_cloudrun';
}

async function route(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || 'invalid.local'}`);
  assertProductionSampleOnlySurface(request, url);
  if (request.method === 'OPTIONS') {
    sendJson(response, 204, {});
    return;
  }

  if (request.method === 'GET' && url.pathname === '/healthz') {
    sendJson(response, 200, { ok: true, probe: 'liveness' });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/readyz') {
    const internal = await collectReadinessHealth();
    sendJson(response, internal.ok ? 200 : 503, publicReadinessPayload(internal));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/health') {
    const internal = await collectReadinessHealth();
    sendJson(response, internal.ok ? 200 : 503, publicReadinessPayload(internal, { includeProductMode: true }));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/admin/auth/login') {
    const session = await loginAdmin(await readJson(request));
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Set-Cookie', adminSessionCookie(session));
    sendJson(response, 200, publicAdminSession(session));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/admin/auth/logout') {
    const result = await logoutAdmin(request);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Set-Cookie', clearAdminSessionCookie());
    sendJson(response, 200, result);
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/auth/me') {
    response.setHeader('Cache-Control', 'no-store');
    sendJson(response, 200, await getAdminMe(request));
    return;
  }
  if (!sampleOnlyBuild && request.method === 'POST' && url.pathname === '/issuer-provider/callback') {
    assertRealIssuanceAllowed();
    issuerProviderAdapter.verifyIssuerProviderCallback(request);
    const body = await readJson(request);
    const derivedKey = `provider:${body.externalEventId || body.externalTaskId || body.requestNo || body.requestId || ''}`;
    const command = await runIdempotentCommand(request, response, {
      scope: 'issuer_provider_callback',
      derivedKey,
      requestBody: body,
      ttlDays: 365,
      resourceId: (result) => result.request && result.request.id
    }, (repositoryClient) => issuerProviderAdapter.applyIssuerProviderCallback(body, {
      client: repositoryClient
    }));
    sendJson(response, command.statusCode, command.body);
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
  if (request.method === 'POST' && url.pathname === '/v1/wechat/miniprogram-code') {
    const identity = await authenticate(request);
    sendJson(response, 200, await createMiniProgramCode(identity, await readJson(request), request));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/admin/api/miniprogram-code') {
    const identity = await requireIssuer(request, url, 'buyer_company.manage');
    sendJson(response, 200, await createMiniProgramCode(identity, await readJson(request), request));
    return;
  }
  if (await handleClientRoute(request, response, url, { authenticate, publish })) {
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin') {
    response.writeHead(302, {
      Location: '/issuer',
      'Cache-Control': 'no-store'
    });
    response.end();
    return;
  }
  if (request.method === 'GET' && url.pathname.startsWith('/assets/')) {
    const assetsRoot = path.resolve(__dirname, '..', 'public', 'assets');
    const assetRelativePath = decodeURIComponent(url.pathname.replace(/^\/assets\//, ''));
    if (sampleOnlyBuild && !assetRelativePath.startsWith('invoice-samples/generated/')) {
      sendJson(response, 404, { message: 'asset_not_found' });
      return;
    }
    const assetPath = path.resolve(assetsRoot, assetRelativePath);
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
  if (request.method === 'GET' && url.pathname.startsWith('/issuer/assets/')) {
    const assetsRoot = path.resolve(__dirname, '..', 'public', 'issuer-app', 'assets');
    const assetPath = path.resolve(assetsRoot, decodeURIComponent(url.pathname.replace(/^\/issuer\/assets\//, '')));
    if (!assetPath.startsWith(assetsRoot + path.sep)) {
      sendJson(response, 404, { message: 'asset_not_found' });
      return;
    }
    const asset = await readIfExists(assetPath);
    if (!asset) {
      sendJson(response, 404, { message: 'asset_not_found' });
      return;
    }
    response.writeHead(200, {
      'Content-Type': contentTypeFor(assetPath),
      'Cache-Control': 'no-store'
    });
    response.end(asset);
    return;
  }
  if (request.method === 'GET' && url.pathname === '/issuer') {
    const appHtml = await readIfExists(path.join(__dirname, '..', 'public', 'issuer-app', 'index.html'));
    const html = appHtml || await fs.readFile(path.join(__dirname, '..', 'public', 'issuer.html'));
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
    await requireIssuer(request, url, 'platform.release.view');
    sendJson(response, 200, await getProductionReadiness({
      strict: url.searchParams.get('strict') === '1',
      profile: url.searchParams.get('profile') || 'final'
    }));
    return;
  }
  if (!sampleOnlyBuild && request.method === 'GET' && url.pathname === '/admin/api/automation/capabilities') {
    await requireIssuer(request, url, 'platform.release.view');
    sendJson(response, 200, await automationCapabilityRegistry.listAutomationCapabilities());
    return;
  }
  if (!sampleOnlyBuild && request.method === 'PUT' && url.pathname === '/admin/api/automation/capabilities') {
    assertRealIssuanceAllowed();
    const identity = await requireIssuer(request, url, 'platform.release.manage');
    sendJson(response, 200, await automationCapabilityRegistry.updateAutomationCapabilityState(identity, await readJson(request)));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/tenant/subscription') {
    if (isSampleOnly()) assertRealIssuanceAllowed();
    const identity = await requireIssuer(request, url, 'payment.manage');
    const [quota, tenantSettings] = await Promise.all([
      getInvoiceQuota(identity.tenantId),
      getTenantSettings(identity)
    ]);
    sendJson(response, 200, {
      subscription: {
        ...quota,
        automationPolicy: tenantSettings.settings.automationPolicy,
        runtime: tenantSettings.settings.providerModes
      }
    });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/tenant/settings') {
    const identity = await requireIssuer(request, url, 'audit.view');
    sendJson(response, 200, await getTenantSettings(identity));
    return;
  }
  if (request.method === 'PUT' && url.pathname === '/admin/api/tenant/settings') {
    if (isSampleOnly()) assertRealIssuanceAllowed();
    const identity = await requireIssuer(request, url, 'member.manage');
    sendJson(response, 200, await updateTenantSettings(identity, await readJson(request)));
    return;
  }
  if (!sampleOnlyBuild && request.method === 'GET' && url.pathname === '/admin/api/tenant/automation-policy/approval') {
    const identity = await requireIssuer(request, url, 'member.manage');
    sendJson(response, 200, await automationPolicyApproval.getPendingTenantAutomationPolicyApproval(identity));
    return;
  }
  if (!sampleOnlyBuild && request.method === 'POST' && url.pathname === '/admin/api/tenant/automation-policy/approval') {
    assertRealIssuanceAllowed();
    const identity = await requireIssuer(request, url, 'member.manage');
    sendJson(response, 201, await automationPolicyApproval.requestTenantAutomationPolicyApproval(identity, await readJson(request)));
    return;
  }
  if (!sampleOnlyBuild && request.method === 'POST' && url.pathname === '/admin/api/tenant/automation-policy/revoke') {
    assertRealIssuanceAllowed();
    const identity = await requireIssuer(request, url, 'member.manage');
    sendJson(response, 200, await automationPolicyApproval.revokeTenantAutomationPolicy(identity, await readJson(request)));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/tenant/seller-profile') {
    const identity = await requireIssuer(request, url, 'seller_profile.manage');
    const tenantId = tenantIdForSellerProfile(identity, url.searchParams.get('tenantId'));
    sendJson(response, 200, { profile: await getSellerProfile(tenantId) });
    return;
  }
  if (request.method === 'PUT' && url.pathname === '/admin/api/tenant/seller-profile') {
    if (isSampleOnly()) assertRealIssuanceAllowed();
    const identity = await requireIssuer(request, url, 'seller_profile.manage');
    if (!identity.allTenants) {
      throw Object.assign(new Error('租户销售方资料不可直接修改，请提交身份变更申请并由授权审核人处理'), {
        statusCode: 403,
        code: 'SELLER_PROFILE_CHANGE_REQUEST_REQUIRED'
      });
    }
    const body = await readJson(request);
    const tenantId = tenantIdForSellerProfile(identity, body.tenantId);
    sendJson(response, 200, { profile: await saveSellerProfile(tenantId, body) });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/admin/api/tenant/seller-profile-change-requests') {
    const identity = await requireIssuer(request, url, 'seller_profile.manage');
    sendJson(response, 201, await createSellerProfileChangeRequest(identity, await readJson(request)));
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
    const identity = await requireIssuer(request, url, 'buyer_company.manage');
    sendJson(response, 200, { accounts: await listAccounts(identity) });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/support/runtime-metadata') {
    const identity = await requireIssuer(request, url, 'ops.metadata.view');
    sendJson(response, 200, await getSupportRuntimeMetadata(identity));
    return;
  }
  const accountMatch = url.pathname.match(/^\/admin\/api\/accounts\/([^/]+)$/);
  if (request.method === 'PATCH' && accountMatch) {
    const identity = await requireIssuer(request, url, 'buyer_company.manage');
    const body = await readJson(request);
    const quota = await updateAccount(decodeURIComponent(accountMatch[1]), body, identity);
    sendJson(response, 200, { quota });
    return;
  }
  sendJson(response, 404, { message: '接口不存在' });
}

function createServer(options = {}) {
  if (config.nodeEnv === 'production' && options.runtimeValidated !== true) assertRuntimeConfig();
  return http.createServer((request, response) => {
    const context = createRequestContext(request);
    request.requestId = context.requestId;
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
      const payload = {
        code,
        message,
        displayMessage: formatErrorMessage(code, message)
      };
      if (error.details) payload.details = error.details;
      if (error.retryAfter) response.setHeader('Retry-After', String(error.retryAfter));
      payload.blockingReasons = error.blockingReasons || [reasonFromError(error)];
      sendJson(response, error.statusCode || 500, payload);
    });
  });
}

async function startServer() {
  const readiness = assertRuntimeConfig();
  if (!isSampleOnly()) {
    const { initializeSecretProvider } = require('./tax-portal-secret-service');
    await initializeSecretProvider({ required: config.nodeEnv === 'production' });
  }
  if (config.nodeEnv === 'production' && isSampleOnly()) {
    const startupGate = await collectReadinessHealth();
    if (!startupGate.ok) {
      throw Object.assign(new Error(`sample-only 生产启动门禁失败：${startupGate.errors.join('；')}`), {
        code: 'SAMPLE_ONLY_STARTUP_GATE_FAILED'
      });
    }
  }
  if (shouldAcquireRuntimeLock()) acquireRuntimeLock(config.runtimeLockFile);
  await issuanceEvents.initializeIssuanceEvents?.();
  return createServer({ runtimeValidated: true }).listen(config.port, config.host, () => {
    console.log(`API: http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
    console.log(`管理后台: http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}/admin`);
    readiness.warnings.forEach((warning) => console.warn(`[配置提示] ${warning}`));
  });
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = {
  collectReadinessHealth,
  createServer,
  shouldAcquireRuntimeLock,
  startServer
};
