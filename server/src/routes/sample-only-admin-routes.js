'use strict';

const { readJson, sendJson } = require('../http-utils');
const { activateRequiredTaxPolicyBaseline } = require('../compliance-service');
const { isSampleOnly } = require('../product-mode');
const {
  deleteSampleCoordinateDraft,
  exportSampleCoordinateDrafts,
  listSampleCoordinateDrafts,
  saveSampleCoordinateDraft
} = require('../sample-coordinate-draft-service');

async function handleAdminRoute(request, response, url, context) {
  if (!isSampleOnly()) {
    throw Object.assign(new Error('sample-only admin route loaded outside sample-only mode'), {
      statusCode: 503,
      code: 'BUILD_PRODUCT_MODE_MISMATCH'
    });
  }
  if (request.method === 'POST' && url.pathname === '/admin/api/system/tax-policy-baseline/activate') {
    const identity = await context.requireIssuer(request, url, 'platform.release.manage');
    sendJson(response, 200, await activateRequiredTaxPolicyBaseline(identity));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/system/sample-coordinate-drafts') {
    await context.requireIssuer(request, url, 'platform.release.manage');
    sendJson(response, 200, await listSampleCoordinateDrafts());
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/admin/api/system/sample-coordinate-drafts') {
    const identity = await context.requireIssuer(request, url, 'platform.release.manage');
    sendJson(response, 200, await saveSampleCoordinateDraft(identity, await readJson(request)));
    return true;
  }
  if (request.method === 'DELETE' && url.pathname === '/admin/api/system/sample-coordinate-drafts') {
    const identity = await context.requireIssuer(request, url, 'platform.release.manage');
    sendJson(response, 200, await deleteSampleCoordinateDraft(identity, await readJson(request)));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/system/sample-coordinate-drafts/export') {
    const identity = await context.requireIssuer(request, url, 'platform.release.manage');
    sendJson(response, 200, await exportSampleCoordinateDrafts(identity));
    return true;
  }
  return false;
}

module.exports = { handleAdminRoute };
