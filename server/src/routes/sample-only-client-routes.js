'use strict';

const { readJson, readUploadInput, sendBuffer, sendJson } = require('../http-utils');
const { login } = require('../auth-service');
const { getQuota } = require('../account-service');
const { searchHistory } = require('../company-repository');
const { getSellerProfileContext } = require('../seller-profile-runtime');
const {
  confirmBatch,
  bulkUpdateBatchTasks,
  createBatch,
  getBatch,
  getBatchResults,
  listBatches,
  updateBatchTask
} = require('../batch-runtime');
const { buildImportTemplateWorkbook, importBatch } = require('../batch-import-service');
const {
  createInvoiceRequest,
  resubmitClientRequest,
  supplementClientRequest,
  withdrawClientRequest
} = require('../invoice-request-builder-runtime');
const { listClientRequests } = require('../sample-only-request-query');
const {
  listClientMessages,
  markAllClientMessagesRead,
  markClientMessageRead
} = require('../client-message-runtime');
const {
  getClientAttachment,
  listClientAttachments,
  uploadAttachment
} = require('../sample-only-attachment-service');
const {
  getCustomerEntryByCode,
  getTenantPreferences,
  updateTenantPreferences
} = require('../tenant-ops-runtime');
const { resolveInvoiceDraft } = require('../invoice-draft-service');
const { previewDiscount } = require('../invoice-adjustment-service');
const { getInvoiceMemory } = require('../invoice-memory-runtime');
const { searchInvoiceItems } = require('../invoice-menu-service');
const { searchAccountSubjects } = require('../account-subject-service');
const {
  createSellerProfileChangeRequest,
  listClientSellerProfileChangeRequests
} = require('../seller-profile-change-service');
const { sendAttachment } = require('../sample-only-file-response');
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
const { assertInvoiceInputAllowedForProductMode } = require('../product-mode');
const { getSampleDraftQuota } = require('../sample-draft-quota-service');
const {
  getOwnControlCenterAccess,
  setOwnControlCenterPassword
} = require('../rbac-service');

const CLIENT_SELLER_FIELDS = ['seller', 'sellerTaxpayerType', 'taxMethod', 'taxPortalLogin'];
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function onboardingWriteCapability(method, pathname) {
  if (!WRITE_METHODS.has(method)) return '';
  if (pathname === '/v1/invoice-entry-tokens/resolve' || pathname === '/v1/invoice-requests') return '';
  if (pathname === '/v1/tenant/seller-profile-change-requests') return 'seller_application';
  if (pathname === '/v1/attachments') return 'subject_material';
  if (pathname === '/v1/notifications/subscription-intents'
    || pathname === '/v1/messages/read-all'
    || /^\/v1\/messages\/[^/]+\/read$/.test(pathname)) return 'account_metadata';
  if (pathname === '/v1/invoice-drafts/resolve'
    || pathname === '/v1/invoice-adjustments/discount-preview'
    || pathname === '/v1/lazy-invoice/draft'
    || /^\/v1\/invoice-requests\/[^/]+\/(?:supplement|resubmit|withdraw)$/.test(pathname)) return 'manual_sample';
  return 'approved_sample';
}

function assertNoClientSellerFields(input = {}) {
  const fields = CLIENT_SELLER_FIELDS.filter((key) => Object.prototype.hasOwnProperty.call(input, key));
  if (!fields.length) return;
  throw Object.assign(new Error('销售方资料只能使用服务端主体档案或待审核首次主体申请'), {
    statusCode: 400,
    code: 'CLIENT_SELLER_FIELDS_FORBIDDEN',
    fields
  });
}

function providerDisabled(provider) {
  throw Object.assign(new Error(`${provider} 当前未开放，请手工录入并上传原始材料供人工审核`), {
    statusCode: 503,
    code: 'PROVIDER_DISABLED',
    provider
  });
}

function normalizeSearchKeyword(value) {
  const keyword = String(value || '').trim();
  if (keyword.length < 2 || keyword.length > 60) {
    throw Object.assign(new Error('企业关键字长度必须为 2 至 60 个字符'), {
      statusCode: 400,
      code: 'COMPANY_SEARCH_KEYWORD_INVALID'
    });
  }
  return keyword;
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
        remark: draft.remark || '根据交易说明生成的样票草稿，请人工核对后保存。'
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
      result.searchMatch ? `已匹配：${result.searchMatch.title || result.searchMatch.itemName}` : '未匹配项目库，请人工确认'
    ].filter(Boolean)
  };
}

async function createSampleRequest(auth, input) {
  assertInvoiceInputAllowedForProductMode(input);
  assertNoClientSellerFields(input);
  if (input.entryMode) normalizeEntryMode(input.entryMode);

  if (!input.entryToken) {
    const entryMode = input.entryMode || (input.entryCode ? 'scan_general' : 'manual');
    normalizeEntryMode(entryMode);
    await assertOnboardingSampleAccess(auth, { entryMode });
    const created = await createInvoiceRequest(auth, { ...input, entryMode });
    return (await applyInvoiceRequestContract(auth, created.id, {
      entryMode,
      requireAccount: true
    })).request;
  }

  await assertOnboardingWriteAccess(auth, 'account_metadata');
  const claim = await claimInvoiceEntryToken(auth, input.entryToken);
  try {
    await assertSellerTenantScanAccess(claim.scopedIdentity.tenantId);
  } catch (error) {
    await releaseInvoiceEntryToken(auth, claim).catch(() => {});
    throw error;
  }

  if (claim.type === 'general') {
    const created = await createGeneralInvoiceDraft(claim, input);
    return (await applyInvoiceRequestContract(claim.scopedIdentity, created.id, {
      entryMode: 'scan_general',
      requireAccount: true
    })).request;
  }

  let created = null;
  try {
    created = await createInvoiceRequest(claim.scopedIdentity, buildLockedInvoiceRequestInput(claim, input));
    const request = (await applyInvoiceRequestContract(claim.scopedIdentity, created.id, {
      entryMode: 'scan_order',
      requireAccount: true
    })).request;
    await redeemInvoiceEntryToken(auth, claim, request.id);
    return request;
  } catch (error) {
    if (created) await redeemInvoiceEntryToken(auth, claim, created.id).catch(() => {});
    else await releaseInvoiceEntryToken(auth, claim).catch(() => {});
    throw error;
  }
}

async function handleSampleOnlyClientRoute(request, response, url, context) {
  const { authenticate } = context;
  if (request.method === 'POST' && url.pathname === '/v1/auth/login') {
    sendJson(response, 200, await login({ ...(await readJson(request)), requestId: request.requestId }));
    return true;
  }
  if (!url.pathname.startsWith('/v1/')) return false;

  const auth = await authenticate(request);
  if (request.method === 'GET' && url.pathname === '/v1/onboarding') {
    sendJson(response, 200, { onboarding: await getOnboarding(auth) });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/onboarding/agreements/accept') {
    sendJson(response, 200, await acceptAgreements(auth, {
      ...(await readJson(request)),
      requestId: request.requestId
    }));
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

  if (url.pathname === '/v1/licenses/ocr') providerDisabled('license_ocr');
  if (url.pathname === '/v1/invoices/ocr') providerDisabled('invoice_ocr');

  const writeCapability = onboardingWriteCapability(request.method, url.pathname);
  if (writeCapability) await assertOnboardingWriteAccess(auth, writeCapability);

  if (request.method === 'POST' && url.pathname === '/v1/invoice-entry-tokens/resolve') {
    sendJson(response, 200, await resolveInvoiceEntry(auth, await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/invoice-entry-tokens') {
    await assertOnboardingSampleAccess(auth, { entryMode: 'scan_order' });
    sendJson(response, 201, await issueInvoiceEntryToken(auth, await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/invoice-requests') {
    sendJson(response, 201, { request: await createSampleRequest(auth, await readJson(request)) });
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

  const supplementMatch = url.pathname.match(/^\/v1\/invoice-requests\/([^/]+)\/supplement$/);
  if (request.method === 'PATCH' && supplementMatch) {
    const input = await readJson(request);
    assertNoClientSellerFields(input);
    await assertOnboardingSampleAccess(auth, { operation: 'edit' });
    const updated = await supplementClientRequest(auth, decodeURIComponent(supplementMatch[1]), input);
    sendJson(response, 200, {
      request: (await applyInvoiceRequestContract(auth, updated.id, { requireAccount: true })).request
    });
    return true;
  }
  const resubmitMatch = url.pathname.match(/^\/v1\/invoice-requests\/([^/]+)\/resubmit$/);
  if (request.method === 'POST' && resubmitMatch) {
    const input = await readJson(request);
    assertNoClientSellerFields(input);
    await assertOnboardingSampleAccess(auth, { operation: 'edit' });
    const updated = await resubmitClientRequest(auth, decodeURIComponent(resubmitMatch[1]), input);
    sendJson(response, 200, {
      request: (await applyInvoiceRequestContract(auth, updated.id, { requireAccount: true })).request
    });
    return true;
  }
  const withdrawMatch = url.pathname.match(/^\/v1\/invoice-requests\/([^/]+)\/withdraw$/);
  if (request.method === 'POST' && withdrawMatch) {
    await assertOnboardingSampleAccess(auth, { operation: 'edit' });
    sendJson(response, 200, {
      request: await withdrawClientRequest(auth, decodeURIComponent(withdrawMatch[1]))
    });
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
    sendJson(response, 200, await searchAccountSubjects(auth, { q: url.searchParams.get('q') }));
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

  if (request.method === 'GET' && url.pathname === '/v1/messages') {
    sendJson(response, 200, await listClientMessages(auth, { limit: url.searchParams.get('limit') }));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/messages/read-all') {
    sendJson(response, 200, await markAllClientMessagesRead(auth));
    return true;
  }
  const messageMatch = url.pathname.match(/^\/v1\/messages\/([^/]+)\/read$/);
  if (request.method === 'PATCH' && messageMatch) {
    sendJson(response, 200, {
      message: await markClientMessageRead(auth, decodeURIComponent(messageMatch[1]))
    });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/attachments') {
    sendJson(response, 201, { attachment: await uploadAttachment(auth, await readUploadInput(request)) });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/attachments') {
    sendJson(response, 200, {
      attachments: await listClientAttachments(auth, { requestId: url.searchParams.get('requestId') })
    });
    return true;
  }
  const attachmentMatch = url.pathname.match(/^\/v1\/attachments\/([^/]+)\/download$/);
  if (request.method === 'GET' && attachmentMatch) {
    await sendAttachment(response, await getClientAttachment(auth, decodeURIComponent(attachmentMatch[1])));
    return true;
  }

  if (request.method === 'GET' && url.pathname === '/v1/account/quota') {
    const qccQuota = await getQuota(auth.accountId);
    const sampleDraftQuota = await getSampleDraftQuota(auth.tenantId);
    sendJson(response, 200, {
      quota: qccQuota,
      qccQuota,
      invoiceQuota: null,
      sampleDraftQuota,
      quotas: { qcc: qccQuota, invoice: null, sample: sampleDraftQuota }
    });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/subscription') {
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
  if (request.method === 'GET' && url.pathname === '/v1/companies/search') {
    const keyword = normalizeSearchKeyword(url.searchParams.get('keyword'));
    const results = await searchHistory(auth.tenantId, keyword);
    sendJson(response, 200, {
      results,
      source: 'history',
      externalProvider: 'disabled',
      quota: await getQuota(auth.accountId)
    });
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

  if (request.method === 'GET' && url.pathname === '/v1/batches') {
    sendJson(response, 200, { batches: await listBatches(auth.accountId, auth.tenantId) });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/batches/import-template') {
    sendBuffer(response, 200, buildImportTemplateWorkbook(), {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': "attachment; filename*=UTF-8''batch-invoice-template.xlsx",
      'Cache-Control': 'no-store'
    });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/batches/import') {
    await assertOnboardingSampleAccess(auth, { entryMode: 'batch' });
    sendJson(response, 201, await importBatch(auth.accountId, auth.tenantId, await readUploadInput(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/batches') {
    await assertOnboardingSampleAccess(auth, { entryMode: 'batch' });
    sendJson(response, 201, {
      batch: await createBatch(auth.accountId, auth.tenantId, await readJson(request))
    });
    return true;
  }
  const batchResultsMatch = url.pathname.match(/^\/v1\/batches\/([^/]+)\/results$/);
  if (request.method === 'GET' && batchResultsMatch) {
    sendJson(response, 200, await getBatchResults(
      auth.accountId,
      auth.tenantId,
      decodeURIComponent(batchResultsMatch[1])
    ));
    return true;
  }
  const batchMatch = url.pathname.match(/^\/v1\/batches\/([^/]+)$/);
  if (request.method === 'GET' && batchMatch) {
    sendJson(response, 200, {
      batch: await getBatch(auth.accountId, auth.tenantId, decodeURIComponent(batchMatch[1]))
    });
    return true;
  }
  const confirmMatch = url.pathname.match(/^\/v1\/batches\/([^/]+)\/confirm$/);
  if (request.method === 'POST' && confirmMatch) {
    await assertOnboardingSampleAccess(auth, { entryMode: 'batch' });
    const result = await confirmBatch(
      auth.accountId,
      auth.tenantId,
      decodeURIComponent(confirmMatch[1])
    );
    for (let index = 0; index < (result.invoiceRequests || []).length; index += 1) {
      result.invoiceRequests[index] = (await applyInvoiceRequestContract(
        auth,
        result.invoiceRequests[index].id,
        { entryMode: 'batch', requireAccount: true }
      )).request;
    }
    sendJson(response, 200, result);
    return true;
  }
  const bulkTaskMatch = url.pathname.match(/^\/v1\/batches\/([^/]+)\/tasks\/bulk$/);
  if (request.method === 'PATCH' && bulkTaskMatch) {
    sendJson(response, 200, await bulkUpdateBatchTasks(
      auth.accountId,
      auth.tenantId,
      decodeURIComponent(bulkTaskMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  const taskMatch = url.pathname.match(/^\/v1\/batches\/([^/]+)\/tasks\/([^/]+)$/);
  if (request.method === 'PATCH' && taskMatch) {
    sendJson(response, 200, {
      batch: await updateBatchTask(
        auth.accountId,
        auth.tenantId,
        decodeURIComponent(taskMatch[1]),
        decodeURIComponent(taskMatch[2]),
        await readJson(request)
      )
    });
    return true;
  }

  return false;
}

module.exports = {
  assertNoClientSellerFields,
  handleClientRoute: handleSampleOnlyClientRoute,
  handleSampleOnlyClientRoute,
  normalizeSearchKeyword,
  providerDisabled
};
