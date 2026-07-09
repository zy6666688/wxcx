'use strict';

const { createHash } = require('node:crypto');
const { readBusinessState } = require('./repositories/business-repository');
const { applyTaxMappingToItem } = require('../../utils/tax-mapping-config');
const {
  getBusinessScenarioConfig,
  missingScenarioFields,
  normalizeBusinessScenario
} = require('../../utils/business-scenario-config');
const { resolveTaxPolicy } = require('../../utils/tax-policy');
const { getTaxMappingsFromStore, getTaxPolicyRulesFromStore } = require('./tax-mapping-service');
const { STATUS_LABELS } = require('./sample-only-invoice-request-decorator');

// Only sample lifecycle states may contribute to sample drafting history.
// Rejected/cancelled drafts are intentionally excluded because their contents
// have not passed the sample review workflow.
const SAMPLE_MEMORY_STATUSES = new Set([
  'draft',
  'submitted',
  'pending',
  'claimed',
  'needs_customer_info',
  'reviewing'
]);

function clean(value) {
  return String(value || '').trim();
}

function searchText(value) {
  return clean(value).replace(/\s+/g, '').toLowerCase();
}

function sameCustomer(request, filters = {}) {
  const entryCode = clean(filters.entryCode).toUpperCase();
  const customerId = clean(filters.customerId);
  if (customerId && request.customerId !== customerId) return false;
  if (entryCode && clean(request.entryCode).toUpperCase() !== entryCode) return false;
  return true;
}

function isSampleMemoryRequest(request = {}, identity = {}) {
  return request.productMode === 'sample_only'
    && request.tenantId === identity.tenantId
    && request.accountId === identity.accountId
    && SAMPLE_MEMORY_STATUSES.has(request.status);
}

function historyKey(request, item) {
  const raw = [
    request.tenantId,
    request.accountId,
    request.customerId || '',
    clean(request.entryCode).toUpperCase(),
    request.buyer?.taxNumber || request.buyer?.companyName || '',
    normalizeBusinessScenario(request.businessScenario),
    searchText(item.name),
    item.taxRate || ''
  ].join('|');
  return createHash('sha256').update(raw).digest('hex');
}

function historyItem(request, item) {
  const businessScenario = normalizeBusinessScenario(request.businessScenario);
  const key = historyKey(request, item);
  return {
    id: `sample-history-${key.slice(0, 12)}`,
    key,
    title: clean(item.sourceMenu?.menuTitle) || clean(item.name).replace(/^\*[^*]+\*/, '') || clean(item.name),
    itemName: item.name,
    specification: item.specification || '',
    unit: item.unit || '项',
    defaultQuantity: item.quantity || '1',
    defaultUnitPrice: item.enteredUnitPrice || item.unitPrice || '',
    defaultTaxRate: item.taxRate || '',
    taxClassificationCode: item.taxClassificationCode || '',
    taxClassificationName: item.taxClassificationName || '',
    accountSubjectCode: item.accountSubjectCode || '',
    accountSubjectName: item.accountSubjectName || '',
    taxTreatmentCode: item.taxTreatmentCode || '',
    taxTreatmentLabel: item.taxTreatmentLabel || '',
    taxTreatmentReason: item.taxTreatmentReason || '',
    taxTreatmentSourceIds: Array.isArray(item.taxTreatmentSourceIds) ? item.taxTreatmentSourceIds : [],
    taxTreatmentReviewRequired: Boolean(item.taxTreatmentReviewRequired),
    mappingSource: item.mappingSource || '',
    mappingConfidence: Number(item.mappingConfidence || 0),
    invoiceType: request.invoiceType,
    invoiceMedium: request.invoiceMedium,
    invoiceKind: request.invoiceKind,
    businessScenario,
    businessScenarioLabel: getBusinessScenarioConfig(businessScenario).label,
    scenarioFields: request.scenarioFields || {},
    priceMode: request.priceMode || 'tax_included',
    remark: request.remark || '',
    source: 'history',
    historyScope: 'sample_only',
    confidence: 0.9,
    count: 0,
    lastUsedAt: ''
  };
}

function recentSampleRequests(store, identity, filters = {}) {
  return (store.invoiceRequests || [])
    .filter((request) => isSampleMemoryRequest(request, identity))
    .filter((request) => sameCustomer(request, filters))
    .sort((left, right) => String(right.updatedAt || right.createdAt)
      .localeCompare(String(left.updatedAt || left.createdAt)))
    .slice(0, 20);
}

function addBuyer(map, request) {
  const buyer = request.buyer || {};
  const key = clean(buyer.taxNumber) || clean(buyer.companyName);
  if (!key || map.has(key)) return;
  map.set(key, {
    companyName: buyer.companyName || '',
    taxNumber: buyer.taxNumber || '',
    address: buyer.address || '',
    phone: buyer.phone || '',
    bankName: buyer.bankName || '',
    bankAccount: buyer.bankAccount || '',
    lastRequestAt: request.updatedAt || request.createdAt || ''
  });
}

function addItem(map, request, item) {
  if (!clean(item.name)) return;
  const key = historyKey(request, item);
  const next = map.get(key) || historyItem(request, item);
  next.count += 1;
  next.lastUsedAt = request.updatedAt || request.createdAt || next.lastUsedAt;
  map.set(key, next);
}

function buildInvoiceMemoryFromStore(store, identity, filters = {}) {
  const requests = recentSampleRequests(store, identity, filters);
  const buyers = new Map();
  const items = new Map();
  requests.forEach((request) => {
    addBuyer(buyers, request);
    (request.items || []).forEach((item) => addItem(items, request, item));
  });
  const commonItems = Array.from(items.values())
    .sort((left, right) => right.count - left.count
      || String(right.lastUsedAt).localeCompare(String(left.lastUsedAt)))
    .slice(0, 8);
  return {
    entryCode: clean(filters.entryCode).toUpperCase(),
    customerId: clean(filters.customerId),
    requestCount: requests.length,
    // Full-mode approved issuance templates are never consumed in sample-only.
    templateCount: 0,
    lastRequest: requests[0]
      ? {
          id: requests[0].id,
          requestNo: requests[0].requestNo,
          status: requests[0].status,
          statusLabel: STATUS_LABELS[requests[0].status] || '',
          buyerName: requests[0].buyer?.companyName || '',
          invoiceType: requests[0].invoiceType,
          totalAmount: requests[0].totalAmount,
          updatedAt: requests[0].updatedAt || requests[0].createdAt || ''
        }
      : null,
    commonBuyers: Array.from(buyers.values()).slice(0, 5),
    commonItems,
    lastScenarioFields: (requests[0] && requests[0].scenarioFields) || {},
    lastRemark: (requests[0] && requests[0].remark) || ''
  };
}

function searchHistoryItems(store, identity, options = {}) {
  const memory = buildInvoiceMemoryFromStore(store, identity, options);
  const queryText = searchText(options.q || options.query);
  const requestedScenario = clean(options.businessScenario)
    ? normalizeBusinessScenario(options.businessScenario)
    : '';
  const mappings = getTaxMappingsFromStore(store);
  const policyRules = getTaxPolicyRulesFromStore(store);
  const sellerProfile = (store.sellerProfiles || {})[identity.tenantId] || {};
  return memory.commonItems
    .map((item) => {
      const haystack = searchText([item.title, item.itemName].join(' '));
      const score = queryText ? (haystack.includes(queryText) ? 120 : 0) : 70;
      return { ...item, score };
    })
    .filter((item) => item.score > 0
      && (!requestedScenario || normalizeBusinessScenario(item.businessScenario) === requestedScenario))
    .map((item) => {
      const businessScenario = normalizeBusinessScenario(item.businessScenario);
      const mapped = applyTaxMappingToItem(item, item.invoiceType, mappings);
      const policy = resolveTaxPolicy({
        sellerTaxpayerType: sellerProfile.taxpayerType,
        taxMethod: sellerProfile.taxMethod,
        businessScenario,
        itemName: item.itemName,
        sellerIndustry: sellerProfile.industry,
        taxRegion: sellerProfile.taxRegion || sellerProfile.address,
        policyRules
      });
      return {
        ...item,
        businessScenario,
        defaultTaxRate: policy.defaultTaxRate || item.defaultTaxRate,
        taxPolicy: policy,
        taxPolicySource: policy.source,
        mappingSource: mapped.mappingSource,
        mappingConfidence: mapped.mappingConfidence,
        taxClassificationCode: mapped.taxClassificationCode || '',
        taxClassificationName: mapped.taxClassificationName || '',
        accountSubjectCode: mapped.accountSubjectCode || '',
        accountSubjectName: mapped.accountSubjectName || '',
        taxTreatmentCode: mapped.taxTreatmentCode || item.taxTreatmentCode || '',
        taxTreatmentLabel: mapped.taxTreatmentLabel || item.taxTreatmentLabel || '',
        taxTreatmentReason: mapped.taxTreatmentReason || item.taxTreatmentReason || '',
        taxTreatmentSourceIds: mapped.taxTreatmentSourceIds || item.taxTreatmentSourceIds || [],
        taxTreatmentReviewRequired: Boolean(mapped.taxTreatmentReviewRequired || item.taxTreatmentReviewRequired),
        missingFields: missingScenarioFields(businessScenario, item.scenarioFields),
        riskNote: policy.requiresIssuerConfirmation
          ? policy.reason
          : '历史样票项目，税率和税码仍按当前政策重新校验',
        source: 'history',
        historyScope: 'sample_only',
        confidence: item.confidence
      };
    });
}

async function getInvoiceMemory(identity, filters = {}) {
  const store = await readBusinessState();
  return buildInvoiceMemoryFromStore(store, identity, filters);
}

module.exports = {
  SAMPLE_MEMORY_STATUSES,
  buildInvoiceMemoryFromStore,
  getInvoiceMemory,
  isSampleMemoryRequest,
  searchHistoryItems
};
