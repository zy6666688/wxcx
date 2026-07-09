'use strict';

const { readJson, readUploadInput, sendJson } = require('../http-utils');
const {
  deleteClientInvoiceMenuItem,
  getClientInvoiceMenu,
  getIssuerInvoiceMenu,
  importClientInvoiceMenuItems,
  listClientInvoiceMenuItems,
  saveClientInvoiceMenuItem,
  updateIssuerInvoiceMenu
} = require('../invoice-menu-service');
const { getTaxStandards } = require('../tax-standard-service');
const {
  activateRequiredTaxPolicyBaseline,
  approveRequestCompliance,
  evaluateRequestCompliance,
  getComplianceScenarioCoverage,
  getComplianceRules,
  importComplianceRules,
  listComplianceReviews,
  validateComplianceRules
} = require('../compliance-service');
const {
  getIssuerTaxMappings,
  getIssuerTaxPolicies,
  updateIssuerTaxMappings,
  updateIssuerTaxPolicies
} = require('../tax-mapping-service');
const { getInvoiceSchema } = require('../invoice-schema-service');
const { collectSampleTemplateStatus } = require('../sample-template-service');
const { assertOnboardingWriteAccess } = require('../onboarding-service');
const { isSampleOnly } = require('../product-mode');

function invoiceSchemaInput(url) {
  return {
    invoiceType: url.searchParams.get('invoiceType'),
    businessScenario: url.searchParams.get('businessScenario'),
    tollTaxTreatment: url.searchParams.get('tollTaxTreatment'),
    actionType: url.searchParams.get('actionType') || url.searchParams.get('invoiceAction'),
    entryMode: url.searchParams.get('entryMode'),
    amount: url.searchParams.get('amount'),
    redLetterMode: url.searchParams.get('redLetterMode'),
    originalIssuedBySystem: url.searchParams.get('originalIssuedBySystem'),
    counterpartyConfirmationRequired: url.searchParams.get('counterpartyConfirmationRequired'),
    previousCapabilityKey: url.searchParams.get('previousCapabilityKey')
  };
}

async function handleKnowledgeRoute(request, response, url, context) {
  const { authenticate, requireIssuer } = context;
  if (isSampleOnly()
    && ['POST', 'PUT', 'DELETE'].includes(request.method)
    && (url.pathname === '/v1/client-invoice-menu/items'
      || url.pathname === '/v1/client-invoice-menu/import'
      || /^\/v1\/client-invoice-menu\/items\/[^/]+$/.test(url.pathname))) {
    await assertOnboardingWriteAccess(await authenticate(request), 'approved_sample');
  }
  if (request.method === 'GET' && url.pathname === '/v1/invoice-schema') {
    const identity = await authenticate(request);
    sendJson(response, 200, await getInvoiceSchema(invoiceSchemaInput(url), identity));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/invoice-menu') {
    sendJson(response, 200, await getClientInvoiceMenu(await authenticate(request)));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/client-invoice-menu/items') {
    sendJson(response, 200, await listClientInvoiceMenuItems(await authenticate(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/client-invoice-menu/items') {
    sendJson(response, 201, await saveClientInvoiceMenuItem(await authenticate(request), await readJson(request)));
    return true;
  }
  const clientItemMatch = url.pathname.match(/^\/v1\/client-invoice-menu\/items\/([^/]+)$/);
  if (request.method === 'PUT' && clientItemMatch) {
    sendJson(response, 200, await saveClientInvoiceMenuItem(await authenticate(request), {
      ...(await readJson(request)),
      id: decodeURIComponent(clientItemMatch[1])
    }));
    return true;
  }
  if (request.method === 'DELETE' && clientItemMatch) {
    sendJson(response, 200, await deleteClientInvoiceMenuItem(await authenticate(request), decodeURIComponent(clientItemMatch[1])));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/v1/client-invoice-menu/import') {
    sendJson(response, 201, await importClientInvoiceMenuItems(await authenticate(request), await readUploadInput(request)));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/tax-standards') {
    await authenticate(request);
    sendJson(response, 200, getTaxStandards());
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/invoice-schema') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await getInvoiceSchema(invoiceSchemaInput(url), identity));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/sample-templates') {
    await requireIssuer(request, url, 'compliance.reference.view');
    sendJson(response, 200, collectSampleTemplateStatus());
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/invoice-menu') {
    await requireIssuer(request, url, 'compliance.reference.view');
    sendJson(response, 200, await getIssuerInvoiceMenu());
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/issuer/api/invoice-menu') {
    await requireIssuer(request, url, 'platform.release.manage');
    sendJson(response, 200, await updateIssuerInvoiceMenu(await readJson(request)));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/tax-mappings') {
    await requireIssuer(request, url, 'compliance.reference.view');
    sendJson(response, 200, await getIssuerTaxMappings());
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/issuer/api/tax-mappings') {
    const identity = await requireIssuer(request, url, 'platform.release.manage');
    sendJson(response, 200, await updateIssuerTaxMappings(await readJson(request), identity));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/tax-policies') {
    await requireIssuer(request, url, 'compliance.reference.view');
    sendJson(response, 200, await getIssuerTaxPolicies());
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/issuer/api/tax-policies') {
    const identity = await requireIssuer(request, url, 'platform.release.manage');
    sendJson(response, 200, await updateIssuerTaxPolicies(await readJson(request), identity));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/tax-standards') {
    await requireIssuer(request, url, 'compliance.reference.view');
    sendJson(response, 200, getTaxStandards());
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/compliance/rules') {
    await requireIssuer(request, url, 'compliance.reference.view');
    sendJson(response, 200, await getComplianceRules());
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/compliance/reviews') {
    const identity = await requireIssuer(request, url, 'invoice.request.review');
    sendJson(response, 200, await listComplianceReviews({
      status: url.searchParams.get('status'),
      category: url.searchParams.get('category'),
      tenantId: url.searchParams.get('tenantId'),
      q: url.searchParams.get('q')
    }, identity));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/compliance/scenario-coverage') {
    await requireIssuer(request, url, 'compliance.reference.view');
    sendJson(response, 200, await getComplianceScenarioCoverage());
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/compliance/rules/validate') {
    await requireIssuer(request, url, 'compliance.reference.view');
    sendJson(response, 200, await validateComplianceRules(await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/compliance/rules/import') {
    const identity = await requireIssuer(request, url, 'platform.release.manage');
    sendJson(response, 200, await importComplianceRules(await readJson(request), identity));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/compliance/tax-policy-baseline/activate') {
    const identity = await requireIssuer(request, url, 'platform.release.manage');
    sendJson(response, 200, await activateRequiredTaxPolicyBaseline(identity));
    return true;
  }
  const evaluateMatch = url.pathname.match(/^\/issuer\/api\/compliance\/evaluate-request\/([^/]+)$/);
  if (request.method === 'GET' && evaluateMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await evaluateRequestCompliance(decodeURIComponent(evaluateMatch[1]), identity));
    return true;
  }
  const approveMatch = url.pathname.match(/^\/issuer\/api\/compliance\/reviews\/([^/]+)\/approve$/);
  if (request.method === 'POST' && approveMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.review');
    sendJson(response, 200, await approveRequestCompliance(
      decodeURIComponent(approveMatch[1]),
      await readJson(request),
      identity
    ));
    return true;
  }
  return false;
}

module.exports = {
  handleKnowledgeRoute
};
