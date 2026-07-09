'use strict';

const { readJson, readUploadInput, sendJson } = require('../http-utils');
const {
  deleteClientInvoiceMenuItem,
  getClientInvoiceMenu,
  importClientInvoiceMenuItems,
  listClientInvoiceMenuItems,
  saveClientInvoiceMenuItem
} = require('../invoice-menu-service');
const { getTaxStandards } = require('../tax-standard-service');
const { getInvoiceSchema } = require('../invoice-schema-service');
const { assertOnboardingWriteAccess } = require('../onboarding-service');

function schemaInput(url) {
  return {
    invoiceType: url.searchParams.get('invoiceType'),
    businessScenario: url.searchParams.get('businessScenario'),
    tollTaxTreatment: url.searchParams.get('tollTaxTreatment'),
    actionType: 'blue',
    entryMode: url.searchParams.get('entryMode'),
    amount: url.searchParams.get('amount'),
    previousCapabilityKey: url.searchParams.get('previousCapabilityKey')
  };
}

async function handleKnowledgeRoute(request, response, url, context) {
  const { authenticate } = context;
  if (request.method === 'GET' && url.pathname === '/v1/invoice-schema') {
    const identity = await authenticate(request);
    sendJson(response, 200, await getInvoiceSchema(schemaInput(url), identity));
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
  if (request.method === 'GET' && url.pathname === '/v1/client-invoice-menu/items') {
    sendJson(response, 200, await listClientInvoiceMenuItems(await authenticate(request)));
    return true;
  }

  const itemMatch = url.pathname.match(/^\/v1\/client-invoice-menu\/items\/([^/]+)$/);
  const isMenuWrite = (request.method === 'POST' && url.pathname === '/v1/client-invoice-menu/items')
    || (['PUT', 'DELETE'].includes(request.method) && itemMatch)
    || (request.method === 'POST' && url.pathname === '/v1/client-invoice-menu/import');
  if (!isMenuWrite) return false;

  const identity = await authenticate(request);
  await assertOnboardingWriteAccess(identity, 'approved_sample');
  if (request.method === 'POST' && url.pathname === '/v1/client-invoice-menu/items') {
    sendJson(response, 201, await saveClientInvoiceMenuItem(identity, await readJson(request)));
  } else if (request.method === 'PUT' && itemMatch) {
    sendJson(response, 200, await saveClientInvoiceMenuItem(identity, {
      ...(await readJson(request)),
      id: decodeURIComponent(itemMatch[1])
    }));
  } else if (request.method === 'DELETE' && itemMatch) {
    sendJson(response, 200, await deleteClientInvoiceMenuItem(identity, decodeURIComponent(itemMatch[1])));
  } else {
    sendJson(response, 201, await importClientInvoiceMenuItems(identity, await readUploadInput(request)));
  }
  return true;
}

module.exports = { handleKnowledgeRoute };
