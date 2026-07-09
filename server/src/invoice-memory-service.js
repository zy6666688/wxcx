const { readBusinessState } = require('./repositories/business-repository');
const { applyTaxMappingToItem } = require('../../utils/tax-mapping-config');
const {
  getBusinessScenarioConfig,
  missingScenarioFields,
  normalizeBusinessScenario
} = require('../../utils/business-scenario-config');
const { resolveTaxPolicy } = require('../../utils/tax-policy');
const { getTaxMappingsFromStore, getTaxPolicyRulesFromStore } = require('./tax-mapping-service');
const { createHash } = require('crypto');

const USABLE_STATUSES = new Set(['pending', 'claimed', 'reviewing', 'ready_to_issue', 'issuing', 'issued']);
const TEMPLATE_STATUSES = new Set(['ready_to_issue', 'issuing', 'issued']);
const STATUS_LABELS = {
  pending: '待接收',
  claimed: '已接收',
  reviewing: '审核中',
  ready_to_issue: '待开票',
  issuing: '开票中',
  issued: '已开票'
};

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

function templateKey(request, item) {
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
  return createHash('sha1').update(raw).digest('hex');
}

function commonItemFromRequest(request, item, source = 'history') {
  const businessScenario = normalizeBusinessScenario(request.businessScenario);
  return {
    id: `${source}-${templateKey(request, item).slice(0, 12)}`,
    key: templateKey(request, item),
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
    source,
    confidence: source === 'template' ? 0.98 : 0.95,
    count: 0,
    lastUsedAt: ''
  };
}

function requestTemplateScopeMatches(template, identity, filters = {}) {
  if (template.tenantId !== identity.tenantId || template.accountId !== identity.accountId) return false;
  const entryCode = clean(filters.entryCode).toUpperCase();
  const customerId = clean(filters.customerId);
  if (customerId && template.customerId !== customerId) return false;
  if (entryCode && clean(template.entryCode).toUpperCase() !== entryCode) return false;
  return true;
}

function storedTemplates(store, identity, filters = {}) {
  return (store.customerInvoiceTemplates || [])
    .filter((template) => requestTemplateScopeMatches(template, identity, filters))
    .sort((left, right) => String(right.lastApprovedAt || right.updatedAt).localeCompare(String(left.lastApprovedAt || left.updatedAt)))
    .slice(0, 20);
}

function addTemplateItem(map, template) {
  const key = clean(template.key) || clean(template.id);
  if (!key || map.has(key)) return;
  map.set(key, {
    id: template.id,
    key,
    title: template.title || template.itemName,
    itemName: template.itemName,
    specification: template.specification || '',
    unit: template.unit || '项',
    defaultQuantity: template.defaultQuantity || '1',
    defaultUnitPrice: template.defaultUnitPrice || '',
    defaultTaxRate: template.defaultTaxRate || '',
    taxClassificationCode: template.taxClassificationCode || '',
    taxClassificationName: template.taxClassificationName || '',
    accountSubjectCode: template.accountSubjectCode || '',
    accountSubjectName: template.accountSubjectName || '',
    taxTreatmentCode: template.taxTreatmentCode || '',
    taxTreatmentLabel: template.taxTreatmentLabel || '',
    taxTreatmentReason: template.taxTreatmentReason || '',
    taxTreatmentSourceIds: Array.isArray(template.taxTreatmentSourceIds) ? template.taxTreatmentSourceIds : [],
    taxTreatmentReviewRequired: Boolean(template.taxTreatmentReviewRequired),
    mappingSource: template.mappingSource || '',
    mappingConfidence: Number(template.mappingConfidence || 0),
    invoiceType: template.invoiceType,
    invoiceMedium: template.invoiceMedium,
    invoiceKind: template.invoiceKind,
    businessScenario: normalizeBusinessScenario(template.businessScenario),
    businessScenarioLabel: getBusinessScenarioConfig(template.businessScenario).label,
    scenarioFields: template.scenarioFields || {},
    priceMode: template.priceMode || 'tax_included',
    remark: template.remark || '',
    source: 'template',
    confidence: 0.98,
    count: Number(template.useCount || 1),
    lastUsedAt: template.lastApprovedAt || template.updatedAt || ''
  });
}

function recentRequests(store, identity, filters = {}) {
  return (store.invoiceRequests || [])
    .filter((request) => request.tenantId === identity.tenantId && request.accountId === identity.accountId)
    .filter((request) => USABLE_STATUSES.has(request.status))
    .filter((request) => sameCustomer(request, filters))
    .sort((left, right) => String(right.updatedAt || right.createdAt).localeCompare(String(left.updatedAt || left.createdAt)))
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

function itemKey(request, item) {
  return templateKey(request, item);
}

function addItem(map, request, item) {
  if (!clean(item.name)) return;
  const key = itemKey(request, item);
  const existing = map.get(key);
  const next = existing || commonItemFromRequest(request, item, 'history');
  next.count += 1;
  next.lastUsedAt = request.updatedAt || request.createdAt || next.lastUsedAt;
  map.set(key, next);
}

function buildInvoiceMemoryFromStore(store, identity, filters = {}) {
  const requests = recentRequests(store, identity, filters);
  const templates = storedTemplates(store, identity, filters);
  const buyers = new Map();
  const items = new Map();
  templates.forEach((template) => addTemplateItem(items, template));
  requests.forEach((request) => {
    addBuyer(buyers, request);
    (request.items || []).forEach((item) => addItem(items, request, item));
  });
  const commonItems = Array.from(items.values())
    .sort((left, right) => right.count - left.count || String(right.lastUsedAt).localeCompare(String(left.lastUsedAt)))
    .slice(0, 8);
  return {
    entryCode: clean(filters.entryCode).toUpperCase(),
    customerId: clean(filters.customerId),
    requestCount: requests.length,
    templateCount: templates.length,
    lastRequest: requests[0]
      ? {
        id: requests[0].id,
        requestNo: requests[0].requestNo,
        status: requests[0].status,
        statusLabel: STATUS_LABELS[requests[0].status] || requests[0].status,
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

function upsertCustomerTemplateInStore(store, request, operator = 'system') {
  if (!request || !TEMPLATE_STATUSES.has(request.status)) return null;
  const firstItem = (request.items || []).find((item) => clean(item.name));
  if (!firstItem) return null;
  store.customerInvoiceTemplates = Array.isArray(store.customerInvoiceTemplates)
    ? store.customerInvoiceTemplates
    : [];
  const now = new Date().toISOString();
  const base = commonItemFromRequest(request, firstItem, 'template');
  const existing = store.customerInvoiceTemplates.find((item) => item.key === base.key);
  const next = {
    id: existing?.id || base.id,
    key: base.key,
    tenantId: request.tenantId,
    accountId: request.accountId,
    customerId: request.customerId || '',
    entryCode: request.entryCode || '',
    buyerName: request.buyer?.companyName || '',
    buyerTaxNumber: request.buyer?.taxNumber || '',
    title: base.title,
    itemName: base.itemName,
    specification: base.specification,
    unit: base.unit,
    defaultQuantity: base.defaultQuantity,
    defaultUnitPrice: base.defaultUnitPrice,
    defaultTaxRate: base.defaultTaxRate,
    taxClassificationCode: base.taxClassificationCode,
    taxClassificationName: base.taxClassificationName,
    accountSubjectCode: base.accountSubjectCode,
    accountSubjectName: base.accountSubjectName,
    taxTreatmentCode: base.taxTreatmentCode,
    taxTreatmentLabel: base.taxTreatmentLabel,
    taxTreatmentReason: base.taxTreatmentReason,
    taxTreatmentSourceIds: base.taxTreatmentSourceIds,
    taxTreatmentReviewRequired: base.taxTreatmentReviewRequired,
    mappingSource: base.mappingSource,
    mappingConfidence: base.mappingConfidence,
    invoiceType: base.invoiceType,
    invoiceMedium: base.invoiceMedium,
    invoiceKind: base.invoiceKind,
    businessScenario: base.businessScenario,
    scenarioFields: base.scenarioFields,
    priceMode: base.priceMode,
    remark: base.remark,
    sourceRequestId: request.id,
    sourceRequestNo: request.requestNo,
    sourceStatus: request.status,
    approvedBy: operator,
    lastApprovedAt: now,
    updatedAt: now,
    createdAt: existing?.createdAt || now,
    useCount: Number(existing?.useCount || 0) + 1
  };
  if (existing) Object.assign(existing, next);
  else store.customerInvoiceTemplates.unshift(next);
  store.customerInvoiceTemplates = store.customerInvoiceTemplates.slice(0, 300);
  return next;
}

function searchHistoryItems(store, identity, options = {}) {
  const memory = buildInvoiceMemoryFromStore(store, identity, options);
  const queryText = searchText(options.q || options.query);
  const requestedScenario = clean(options.businessScenario) ? normalizeBusinessScenario(options.businessScenario) : '';
  const mappings = getTaxMappingsFromStore(store);
  const policyRules = getTaxPolicyRulesFromStore(store);
  const sellerProfile = (store.sellerProfiles || {})[identity.tenantId] || {};
  return memory.commonItems
    .map((item) => {
      const haystack = searchText([item.title, item.itemName].join(' '));
      const score = queryText ? (haystack.includes(queryText) ? 120 : 0) : 70;
      return { ...item, score };
    })
    .filter((item) => item.score > 0 && (!requestedScenario || normalizeBusinessScenario(item.businessScenario) === requestedScenario))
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
        riskNote: policy.requiresIssuerConfirmation ? policy.reason : '历史开票项目，税率仍按当前政策重新锁定',
        source: item.source || 'history',
        confidence: item.confidence
      };
    });
}

async function getInvoiceMemory(identity, filters = {}) {
  const store = await readBusinessState();
  return buildInvoiceMemoryFromStore(store, identity, filters);
}

module.exports = {
  buildInvoiceMemoryFromStore,
  getInvoiceMemory,
  searchHistoryItems,
  upsertCustomerTemplateInStore
};
