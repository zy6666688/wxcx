'use strict';

const { readJson, sendJson } = require('../http-utils');
const { getClientInvoiceMenu, getIssuerInvoiceMenu, updateIssuerInvoiceMenu } = require('../invoice-menu-service');
const { getTaxStandards } = require('../tax-standard-service');
const {
  approveRequestCompliance,
  evaluateRequestCompliance,
  getComplianceScenarioCoverage,
  getComplianceRules,
  importComplianceRules,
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

async function handleKnowledgeRoute(request, response, url, context) {
  const { authenticate, requireIssuer } = context;
  if (request.method === 'GET' && url.pathname === '/v1/invoice-schema') {
    await authenticate(request);
    sendJson(response, 200, getInvoiceSchema({
      invoiceType: url.searchParams.get('invoiceType'),
      businessScenario: url.searchParams.get('businessScenario')
    }));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/invoice-menu') {
    sendJson(response, 200, await getClientInvoiceMenu(await authenticate(request)));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/v1/tax-standards') {
    await authenticate(request);
    sendJson(response, 200, getTaxStandards());
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/invoice-schema') {
    await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, getInvoiceSchema({
      invoiceType: url.searchParams.get('invoiceType'),
      businessScenario: url.searchParams.get('businessScenario')
    }));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/sample-templates') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, collectSampleTemplateStatus());
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/invoice-menu') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await getIssuerInvoiceMenu());
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/issuer/api/invoice-menu') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await updateIssuerInvoiceMenu(await readJson(request)));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/tax-mappings') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await getIssuerTaxMappings());
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/issuer/api/tax-mappings') {
    const identity = await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await updateIssuerTaxMappings(await readJson(request), identity));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/tax-policies') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await getIssuerTaxPolicies());
    return true;
  }
  if (request.method === 'PUT' && url.pathname === '/issuer/api/tax-policies') {
    const identity = await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await updateIssuerTaxPolicies(await readJson(request), identity));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/tax-standards') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, getTaxStandards());
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/compliance/rules') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await getComplianceRules());
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/compliance/scenario-coverage') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await getComplianceScenarioCoverage());
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/compliance/rules/validate') {
    await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await validateComplianceRules(await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/compliance/rules/import') {
    const identity = await requireIssuer(request, url, 'menu.manage');
    sendJson(response, 200, await importComplianceRules(await readJson(request), identity));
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
