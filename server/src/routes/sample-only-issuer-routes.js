'use strict';

const { readJson, sendJson } = require('../http-utils');
const { getIssuerRequest, listIssuerRequests } = require('../sample-only-request-query');
const { updateIssuerSample } = require('../invoice-request-builder-runtime');
const {
  approveSellerProfileChangeRequest,
  getSellerProfileEvidenceAttachment,
  listIssuerSellerProfileChangeRequests,
  rejectSellerProfileChangeRequest
} = require('../seller-profile-change-service');
const { getIssuerAttachment } = require('../sample-only-attachment-service');
const { sendAttachment } = require('../sample-only-file-response');
const { isSampleOnly } = require('../product-mode');

function assertSampleOnly() {
  if (isSampleOnly()) return;
  throw Object.assign(new Error('sample-only route loaded outside sample-only product mode'), {
    statusCode: 503,
    code: 'BUILD_PRODUCT_MODE_MISMATCH'
  });
}

async function handleIssuerRequestRoute(request, response, url, context) {
  assertSampleOnly();
  const { requireIssuer } = context;

  if (request.method === 'GET' && url.pathname === '/issuer/api/requests') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, {
      requests: await listIssuerRequests({
        identity,
        status: url.searchParams.get('status'),
        keyword: url.searchParams.get('keyword')
      })
    });
    return true;
  }

  const sampleMatch = url.pathname.match(/^\/issuer\/api\/requests\/([^/]+)\/sample$/);
  if (request.method === 'PATCH' && sampleMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.review');
    sendJson(response, 200, {
      request: await updateIssuerSample(
        decodeURIComponent(sampleMatch[1]),
        await readJson(request),
        identity
      )
    });
    return true;
  }

  const requestMatch = url.pathname.match(/^\/issuer\/api\/requests\/([^/]+)$/);
  if (request.method === 'GET' && requestMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, {
      request: await getIssuerRequest(decodeURIComponent(requestMatch[1]), identity)
    });
    return true;
  }

  if (request.method === 'GET' && url.pathname === '/issuer/api/seller-profile-change-requests') {
    const identity = await requireIssuer(request, url, 'seller_profile.review');
    sendJson(response, 200, await listIssuerSellerProfileChangeRequests(identity, {
      status: url.searchParams.get('status')
    }));
    return true;
  }

  const sellerActionMatch = url.pathname.match(
    /^\/issuer\/api\/seller-profile-change-requests\/([^/]+)\/(approve|reject)$/
  );
  if (request.method === 'POST' && sellerActionMatch) {
    const identity = await requireIssuer(request, url, 'seller_profile.review');
    const input = { ...(await readJson(request)), requestId: request.requestId };
    const handler = sellerActionMatch[2] === 'approve'
      ? approveSellerProfileChangeRequest
      : rejectSellerProfileChangeRequest;
    sendJson(response, 200, await handler(identity, decodeURIComponent(sellerActionMatch[1]), input));
    return true;
  }

  const evidenceMatch = url.pathname.match(
    /^\/issuer\/api\/seller-profile-change-requests\/([^/]+)\/evidence\/([^/]+)\/download$/
  );
  if (request.method === 'GET' && evidenceMatch) {
    const identity = await requireIssuer(request, url, 'seller_profile.review');
    await sendAttachment(response, await getSellerProfileEvidenceAttachment(
      { ...identity, requestId: request.requestId },
      decodeURIComponent(evidenceMatch[1]),
      decodeURIComponent(evidenceMatch[2])
    ));
    return true;
  }

  const attachmentMatch = url.pathname.match(/^\/issuer\/api\/attachments\/([^/]+)\/download$/);
  if (request.method === 'GET' && attachmentMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.export');
    await sendAttachment(response, await getIssuerAttachment(identity, decodeURIComponent(attachmentMatch[1])));
    return true;
  }

  return false;
}

module.exports = { handleIssuerRequestRoute };
