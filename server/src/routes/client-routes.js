const { readJson, readText, readUploadInput, sendJson } = require('../http-utils');
const { login } = require('../auth-service');
const { getQuota } = require('../account-service');
const { saveCompanies } = require('../company-repository');
const { searchCompanies } = require('../company-search-service');
const { recognizeLicense } = require('../ocr-provider');
const { getSellerProfile } = require('../seller-profile-service');
const {
  createPaymentOrder,
  getPaymentOrder,
  handleWechatNotification,
  simulatePayment
} = require('../payment-service');
const {
  confirmBatch,
  createBatch,
  createDemoTasks,
  getBatch,
  listBatches,
  updateBatchTask
} = require('../batch-service');
const { importBatch } = require('../batch-import-service');
const {
  createInvoiceRequest,
  listClientRequests,
  resubmitClientRequest,
  supplementClientRequest
} = require('../invoice-request-service');
const {
  listClientMessages,
  markAllClientMessagesRead,
  markClientMessageRead
} = require('../client-message-service');
const {
  getClientAttachment,
  getInvoiceFileForDownload,
  getInvoiceFileForPreview,
  listClientAttachments,
  listClientInvoiceFiles,
  uploadAttachment
} = require('../attachment-service');
const {
  getCustomerEntryByCode,
  getTenantPreferences,
  updateTenantPreferences
} = require('../tenant-ops-service');
const { resolveInvoiceDraft } = require('../invoice-draft-service');
const { previewDiscount } = require('../invoice-adjustment-service');
const { getInvoiceMemory } = require('../invoice-memory-service');
const {
  listNotificationState,
  recordSubscriptionIntent
} = require('../subscription-message-service');
const { searchInvoiceItems } = require('../invoice-menu-service');
const { searchAccountSubjects } = require('../account-subject-service');
const {
  sendAttachment,
  sendInvoiceFilePreview
} = require('../file-response');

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

async function handleClientRoute(request, response, url, context) {
  const { authenticate, publish } = context;
  if (request.method === 'POST' && url.pathname === '/v1/auth/login') {
    sendJson(response, 200, await login(await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/payments/wechat/notify') {
    await handleWechatNotification(request.headers, await readText(request));
    sendJson(response, 200, { code: 'SUCCESS', message: '成功' });
    return true;
  }
  if (!url.pathname.startsWith('/v1/')) {
    return false;
  }
  const auth = await authenticate(request);
  if (request.method === 'POST' && url.pathname === '/v1/invoice-requests') {
    const requestRecord = await createInvoiceRequest(auth, await readJson(request));
    sendJson(response, 201, { request: requestRecord });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/invoice-items/search') {
    sendJson(response, 200, await searchInvoiceItems(auth, {
      q: url.searchParams.get('q'),
      businessScenario: url.searchParams.get('businessScenario'),
      entryCode: url.searchParams.get('entryCode'),
      customerId: url.searchParams.get('customerId')
    }));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/account-subjects/search') {
    sendJson(response, 200, await searchAccountSubjects(auth, {
      q: url.searchParams.get('q')
    }));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/customer-entry') {
    sendJson(response, 200, await getCustomerEntryByCode(auth, url.searchParams.get('code')));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/invoice-memory') {
    sendJson(response, 200, {
      memory: await getInvoiceMemory(auth, {
        entryCode: url.searchParams.get('entryCode'),
        customerId: url.searchParams.get('customerId')
      })
    });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/tenant/preferences') {
    sendJson(response, 200, await getTenantPreferences(auth));
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/v1/tenant/preferences') {
    sendJson(response, 200, await updateTenantPreferences(auth, await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/invoice-drafts/resolve') {
    sendJson(response, 200, await resolveInvoiceDraft(auth, await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/invoice-adjustments/discount-preview') {
    sendJson(response, 200, { adjustment: previewDiscount(await readJson(request)) });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/lazy-invoice/draft') {
    sendJson(response, 200, adaptLegacyLazyDraft(await resolveInvoiceDraft(auth, await readJson(request))));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/invoice-requests') {
    sendJson(response, 200, { requests: await listClientRequests(auth) });
    return true;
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
    return true;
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
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/messages') {
    sendJson(response, 200, await listClientMessages(auth, {
      limit: url.searchParams.get('limit')
    }));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/messages/read-all') {
    sendJson(response, 200, await markAllClientMessagesRead(auth));
    return true;
  }
  const clientMessageMatch = url.pathname.match(/^\/v1\/messages\/([^/]+)\/read$/);
  if (request.method === 'PATCH' && clientMessageMatch) {
    sendJson(response, 200, {
      message: await markClientMessageRead(
        auth,
        decodeURIComponent(clientMessageMatch[1])
      )
    });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/notifications') {
    sendJson(response, 200, await listNotificationState(auth));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/notifications/subscription-intents') {
    sendJson(response, 201, await recordSubscriptionIntent(auth, await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/attachments') {
    sendJson(response, 201, {
      attachment: await uploadAttachment(auth, await readUploadInput(request))
    });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/attachments') {
    sendJson(response, 200, {
      attachments: await listClientAttachments(auth, {
        requestId: url.searchParams.get('requestId')
      })
    });
    return true;
  }
  const clientAttachmentMatch = url.pathname.match(/^\/v1\/attachments\/([^/]+)\/download$/);
  if (request.method === 'GET' && clientAttachmentMatch) {
    await sendAttachment(
      response,
      await getClientAttachment(auth, decodeURIComponent(clientAttachmentMatch[1]))
    );
    return true;
  }
  const clientInvoiceFilesMatch = url.pathname.match(/^\/v1\/invoice-requests\/([^/]+)\/files$/);
  if (request.method === 'GET' && clientInvoiceFilesMatch) {
    sendJson(response, 200, {
      files: await listClientInvoiceFiles(auth, decodeURIComponent(clientInvoiceFilesMatch[1]))
    });
    return true;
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
    return true;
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
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/account/quota') {
    const quota = await getQuota(auth.accountId);
    sendJson(response, 200, { quota });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/companies/search') {
    const result = await searchCompanies(
      auth.accountId,
      auth.tenantId,
      url.searchParams.get('keyword')
    );
    sendJson(response, 200, result);
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/licenses/ocr') {
    const body = await readJson(request);
    if (!body.imageBase64 || body.imageBase64.length < 20) {
      throw Object.assign(new Error('请选择营业执照图片'), { statusCode: 400 });
    }
    const result = await recognizeLicense(body.imageBase64, body.mimeType || 'image/jpeg');
    sendJson(response, 200, result);
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/companies/history') {
    const body = await readJson(request);
    const saved = await saveCompanies(auth.tenantId, [body.company || body], 'ocr-confirmed');
    if (!saved.length) {
      throw Object.assign(new Error('企业全称和统一社会信用代码不能为空'), { statusCode: 400 });
    }
    sendJson(response, 201, { company: saved[0] });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/tenant/seller-profile') {
    sendJson(response, 200, { profile: await getSellerProfile(auth.tenantId) });
    return true;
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
    return true;
  }
  const paymentMatch = url.pathname.match(/^\/v1\/payments\/orders\/([^/]+)$/);
  if (request.method === 'GET' && paymentMatch) {
    sendJson(response, 200, {
      order: await getPaymentOrder(auth, decodeURIComponent(paymentMatch[1]))
    });
    return true;
  }
  const demoPayMatch = url.pathname.match(/^\/v1\/payments\/orders\/([^/]+)\/demo-pay$/);
  if (request.method === 'POST' && demoPayMatch) {
    sendJson(response, 200, {
      order: await simulatePayment(auth, decodeURIComponent(demoPayMatch[1]))
    });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/batches') {
    sendJson(response, 200, {
      batches: await listBatches(auth.accountId, auth.tenantId)
    });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/batches/demo') {
    const batch = await createBatch(auth.accountId, auth.tenantId, {
      name: '演示批量开票',
      tasks: createDemoTasks()
    });
    sendJson(response, 201, { batch });
    return true;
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
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/batches') {
    const batch = await createBatch(
      auth.accountId,
      auth.tenantId,
      await readJson(request)
    );
    sendJson(response, 201, { batch });
    return true;
  }
  const batchMatch = url.pathname.match(/^\/v1\/batches\/([^/]+)$/);
  if (request.method === 'GET' && batchMatch) {
    const batch = await getBatch(
      auth.accountId,
      auth.tenantId,
      decodeURIComponent(batchMatch[1])
    );
    sendJson(response, 200, { batch });
    return true;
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
    return true;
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
    return true;
  }
  return false;
}

module.exports = {
  handleClientRoute
};
