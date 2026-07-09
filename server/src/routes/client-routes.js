const crypto = require('node:crypto');
const { readJson, readText, readUploadInput, sendBuffer, sendJson } = require('../http-utils');
const { runIdempotentCommand } = require('../idempotency-service');
const { login } = require('../auth-service');
const { getQuota } = require('../account-service');
const { getInvoiceQuota, getSubscriptionPlans } = require('../subscription-billing-service');
const { saveCompanies } = require('../company-repository');
const { searchCompanies } = require('../company-search-service');
const { recognizeInvoice, recognizeLicense } = require('../ocr-provider');
const { getSellerProfileContext } = require('../seller-profile-service');
const {
  createSubscriptionPaymentOrder,
  getPaymentOrder,
  handleWechatNotification,
  simulatePayment
} = require('../payment-service');
const {
  confirmBatch,
  bulkUpdateBatchTasks,
  createBatch,
  getBatch,
  getBatchResults,
  listBatches,
  updateBatchTask
} = require('../batch-service');
const { createDemoTasks } = require('../full/demo-batch-fixture');
const { buildImportTemplateWorkbook, importBatch } = require('../batch-import-service');
const {
  createInvoiceRequest,
  createRedLetterRequest,
  listClientRequests,
  resubmitClientRequest,
  supplementClientRequest,
  withdrawClientRequest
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
const { listInvoiceInventory } = require('../invoice-inventory-service');
const { createTaxReportingRecord, listTaxReportingRecords } = require('../tax-reporting-service');
const { getTaxControlReportStatus, runTaxControlAutoReport } = require('../tax-control-device-service');
const {
  createSellerProfileChangeRequest,
  listClientSellerProfileChangeRequests
} = require('../seller-profile-change-service');
const {
  sendAttachment,
  sendInvoiceFilePreview
} = require('../file-response');
const {
  buildLockedInvoiceRequestInput,
  claimInvoiceEntryToken,
  createGeneralInvoiceDraft,
  issueInvoiceEntryToken,
  redeemInvoiceEntryToken,
  releaseInvoiceEntryToken,
  resolveInvoiceEntry
} = require('../invoice-entry-token-service');
const { normalizeEntryMode } = require('../invoice-capability-service');
const { applyInvoiceRequestContract } = require('../invoice-request-contract-service');
const {
  acceptAgreements,
  assertOnboardingSampleAccess,
  assertOnboardingWriteAccess,
  assertSellerTenantScanAccess,
  getOnboarding
} = require('../onboarding-service');
const {
  assertInvoiceInputAllowedForProductMode,
  assertRealIssuanceAllowed,
  isSampleOnly
} = require('../product-mode');
const { getSampleDraftQuota } = require('../sample-draft-quota-service');
const {
  getOwnControlCenterAccess,
  setOwnControlCenterPassword
} = require('../rbac-service');

const CLIENT_SELLER_FIELDS = ['seller', 'sellerTaxpayerType', 'taxMethod', 'taxPortalLogin'];
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function onboardingWriteCapability(method, pathname) {
  if (!WRITE_METHODS.has(method)) return '';
  if (pathname === '/v1/invoice-entry-tokens/resolve') return '';
  if (pathname === '/v1/invoice-requests') return '';
  if (pathname === '/v1/tenant/seller-profile-change-requests') return 'seller_application';
  if (pathname === '/v1/attachments' || pathname === '/v1/licenses/ocr') return 'subject_material';
  if (pathname === '/v1/notifications/subscription-intents'
    || pathname === '/v1/messages/read-all'
    || /^\/v1\/messages\/[^/]+\/read$/.test(pathname)) return 'account_metadata';
  if (pathname === '/v1/invoice-drafts/resolve'
    || pathname === '/v1/invoice-adjustments/discount-preview'
    || pathname === '/v1/lazy-invoice/draft'
    || pathname === '/v1/invoices/ocr'
    || pathname === '/v1/companies/history'
    || /^\/v1\/invoice-requests\/[^/]+\/(?:supplement|resubmit|withdraw)$/.test(pathname)) return 'manual_sample';
  return 'approved_sample';
}

function assertNoClientSellerFields(input = {}) {
  const forbidden = CLIENT_SELLER_FIELDS.filter((key) => Object.prototype.hasOwnProperty.call(input, key));
  if (!forbidden.length) return;
  throw Object.assign(new Error('销售方资料只能使用服务端主体档案或待审核首次主体申请'), {
    statusCode: 400,
    code: 'CLIENT_SELLER_FIELDS_FORBIDDEN',
    fields: forbidden
  });
}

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
    sendJson(response, 200, await login({ ...(await readJson(request)), requestId: request.requestId }));
    return true;
  }
  if (isSampleOnly() && (
    url.pathname.startsWith('/v1/payments/')
    || url.pathname === '/v1/plans'
    || url.pathname === '/v1/invoice-inventory'
    || url.pathname.startsWith('/v1/tax-reporting')
    || /^\/v1\/invoice-requests\/[^/]+\/(?:files|red-letter-request)$/.test(url.pathname)
    || url.pathname.startsWith('/v1/invoice-files/')
  )) {
    assertRealIssuanceAllowed();
  }
  if (request.method === 'POST' && url.pathname === '/v1/payments/wechat/notify') {
    const rawBody = await readText(request);
    const command = await runIdempotentCommand(request, response, {
      scope: 'wechat_payment_notify',
      derivedKey: `wechat:${crypto.createHash('sha256').update(rawBody).digest('hex')}`,
      requestBody: rawBody,
      ttlDays: 365
    }, async (repositoryClient) => {
      await handleWechatNotification(request.headers, rawBody, { client: repositoryClient });
      return { code: 'SUCCESS', message: '成功' };
    });
    sendJson(response, command.statusCode, command.body);
    return true;
  }
  if (!url.pathname.startsWith('/v1/')) {
    return false;
  }
  const auth = await authenticate(request);
  if (request.method === 'GET' && url.pathname === '/v1/onboarding') {
    sendJson(response, 200, { onboarding: await getOnboarding(auth) });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/onboarding/agreements/accept') {
    const body = await readJson(request);
    sendJson(response, 200, await acceptAgreements(auth, { ...body, requestId: request.requestId }));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/control-center-access') {
    sendJson(response, 200, await getOwnControlCenterAccess(auth));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/control-center-access/password') {
    sendJson(response, 200, await setOwnControlCenterPassword(auth, {
      ...(await readJson(request)),
      requestId: request.requestId
    }));
    return true;
  }
  if (isSampleOnly()) {
    const capability = onboardingWriteCapability(request.method, url.pathname);
    if (capability) await assertOnboardingWriteAccess(auth, capability);
  }
  if (request.method === 'POST' && url.pathname === '/v1/invoice-entry-tokens/resolve') {
    sendJson(response, 200, await resolveInvoiceEntry(auth, await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/invoice-entry-tokens') {
    const input = await readJson(request);
    if (isSampleOnly()) await assertOnboardingSampleAccess(auth, { entryMode: 'scan_order' });
    sendJson(response, 201, await issueInvoiceEntryToken(auth, input));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/invoice-requests') {
    const input = await readJson(request);
    const command = await runIdempotentCommand(request, response, {
      tenantId: auth.tenantId,
      scope: 'invoice_request_create',
      requestBody: input,
      statusCode: 201,
      resourceId: (body) => body.request && body.request.id
    }, async (repositoryClient) => {
      assertInvoiceInputAllowedForProductMode(input);
      assertNoClientSellerFields(input);
      if (input.entryMode) normalizeEntryMode(input.entryMode);
      let requestRecord;
      if (input.entryToken) {
        if (isSampleOnly()) await assertOnboardingWriteAccess(auth, 'account_metadata');
        const claim = await claimInvoiceEntryToken(auth, input.entryToken);
        if (isSampleOnly()) {
          try {
            await assertSellerTenantScanAccess(claim.scopedIdentity.tenantId);
          } catch (error) {
            await releaseInvoiceEntryToken(auth, claim).catch(() => {});
            throw error;
          }
        }
        if (claim.type === 'general') {
          const created = await createGeneralInvoiceDraft(claim, input);
          requestRecord = (await applyInvoiceRequestContract(claim.scopedIdentity, created.id, {
            entryMode: 'scan_general',
            requireAccount: true
          })).request;
          publish('invoice-request', { action: 'created', request: requestRecord });
        } else {
          let created = null;
          try {
            created = await createInvoiceRequest(
              claim.scopedIdentity,
              buildLockedInvoiceRequestInput(claim, input),
              { client: repositoryClient }
            );
            requestRecord = (await applyInvoiceRequestContract(claim.scopedIdentity, created.id, {
              entryMode: 'scan_order',
              requireAccount: true,
              repositoryClient
            })).request;
            await redeemInvoiceEntryToken(auth, claim, requestRecord.id);
          } catch (error) {
            if (created) {
              await redeemInvoiceEntryToken(auth, claim, created.id).catch(() => {});
            } else {
              await releaseInvoiceEntryToken(auth, claim).catch(() => {});
            }
            throw error;
          }
        }
      } else {
        const entryMode = input.entryMode || (input.entryCode ? 'scan_general' : 'manual');
        normalizeEntryMode(entryMode);
        if (isSampleOnly()) {
          await assertOnboardingSampleAccess(auth, { entryMode });
        }
        const created = await createInvoiceRequest(auth, { ...input, entryMode }, {
          client: repositoryClient
        });
        requestRecord = (await applyInvoiceRequestContract(auth, created.id, {
          entryMode,
          requireAccount: true,
          repositoryClient
        })).request;
      }
      return { request: requestRecord };
    });
    sendJson(response, command.statusCode, command.body);
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/invoice-items/search') {
    sendJson(response, 200, await searchInvoiceItems(auth, {
      q: url.searchParams.get('q'),
      businessScenario: url.searchParams.get('businessScenario'),
      entryCode: url.searchParams.get('entryCode'),
      customerId: url.searchParams.get('customerId'),
      source: url.searchParams.get('source'),
      offset: url.searchParams.get('offset'),
      limit: url.searchParams.get('limit')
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
    sendJson(response, 200, await getCustomerEntryByCode(auth, url.searchParams.get('code'), {
      tenantId: url.searchParams.get('tenantId')
    }));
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
    sendJson(response, 200, {
      requests: await listClientRequests(auth, {
        status: url.searchParams.get('status'),
        sourceChannel: url.searchParams.get('sourceChannel'),
        sourceBatchId: url.searchParams.get('sourceBatchId')
      })
    });
    return true;
  }
  const redLetterRequestMatch = url.pathname.match(/^\/v1\/invoice-requests\/([^/]+)\/red-letter-request$/);
  if (request.method === 'POST' && redLetterRequestMatch) {
    const body = await readJson(request);
    const sourceRequestId = decodeURIComponent(redLetterRequestMatch[1]);
    const command = await runIdempotentCommand(request, response, {
      tenantId: auth.tenantId,
      scope: 'red_letter_request_create',
      requestBody: { sourceRequestId, ...body },
      statusCode: 201,
      ttlDays: 365,
      resourceId: (result) => result.request && result.request.id
    }, async (repositoryClient) => {
      const created = await createRedLetterRequest(auth, sourceRequestId, body, {
        client: repositoryClient
      });
      created.request = (await applyInvoiceRequestContract(auth, created.request.id, {
        entryMode: 'red_letter',
        requireAccount: true,
        repositoryClient
      })).request;
      return {
        request: created.request,
        lifecycleAction: created.lifecycleAction
      };
    });
    sendJson(response, command.statusCode, command.body);
    return true;
  }
  const supplementRequestMatch = url.pathname.match(/^\/v1\/invoice-requests\/([^/]+)\/supplement$/);
  if ((request.method === 'PATCH' || request.method === 'POST') && supplementRequestMatch) {
    const input = await readJson(request);
    assertNoClientSellerFields(input);
    if (isSampleOnly()) await assertOnboardingSampleAccess(auth, { operation: 'edit' });
    const updated = await supplementClientRequest(
      auth,
      decodeURIComponent(supplementRequestMatch[1]),
      input
    );
    sendJson(response, 200, {
      request: (await applyInvoiceRequestContract(auth, updated.id, { requireAccount: true })).request
    });
    return true;
  }
  const resubmitRequestMatch = url.pathname.match(/^\/v1\/invoice-requests\/([^/]+)\/resubmit$/);
  if (request.method === 'POST' && resubmitRequestMatch) {
    const input = await readJson(request);
    assertNoClientSellerFields(input);
    if (isSampleOnly()) await assertOnboardingSampleAccess(auth, { operation: 'edit' });
    const updated = await resubmitClientRequest(
      auth,
      decodeURIComponent(resubmitRequestMatch[1]),
      input
    );
    sendJson(response, 200, {
      request: (await applyInvoiceRequestContract(auth, updated.id, { requireAccount: true })).request
    });
    return true;
  }
  const withdrawRequestMatch = url.pathname.match(/^\/v1\/invoice-requests\/([^/]+)\/withdraw$/);
  if (request.method === 'POST' && withdrawRequestMatch) {
    sendJson(response, 200, {
      request: await withdrawClientRequest(auth, decodeURIComponent(withdrawRequestMatch[1]))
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
    const qccQuota = await getQuota(auth.accountId);
    const invoiceQuota = await getInvoiceQuota(auth.tenantId);
    const sampleDraftQuota = await getSampleDraftQuota(auth.tenantId);
    sendJson(response, 200, {
      quota: qccQuota,
      qccQuota,
      invoiceQuota,
      sampleDraftQuota,
      quotas: { qcc: qccQuota, invoice: invoiceQuota, sample: sampleDraftQuota }
    });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/plans') {
    sendJson(response, 200, getSubscriptionPlans());
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/subscription') {
    if (isSampleOnly()) {
      const sampleDraftQuota = await getSampleDraftQuota(auth.tenantId);
      sendJson(response, 200, {
        subscription: {
          mode: 'free_sample',
          name: '免费样票版',
          paymentEnabled: false,
          sampleDraftQuota
        }
      });
      return true;
    }
    sendJson(response, 200, { subscription: await getInvoiceQuota(auth.tenantId) });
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
  if (request.method === 'POST' && url.pathname === '/v1/invoices/ocr') {
    const body = await readJson(request);
    if (!body.imageBase64 || body.imageBase64.length < 20) {
      throw Object.assign(new Error('请选择发票图片'), { statusCode: 400 });
    }
    const result = await recognizeInvoice(body.imageBase64, body.mimeType || 'image/jpeg');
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
    sendJson(response, 200, await getSellerProfileContext(auth.tenantId));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/tenant/seller-profile-change-requests') {
    sendJson(response, 200, await listClientSellerProfileChangeRequests(auth));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/tenant/seller-profile-change-requests') {
    sendJson(response, 201, await createSellerProfileChangeRequest(
      { ...auth, requestId: request.requestId },
      await readJson(request)
    ));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/invoice-inventory') {
    sendJson(response, 200, await listInvoiceInventory(auth, {
      type: url.searchParams.get('type'),
      status: url.searchParams.get('status')
    }));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/tax-reporting') {
    sendJson(response, 200, {
      ...(await listTaxReportingRecords(auth, {
        type: url.searchParams.get('type'),
        status: url.searchParams.get('status')
      })),
      bridge: getTaxControlReportStatus()
    });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/tax-reporting/records') {
    sendJson(response, 201, await createTaxReportingRecord(auth, await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/tax-reporting/auto-report') {
    sendJson(response, 201, await runTaxControlAutoReport(auth, await readJson(request)));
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
    if (body.type !== 'subscription') {
      throw Object.assign(new Error('按张或按批次支付已下线；只能按正式价格表购买月度套餐'), {
        statusCode: 409,
        code: 'PER_INVOICE_PAYMENT_REMOVED'
      });
    }
    sendJson(response, 201, await createSubscriptionPaymentOrder(auth, body));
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
  if (request.method === 'GET' && url.pathname === '/v1/batches/import-template') {
    const buffer = buildImportTemplateWorkbook();
    sendBuffer(response, 200, buffer, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': "attachment; filename*=UTF-8''batch-invoice-template.xlsx",
      'Cache-Control': 'no-store'
    });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/batches/demo') {
    if (isSampleOnly()) await assertOnboardingSampleAccess(auth, { entryMode: 'batch' });
    const batch = await createBatch(auth.accountId, auth.tenantId, {
      name: '演示批量开票',
      tasks: createDemoTasks()
    });
    sendJson(response, 201, { batch });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/batches/import') {
    if (isSampleOnly()) await assertOnboardingSampleAccess(auth, { entryMode: 'batch' });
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
    if (isSampleOnly()) await assertOnboardingSampleAccess(auth, { entryMode: 'batch' });
    const batch = await createBatch(
      auth.accountId,
      auth.tenantId,
      await readJson(request)
    );
    sendJson(response, 201, { batch });
    return true;
  }
  const batchMatch = url.pathname.match(/^\/v1\/batches\/([^/]+)$/);
  const batchResultsMatch = url.pathname.match(/^\/v1\/batches\/([^/]+)\/results$/);
  if (request.method === 'GET' && batchResultsMatch) {
    sendJson(response, 200, await getBatchResults(
      auth.accountId,
      auth.tenantId,
      decodeURIComponent(batchResultsMatch[1])
    ));
    return true;
  }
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
    if (isSampleOnly()) await assertOnboardingSampleAccess(auth, { entryMode: 'batch' });
    const body = await readJson(request);
    const batchId = decodeURIComponent(confirmMatch[1]);
    const command = await runIdempotentCommand(request, response, {
      tenantId: auth.tenantId,
      scope: 'batch_confirm',
      requestBody: { batchId, ...body },
      resourceId: () => batchId
    }, async (repositoryClient) => {
      const result = await confirmBatch(
        auth.accountId,
        auth.tenantId,
        batchId,
        body.paymentOrderId,
        { client: repositoryClient }
      );
      for (let index = 0; index < (result.invoiceRequests || []).length; index += 1) {
        result.invoiceRequests[index] = (await applyInvoiceRequestContract(
          auth,
          result.invoiceRequests[index].id,
          { entryMode: 'batch', requireAccount: true, repositoryClient }
        )).request;
      }
      (result.invoiceRequests || []).forEach((item) => {
        publish('invoice-request', { action: 'created', request: item });
      });
      return result;
    });
    sendJson(response, command.statusCode, command.body);
    return true;
  }
  const bulkTaskMatch = url.pathname.match(/^\/v1\/batches\/([^/]+)\/tasks\/bulk$/);
  if (request.method === 'PATCH' && bulkTaskMatch) {
    sendJson(
      response,
      200,
      await bulkUpdateBatchTasks(
        auth.accountId,
        auth.tenantId,
        decodeURIComponent(bulkTaskMatch[1]),
        await readJson(request)
      )
    );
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
  assertNoClientSellerFields,
  handleClientRoute
};
