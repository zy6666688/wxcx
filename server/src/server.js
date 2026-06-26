const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const config = require('./config');
const { assertRuntimeConfig, validateRuntimeConfig } = require('./runtime-config');
const {
  readJson,
  readText,
  readUploadInput,
  sendBuffer,
  sendJson
} = require('./http-utils');
const { authenticate, login } = require('./auth-service');
const { getQuota, listAccounts, updateAccount } = require('./account-service');
const { saveCompanies } = require('./company-repository');
const { searchCompanies } = require('./company-search-service');
const { recognizeLicense } = require('./ocr-provider');
const { getSellerProfile, saveSellerProfile } = require('./seller-profile-service');
const {
  createPaymentOrder,
  getPaymentOrder,
  handleWechatNotification,
  simulatePayment
} = require('./payment-service');
const {
  confirmBatch,
  createBatch,
  createDemoTasks,
  getBatch,
  listBatches,
  updateBatchTask
} = require('./batch-service');
const { importBatch } = require('./batch-import-service');
const {
  applyIssuerAutomationResult,
  buildIssuerCsv,
  createInvoiceRequest,
  getIssuerAutomationPayload,
  getIssuerRequest,
  listClientRequests,
  listIssuerRequests,
  resubmitClientRequest,
  supplementClientRequest,
  updateIssuerRequest
} = require('./invoice-request-service');
const {
  createIssuerMessage,
  listClientMessages,
  markAllClientMessagesRead,
  markClientMessageRead
} = require('./client-message-service');
const {
  getClientAttachment,
  getIssuerAttachment,
  getInvoiceFileForDownload,
  getInvoiceFileForPreview,
  isPreviewableInvoiceFile,
  listClientInvoiceFiles,
  listClientAttachments,
  listInvoiceFilesForRequest,
  readStoredFile,
  uploadInvoiceFile,
  uploadAttachment
} = require('./attachment-service');
const {
  createTenantCustomer,
  createTenantInvitation,
  generateTenantCustomerEntryCode,
  getCustomerEntryByCode,
  getTenantPreferences,
  getTenantSettings,
  listTenantCustomers,
  listTenantInvitations,
  updateTenantCustomer,
  updateTenantInvitation,
  updateTenantPreferences,
  updateTenantSettings
} = require('./tenant-ops-service');
const { resolveInvoiceDraft } = require('./invoice-draft-service');
const { previewDiscount } = require('./invoice-adjustment-service');
const {
  createInvoiceLifecycleAction,
  listInvoiceLifecycleActions
} = require('./invoice-lifecycle-service');
const { getInvoiceMemory } = require('./invoice-memory-service');
const {
  listNotificationState,
  recordSubscriptionIntent
} = require('./subscription-message-service');
const {
  getClientInvoiceMenu,
  getIssuerInvoiceMenu,
  searchInvoiceItems,
  updateIssuerInvoiceMenu
} = require('./invoice-menu-service');
const { searchAccountSubjects } = require('./account-subject-service');
const { getTaxStandards } = require('./tax-standard-service');
const {
  getIssuerTaxMappings,
  getIssuerTaxPolicies,
  updateIssuerTaxPolicies,
  updateIssuerTaxMappings
} = require('./tax-mapping-service');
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
const {
  createIssueJob,
  listIssueJobs,
  manualCompleteIssueJob,
  retryIssueJob,
  syncIssueJob
} = require('./invoice-job-service');
const {
  listExceptionTasks,
  resolveExceptionTask
} = require('./exception-task-service');
const { publish, subscribe } = require('./issuance-events');
const { formatErrorMessage } = require('../../utils/error-message');
const {
  applyIssuerProviderCallback,
  submitIssuerProviderRequest,
  syncIssuerProviderRequest,
  reconcileIssuerProviderRequests,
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

function adaptLegacyLazyDraft(result = {}) {
  const draft = result.draft || {};
  const firstItem = (draft.items || [])[0] || {};
  const buyer = draft.buyer || {};
  return {
    draft: {
      form: {
        invoiceType: draft.invoiceType || '',
        taxRate: firstItem.taxRate || '',
        headerType: 'company',
        companyName: buyer.companyName || '',
        taxNumber: buyer.taxNumber || '',
        includeTax: draft.includeTax !== false,
        priceMode: draft.priceMode || 'tax_included',
        remark: draft.remark || '由智能填票入口根据交易说明生成，请人工核对后提交。'
      },
      items: draft.items || []
    },
    extracted: {
      buyerKeyword: buyer.companyName || '',
      amount: draft.totalAmount || firstItem.amountWithTax || '',
      invoiceType: draft.invoiceType || '',
      itemName: firstItem.name || '',
      taxRate: firstItem.taxRate || ''
    },
    confidence: result.searchMatch ? result.searchMatch.confidence : 0.7,
    missingFields: result.missingFields || [],
    tips: [
      ...(result.warnings || []),
      result.searchMatch ? `已匹配：${result.searchMatch.title || result.searchMatch.itemName}` : '未匹配项目库，请会计确认'
    ].filter(Boolean)
  };
}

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

function requireAdmin(request) {
  if (config.nodeEnv === 'production') {
    const error = new Error('生产环境已禁用管理员密钥接口，请使用正式后台账号登录');
    error.statusCode = 403;
    error.code = 'ADMIN_KEY_DISABLED';
    throw error;
  }
  if (request.headers['x-admin-key'] !== config.adminKey) {
    const error = new Error('管理员密钥不正确');
    error.statusCode = 401;
    throw error;
  }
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

function sendAttachment(response, attachment) {
  const dispositionName = encodeURIComponent(attachment.fileName || attachment.originalName || 'attachment');
  response.writeHead(200, {
    'Content-Type': attachment.mimeType || 'application/octet-stream',
    'Content-Length': attachment.size,
    'Content-Disposition': `attachment; filename*=UTF-8''${dispositionName}`,
    'Access-Control-Allow-Origin': '*'
  });
  return readStoredFile(attachment).then((buffer) => {
    response.end(buffer);
  });
}

async function sendInvoiceFilePreview(response, file) {
  if (!isPreviewableInvoiceFile(file)) {
    sendJson(response, 200, {
      preview: {
        available: false,
        reason: 'PREVIEW_UNSUPPORTED',
        file: {
          id: file.id,
          role: file.role,
          fileName: file.originalName,
          mimeType: file.mimeType,
          size: file.size,
          sha256: file.sha256,
          downloadUrl: `/v1/invoice-files/${encodeURIComponent(file.id)}/download`
        }
      }
    });
    return;
  }
  const buffer = await readStoredFile(file);
  sendBuffer(response, 200, buffer, {
    'Content-Type': file.mimeType || 'application/octet-stream',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.originalName || 'invoice-file')}`
  });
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
  if (request.method === 'POST' && url.pathname === '/v1/auth/login') {
    sendJson(response, 200, await login(await readJson(request)));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/payments/wechat/notify') {
    await handleWechatNotification(request.headers, await readText(request));
    sendJson(response, 200, { code: 'SUCCESS', message: '成功' });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/issuer-provider/callback') {
    verifyIssuerProviderCallback(request);
    sendJson(response, 200, await applyIssuerProviderCallback(await readJson(request)));
    return;
  }
  if (await handleAdminRoute(request, response, url, { requireIssuer })) {
    return;
  }
  const auth = url.pathname.startsWith('/v1/') ? await authenticate(request) : null;
  if (request.method === 'POST' && url.pathname === '/v1/invoice-requests') {
    const requestRecord = await createInvoiceRequest(auth, await readJson(request));
    sendJson(response, 201, { request: requestRecord });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/invoice-menu') {
    sendJson(response, 200, await getClientInvoiceMenu(auth));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/tax-standards') {
    sendJson(response, 200, getTaxStandards());
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/invoice-items/search') {
    sendJson(response, 200, await searchInvoiceItems(auth, {
      q: url.searchParams.get('q'),
      businessScenario: url.searchParams.get('businessScenario'),
      entryCode: url.searchParams.get('entryCode'),
      customerId: url.searchParams.get('customerId')
    }));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/account-subjects/search') {
    sendJson(response, 200, await searchAccountSubjects(auth, {
      q: url.searchParams.get('q')
    }));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/customer-entry') {
    sendJson(response, 200, await getCustomerEntryByCode(auth, url.searchParams.get('code')));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/invoice-memory') {
    sendJson(response, 200, {
      memory: await getInvoiceMemory(auth, {
        entryCode: url.searchParams.get('entryCode'),
        customerId: url.searchParams.get('customerId')
      })
    });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/tenant/preferences') {
    sendJson(response, 200, await getTenantPreferences(auth));
    return;
  }
  if (request.method === 'PUT' && url.pathname === '/v1/tenant/preferences') {
    sendJson(response, 200, await updateTenantPreferences(auth, await readJson(request)));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/invoice-drafts/resolve') {
    sendJson(response, 200, await resolveInvoiceDraft(auth, await readJson(request)));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/invoice-adjustments/discount-preview') {
    sendJson(response, 200, { adjustment: previewDiscount(await readJson(request)) });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/lazy-invoice/draft') {
    sendJson(response, 200, adaptLegacyLazyDraft(await resolveInvoiceDraft(auth, await readJson(request))));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/invoice-requests') {
    sendJson(response, 200, { requests: await listClientRequests(auth) });
    return;
  }
  const supplementRequestMatch = url.pathname.match(/^\/v1\/invoice-requests\/([^/]+)\/supplement$/);
  if ((request.method === 'PATCH' || request.method === 'POST') && supplementRequestMatch) {
    sendJson(response, 200, {
      request: await supplementClientRequest(
        auth,
        decodeURIComponent(supplementRequestMatch[1]),
        await readJson(request)
      )
    });
    return;
  }
  const resubmitRequestMatch = url.pathname.match(/^\/v1\/invoice-requests\/([^/]+)\/resubmit$/);
  if (request.method === 'POST' && resubmitRequestMatch) {
    sendJson(response, 200, {
      request: await resubmitClientRequest(
        auth,
        decodeURIComponent(resubmitRequestMatch[1]),
        await readJson(request)
      )
    });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/messages') {
    sendJson(response, 200, await listClientMessages(auth, {
      limit: url.searchParams.get('limit')
    }));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/messages/read-all') {
    sendJson(response, 200, await markAllClientMessagesRead(auth));
    return;
  }
  const clientMessageMatch = url.pathname.match(/^\/v1\/messages\/([^/]+)\/read$/);
  if (request.method === 'PATCH' && clientMessageMatch) {
    sendJson(response, 200, {
      message: await markClientMessageRead(
        auth,
        decodeURIComponent(clientMessageMatch[1])
      )
    });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/notifications') {
    sendJson(response, 200, await listNotificationState(auth));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/notifications/subscription-intents') {
    sendJson(response, 201, await recordSubscriptionIntent(auth, await readJson(request)));
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/attachments') {
    sendJson(response, 201, {
      attachment: await uploadAttachment(auth, await readUploadInput(request))
    });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/attachments') {
    sendJson(response, 200, {
      attachments: await listClientAttachments(auth, {
        requestId: url.searchParams.get('requestId')
      })
    });
    return;
  }
  const clientAttachmentMatch = url.pathname.match(/^\/v1\/attachments\/([^/]+)\/download$/);
  if (request.method === 'GET' && clientAttachmentMatch) {
    await sendAttachment(
      response,
      await getClientAttachment(auth, decodeURIComponent(clientAttachmentMatch[1]))
    );
    return;
  }
  const clientInvoiceFilesMatch = url.pathname.match(/^\/v1\/invoice-requests\/([^/]+)\/files$/);
  if (request.method === 'GET' && clientInvoiceFilesMatch) {
    sendJson(response, 200, {
      files: await listClientInvoiceFiles(auth, decodeURIComponent(clientInvoiceFilesMatch[1]))
    });
    return;
  }
  const clientInvoiceFileDownloadMatch = url.pathname.match(/^\/v1\/invoice-files\/([^/]+)\/download$/);
  if (request.method === 'GET' && clientInvoiceFileDownloadMatch) {
    await sendAttachment(
      response,
      await getInvoiceFileForDownload(
        auth,
        decodeURIComponent(clientInvoiceFileDownloadMatch[1]),
        'client'
      )
    );
    return;
  }
  const clientInvoiceFilePreviewMatch = url.pathname.match(/^\/v1\/invoice-files\/([^/]+)\/preview$/);
  if (request.method === 'GET' && clientInvoiceFilePreviewMatch) {
    await sendInvoiceFilePreview(
      response,
      await getInvoiceFileForPreview(
        auth,
        decodeURIComponent(clientInvoiceFilePreviewMatch[1]),
        'client'
      )
    );
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/account/quota') {
    const quota = await getQuota(auth.accountId);
    sendJson(response, 200, { quota });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/companies/search') {
    const result = await searchCompanies(
      auth.accountId,
      auth.tenantId,
      url.searchParams.get('keyword')
    );
    sendJson(response, 200, result);
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/licenses/ocr') {
    const body = await readJson(request);
    if (!body.imageBase64 || body.imageBase64.length < 20) {
      throw Object.assign(new Error('请选择营业执照图片'), { statusCode: 400 });
    }
    const result = await recognizeLicense(body.imageBase64, body.mimeType || 'image/jpeg');
    sendJson(response, 200, result);
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/companies/history') {
    const body = await readJson(request);
    const saved = await saveCompanies(auth.tenantId, [body.company || body], 'ocr-confirmed');
    if (!saved.length) {
      throw Object.assign(new Error('企业全称和统一社会信用代码不能为空'), { statusCode: 400 });
    }
    sendJson(response, 201, { company: saved[0] });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/tenant/seller-profile') {
    sendJson(response, 200, { profile: await getSellerProfile(auth.tenantId) });
    return;
  }
  if (request.method === 'PUT' && url.pathname === '/v1/tenant/seller-profile') {
    const error = new Error('企业开票身份证只能在后台维护');
    error.statusCode = 403;
    error.code = 'SELLER_PROFILE_ADMIN_ONLY';
    throw error;
  }
  if (request.method === 'POST' && url.pathname === '/v1/payments/orders') {
    const body = await readJson(request);
    sendJson(
      response,
      201,
      await createPaymentOrder(auth, body.batchId, body.riskAccepted === true)
    );
    return;
  }
  const paymentMatch = url.pathname.match(/^\/v1\/payments\/orders\/([^/]+)$/);
  if (request.method === 'GET' && paymentMatch) {
    sendJson(response, 200, {
      order: await getPaymentOrder(auth, decodeURIComponent(paymentMatch[1]))
    });
    return;
  }
  const demoPayMatch = url.pathname.match(/^\/v1\/payments\/orders\/([^/]+)\/demo-pay$/);
  if (request.method === 'POST' && demoPayMatch) {
    sendJson(response, 200, {
      order: await simulatePayment(auth, decodeURIComponent(demoPayMatch[1]))
    });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/v1/batches') {
    sendJson(response, 200, {
      batches: await listBatches(auth.accountId, auth.tenantId)
    });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/batches/demo') {
    const batch = await createBatch(auth.accountId, auth.tenantId, {
      name: '演示批量开票',
      tasks: createDemoTasks()
    });
    sendJson(response, 201, { batch });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/batches/import') {
    sendJson(
      response,
      201,
      await importBatch(
        auth.accountId,
        auth.tenantId,
        await readUploadInput(request)
      )
    );
    return;
  }
  if (request.method === 'POST' && url.pathname === '/v1/batches') {
    const batch = await createBatch(
      auth.accountId,
      auth.tenantId,
      await readJson(request)
    );
    sendJson(response, 201, { batch });
    return;
  }
  const batchMatch = url.pathname.match(/^\/v1\/batches\/([^/]+)$/);
  if (request.method === 'GET' && batchMatch) {
    const batch = await getBatch(
      auth.accountId,
      auth.tenantId,
      decodeURIComponent(batchMatch[1])
    );
    sendJson(response, 200, { batch });
    return;
  }
  const confirmMatch = url.pathname.match(/^\/v1\/batches\/([^/]+)\/confirm$/);
  if (request.method === 'POST' && confirmMatch) {
    const body = await readJson(request);
    const result = await confirmBatch(
      auth.accountId,
      auth.tenantId,
      decodeURIComponent(confirmMatch[1]),
      body.paymentOrderId
    );
    (result.invoiceRequests || []).forEach((item) => {
      publish('invoice-request', { action: 'created', request: item });
    });
    sendJson(response, 200, result);
    return;
  }
  const taskMatch = url.pathname.match(/^\/v1\/batches\/([^/]+)\/tasks\/([^/]+)$/);
  if (request.method === 'PATCH' && taskMatch) {
    const batch = await updateBatchTask(
      auth.accountId,
      auth.tenantId,
      decodeURIComponent(taskMatch[1]),
      decodeURIComponent(taskMatch[2]),
      await readJson(request)
    );
    sendJson(response, 200, { batch });
    return;
  }
  if (request.method === 'GET' && url.pathname === '/admin') {
    const html = await fs.readFile(path.join(__dirname, '..', 'public', 'admin.html'));
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(html);
    return;
  }
  if (request.method === 'GET' && url.pathname === '/assets/invoice-sample-template.png') {
    const image = await fs.readFile(path.join(__dirname, '..', 'public', 'assets', 'invoice-sample-template.png'));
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
  if (request.method === 'GET' && url.pathname === '/issuer/events') {
    await requireIssuer(request, url);
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });
    response.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    subscribe(response);
    return;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/requests/export.csv') {
    const identity = await requireIssuer(request, url, 'invoice.request.export');
    const requests = await listIssuerRequests({
      identity,
      status: url.searchParams.get('status'),
      keyword: url.searchParams.get('keyword')
    });
    const csv = buildIssuerCsv(requests);
    response.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="invoice-requests.csv"'
    });
    response.end(csv);
    return;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/invoice-menu') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await getIssuerInvoiceMenu());
    return;
  }
  if (request.method === 'PUT' && url.pathname === '/issuer/api/invoice-menu') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await updateIssuerInvoiceMenu(await readJson(request)));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/tax-mappings') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await getIssuerTaxMappings());
    return;
  }
  if (request.method === 'PUT' && url.pathname === '/issuer/api/tax-mappings') {
    const identity = await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await updateIssuerTaxMappings(await readJson(request), identity));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/tax-policies') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await getIssuerTaxPolicies());
    return;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/tax-standards') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, getTaxStandards());
    return;
  }
  if (request.method === 'PUT' && url.pathname === '/issuer/api/tax-policies') {
    const identity = await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await updateIssuerTaxPolicies(await readJson(request), identity));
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
  if (request.method === 'GET' && url.pathname === '/issuer/api/requests') {
    const identity = await requireIssuer(request, url);
    sendJson(response, 200, {
      requests: await listIssuerRequests({
        identity,
        status: url.searchParams.get('status'),
        keyword: url.searchParams.get('keyword')
      })
    });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/provider-reconcile') {
    await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await reconcileIssuerProviderRequests(await readJson(request)));
    return;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/exception-tasks') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listExceptionTasks(identity, {
      status: url.searchParams.get('status'),
      type: url.searchParams.get('type')
    }));
    return;
  }
  const exceptionTaskMatch = url.pathname.match(/^\/issuer\/api\/exception-tasks\/([^/]+)\/resolve$/);
  if (request.method === 'PATCH' && exceptionTaskMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await resolveExceptionTask(
      identity,
      decodeURIComponent(exceptionTaskMatch[1]),
      await readJson(request)
    ));
    return;
  }
  const issuerAttachmentMatch = url.pathname.match(/^\/issuer\/api\/attachments\/([^/]+)\/download$/);
  if (request.method === 'GET' && issuerAttachmentMatch) {
    await requireIssuer(request, url, 'invoice.request.export');
    await sendAttachment(
      response,
      await getIssuerAttachment(decodeURIComponent(issuerAttachmentMatch[1]))
    );
    return;
  }
  const issuerRequestFilesMatch = url.pathname.match(/^\/issuer\/api\/requests\/([^/]+)\/files$/);
  if (request.method === 'GET' && issuerRequestFilesMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.export');
    sendJson(response, 200, {
      files: await listInvoiceFilesForRequest(
        identity,
        decodeURIComponent(issuerRequestFilesMatch[1])
      )
    });
    return;
  }
  if (request.method === 'POST' && issuerRequestFilesMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 201, {
      file: await uploadInvoiceFile(
        identity,
        decodeURIComponent(issuerRequestFilesMatch[1]),
        await readUploadInput(request)
      )
    });
    return;
  }
  const issuerInvoiceFileDownloadMatch = url.pathname.match(/^\/issuer\/api\/invoice-files\/([^/]+)\/download$/);
  if (request.method === 'GET' && issuerInvoiceFileDownloadMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.export');
    await sendAttachment(
      response,
      await getInvoiceFileForDownload(
        identity,
        decodeURIComponent(issuerInvoiceFileDownloadMatch[1]),
        'issuer'
      )
    );
    return;
  }
  const issuerInvoiceFilePreviewMatch = url.pathname.match(/^\/issuer\/api\/invoice-files\/([^/]+)\/preview$/);
  if (request.method === 'GET' && issuerInvoiceFilePreviewMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.export');
    await sendInvoiceFilePreview(
      response,
      await getInvoiceFileForPreview(
        identity,
        decodeURIComponent(issuerInvoiceFilePreviewMatch[1]),
        'issuer'
      )
    );
    return;
  }
  const issuerMessageMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/messages$/
  );
  if (request.method === 'POST' && issuerMessageMatch) {
    await requireIssuer(request, url, 'invoice.request.reject');
    const body = await readJson(request);
    const message = await createIssuerMessage(
      decodeURIComponent(issuerMessageMatch[1]),
      body
    );
    publish('client-message', { action: 'created', message });
    sendJson(response, 201, { message });
    return;
  }
  const issuerProviderSubmitMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/provider-submit$/
  );
  if (request.method === 'POST' && issuerProviderSubmitMatch) {
    await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 200, await submitIssuerProviderRequest(
      decodeURIComponent(issuerProviderSubmitMatch[1]),
      await readJson(request)
    ));
    return;
  }
  const issuerAutomationPayloadMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/automation-payload$/
  );
  if (request.method === 'GET' && issuerAutomationPayloadMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 200, await getIssuerAutomationPayload(
      decodeURIComponent(issuerAutomationPayloadMatch[1]),
      identity
    ));
    return;
  }
  const issuerLifecycleMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/lifecycle-actions$/
  );
  if (request.method === 'GET' && issuerLifecycleMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, {
      actions: await listInvoiceLifecycleActions(identity, decodeURIComponent(issuerLifecycleMatch[1]))
    });
    return;
  }
  if (request.method === 'POST' && issuerLifecycleMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 201, {
      action: await createInvoiceLifecycleAction(
        identity,
        decodeURIComponent(issuerLifecycleMatch[1]),
        await readJson(request)
      )
    });
    return;
  }
  const issuerAutomationResultMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/automation-result$/
  );
  if (request.method === 'POST' && issuerAutomationResultMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await applyIssuerAutomationResult(
      decodeURIComponent(issuerAutomationResultMatch[1]),
      await readJson(request),
      identity
    ));
    return;
  }
  const issuerProviderSyncMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/provider-sync$/
  );
  if (request.method === 'POST' && issuerProviderSyncMatch) {
    await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await syncIssuerProviderRequest(
      decodeURIComponent(issuerProviderSyncMatch[1]),
      await readJson(request)
    ));
    return;
  }
  const issueJobsForRequestMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/issue-jobs$/
  );
  if (request.method === 'GET' && issueJobsForRequestMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listIssueJobs(
      identity,
      decodeURIComponent(issueJobsForRequestMatch[1])
    ));
    return;
  }
  if (request.method === 'POST' && issueJobsForRequestMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 201, await createIssueJob(
      identity,
      decodeURIComponent(issueJobsForRequestMatch[1]),
      await readJson(request)
    ));
    return;
  }
  const issueJobRetryMatch = url.pathname.match(/^\/issuer\/api\/issue-jobs\/([^/]+)\/retry$/);
  if (request.method === 'POST' && issueJobRetryMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await retryIssueJob(
      identity,
      decodeURIComponent(issueJobRetryMatch[1]),
      await readJson(request)
    ));
    return;
  }
  const issueJobSyncMatch = url.pathname.match(/^\/issuer\/api\/issue-jobs\/([^/]+)\/sync$/);
  if (request.method === 'POST' && issueJobSyncMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await syncIssueJob(
      identity,
      decodeURIComponent(issueJobSyncMatch[1]),
      await readJson(request)
    ));
    return;
  }
  const issueJobManualMatch = url.pathname.match(/^\/issuer\/api\/issue-jobs\/([^/]+)\/manual-complete$/);
  if (request.method === 'POST' && issueJobManualMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 200, await manualCompleteIssueJob(
      identity,
      decodeURIComponent(issueJobManualMatch[1]),
      await readJson(request)
    ));
    return;
  }
  const issuerRequestMatch = url.pathname.match(/^\/issuer\/api\/requests\/([^/]+)$/);
  if (request.method === 'GET' && issuerRequestMatch) {
    const identity = await requireIssuer(request, url);
    sendJson(response, 200, {
      request: await getIssuerRequest(decodeURIComponent(issuerRequestMatch[1]), identity)
    });
    return;
  }
  if (request.method === 'PATCH' && issuerRequestMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.review');
    sendJson(response, 200, {
      request: await updateIssuerRequest(
        decodeURIComponent(issuerRequestMatch[1]),
        await readJson(request),
        identity
      )
    });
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
