const {
  buildClientMenu,
  findMenuItem,
  flattenMenuItems,
  mergeWithDefaultInvoiceMenu,
  normalizeInvoiceMenu
} = require('../../utils/invoice-menu-config');
const { applyTaxMappingToItem } = require('../../utils/tax-mapping-config');
const {
  getBusinessScenarioConfig,
  missingScenarioFields,
  normalizeBusinessScenario
} = require('../../utils/business-scenario-config');
const { resolveTaxPolicy } = require('../../utils/tax-policy');
const { readStore, updateStore } = require('./store');
const { getTaxMappingsFromStore, getTaxPolicyRulesFromStore } = require('./tax-mapping-service');
const { searchHistoryItems } = require('./invoice-memory-service');

const DEFAULT_MENU_KEY = 'default';

function ensureInvoiceMenus(store) {
  store.invoiceMenus = store.invoiceMenus && typeof store.invoiceMenus === 'object'
    ? { ...store.invoiceMenus }
    : {};
  if (!store.invoiceMenus[DEFAULT_MENU_KEY]) {
    store.invoiceMenus[DEFAULT_MENU_KEY] = mergeWithDefaultInvoiceMenu({});
  } else {
    store.invoiceMenus[DEFAULT_MENU_KEY] = mergeWithDefaultInvoiceMenu(store.invoiceMenus[DEFAULT_MENU_KEY]);
  }
  return store.invoiceMenus[DEFAULT_MENU_KEY];
}

async function getClientInvoiceMenu() {
  const store = await readStore();
  const menu = ensureInvoiceMenus(store);
  return {
    categories: buildClientMenu(menu),
    updatedAt: menu.updatedAt || '',
    updatedBy: menu.updatedBy || ''
  };
}

async function getIssuerInvoiceMenu() {
  const store = await readStore();
  const menu = ensureInvoiceMenus(store);
  return {
    menu,
    categories: buildClientMenu(menu, { includeDisabled: true })
  };
}

async function updateIssuerInvoiceMenu(input = {}) {
  return updateStore((store) => {
    const normalized = normalizeInvoiceMenu({
      categories: input.categories,
      items: input.items,
      updatedAt: new Date().toISOString(),
      updatedBy: input.operator || 'issuer'
    });
    if (!store.invoiceMenus || typeof store.invoiceMenus !== 'object') {
      store.invoiceMenus = {};
    }
    store.invoiceMenus[DEFAULT_MENU_KEY] = normalized;
    return {
      menu: normalized,
      categories: buildClientMenu(normalized, { includeDisabled: true })
    };
  });
}

function getInvoiceMenuFromStore(store) {
  return ensureInvoiceMenus(store);
}

function findInvoiceMenuItemInStore(store, menuItemId) {
  return findMenuItem(getInvoiceMenuFromStore(store), menuItemId);
}

function searchText(value) {
  return String(value || '').replace(/\s+/g, '').toLowerCase();
}

function fuzzyIncludes(field, queryText) {
  if (!field || !queryText) return false;
  let index = 0;
  for (const char of queryText) {
    index = field.indexOf(char, index);
    if (index === -1) return false;
    index += char.length;
  }
  return true;
}

function inferScenarioFromItem(item, query) {
  if (item.businessScenario) return normalizeBusinessScenario(item.businessScenario);
  const text = searchText([query, item.title, item.itemName, ...(item.tags || [])].join(' '));
  if (/施工|建筑|工程|安装/.test(text)) return 'construction';
  if (/运输|货运|物流|配送/.test(text)) return 'cargo_transport';
  if (/租赁|房租|不动产|房屋/.test(text)) return 'real_estate_lease';
  if (/涉税|财税|申报|记账|税务/.test(text)) return 'tax_service';
  return 'normal';
}

function scoreItem(item, queryText) {
  if (!queryText) return 1;
  const fields = [
    item.title,
    item.subtitle,
    item.itemName,
    item.description,
    ...(item.aliases || []),
    ...(item.examples || []),
    ...(item.tags || [])
  ].map(searchText);
  if (fields.some((field) => field === queryText)) return 100;
  if (fields.some((field) => field.startsWith(queryText))) return 80;
  if (fields.some((field) => field.includes(queryText))) return 60;
  if (fuzzyIncludes(fields.join(''), queryText)) return 40;
  return 0;
}

function buildTaxContext({
  sellerProfile,
  policyRules,
  businessScenario,
  itemName,
  scenarioFields = {}
}) {
  const policy = resolveTaxPolicy({
    sellerTaxpayerType: sellerProfile.taxpayerType,
    taxMethod: sellerProfile.taxMethod,
    businessScenario,
    itemName,
    scenarioFields,
    date: new Date(),
    sellerIndustry: sellerProfile.industry,
    taxRegion: sellerProfile.taxRegion || sellerProfile.address,
    policyRules
  });
  const missingFields = missingScenarioFields(businessScenario, scenarioFields);
  return {
    policy,
    taxPolicySource: policy.source,
    missingFields,
    riskNote: policy.requiresIssuerConfirmation
      ? policy.reason
      : (missingFields.length ? `还缺 ${missingFields.map((field) => field.label).join('、')}` : '系统按当前政策锁定税率')
  };
}

function mappingQueryMatches(mapping, queryText) {
  if (!queryText) return false;
  const keyword = searchText(mapping.keyword);
  const prefix = searchText(mapping.itemPrefix);
  const haystack = searchText([
    mapping.keyword,
    mapping.itemPrefix,
    mapping.taxClassificationCode,
    mapping.taxClassificationName,
    mapping.accountSubjectCode,
    mapping.accountSubjectName
  ].join(' '));
  return haystack.includes(queryText)
    || (queryText.length >= 3 && fuzzyIncludes(haystack, queryText))
    || Boolean(keyword && (queryText.includes(keyword) || keyword.includes(queryText)))
    || Boolean(prefix && (queryText.includes(prefix) || prefix.includes(queryText)));
}

function mappingMatches(mapping, queryText, requestedScenario) {
  if (!mapping.enabled) return false;
  const scenario = inferScenarioFromItem({
    title: mapping.keyword,
    itemName: mapping.itemPrefix,
    tags: [mapping.taxClassificationName, mapping.accountSubjectName]
  }, mapping.keyword);
  if (queryText) return mappingQueryMatches(mapping, queryText);
  return Boolean(requestedScenario && scenario === requestedScenario);
}

function buildMappingResults(mappings, options) {
  const {
    query,
    queryText,
    requestedScenario,
    sellerProfile,
    policyRules
  } = options;
  return mappings
    .filter((mapping) => mappingMatches(mapping, queryText, requestedScenario))
    .slice(0, 8)
    .map((mapping) => {
      const queryMatchesMapping = mappingQueryMatches(mapping, queryText);
      const businessScenario = inferScenarioFromItem({
        title: mapping.keyword,
        itemName: mapping.itemPrefix,
        tags: [mapping.taxClassificationName, mapping.accountSubjectName]
      }, query);
      const itemName = mapping.itemPrefix
        ? `${mapping.itemPrefix}${query && !searchText(mapping.itemPrefix).includes(queryText) ? query : ''}`
        : query || mapping.keyword;
      const taxContext = buildTaxContext({
        sellerProfile,
        policyRules,
        businessScenario,
        itemName
      });
      return {
        id: mapping.id,
        title: mapping.keyword || mapping.taxClassificationName || itemName,
        subtitle: mapping.taxClassificationName || '',
        itemName,
        specification: '',
        unit: '项',
        defaultQuantity: '1',
        defaultUnitPrice: '',
        invoiceType: '数电票（普通）',
        businessScenario,
        businessScenarioLabel: getBusinessScenarioConfig(businessScenario).label,
        defaultTaxRate: taxContext.policy.defaultTaxRate || mapping.defaultTaxRate,
        taxPolicy: taxContext.policy,
        taxPolicySource: taxContext.taxPolicySource,
        missingFields: taxContext.missingFields,
        riskNote: taxContext.riskNote,
        confidence: 0.72,
        source: 'mapping',
        score: queryMatchesMapping ? 85 : 10,
        mappingSource: 'mapping',
        mappingConfidence: 0.8,
        taxClassificationCode: mapping.taxClassificationCode || '',
        taxClassificationName: mapping.taxClassificationName || '',
        accountSubjectCode: mapping.accountSubjectCode || '',
        accountSubjectName: mapping.accountSubjectName || '',
        sourceMenu: {}
      };
    });
}

function resultSourcePriority(source) {
  if (source === 'template') return 3;
  if (source === 'history') return 2;
  if (source === 'menu') return 1;
  return 0;
}

function dedupeSearchResults(results) {
  const seen = new Set();
  return results.filter((item) => {
    const key = [
      searchText(item.itemName || item.title),
      item.businessScenario,
      item.taxClassificationCode,
      item.accountSubjectCode
    ].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function searchInvoiceItems(identity = {}, options = {}) {
  const query = String(options.q || options.query || '').trim();
  const queryText = searchText(query);
  const requestedScenario = options.businessScenario
    ? normalizeBusinessScenario(options.businessScenario)
    : '';
  const store = await readStore();
  const menu = getInvoiceMenuFromStore(store);
  const sellerProfile = (store.sellerProfiles || {})[identity.tenantId] || {};
  const mappings = getTaxMappingsFromStore(store);
  const policyRules = getTaxPolicyRulesFromStore(store);
  const categories = new Map((menu.categories || []).map((category) => [category.id, category]));
  const historyResults = searchHistoryItems(store, identity, {
    q: query,
    businessScenario: requestedScenario,
    entryCode: options.entryCode,
    customerId: options.customerId
  });
  const items = flattenMenuItems(buildClientMenu(menu, { includeDisabled: false }));
  const menuResults = items
    .map((item) => {
      const businessScenario = inferScenarioFromItem(item, query);
      const score = scoreItem(item, queryText) + (requestedScenario && requestedScenario === businessScenario ? 15 : 0);
      return { item, businessScenario, score };
    })
    .filter((entry) => entry.score > 0 || requestedScenario === entry.businessScenario)
    .sort((left, right) => right.score - left.score
      || Number(left.item.sortOrder || 0) - Number(right.item.sortOrder || 0))
    .slice(0, 12)
    .map(({ item, businessScenario, score }) => {
      const category = categories.get(item.categoryId) || {};
      const mapped = applyTaxMappingToItem(
        {
          name: item.itemName,
          specification: item.specification,
          unit: item.unit,
          quantity: item.defaultQuantity || item.quantity || '1',
          unitPrice: item.defaultUnitPrice || item.unitPrice || '',
          taxRate: item.defaultTaxRate || item.taxRate,
          sourceMenu: {
            menuItemId: item.id,
            menuTitle: item.title,
            categoryId: item.categoryId,
            categoryName: category.name || ''
          }
        },
        item.invoiceType,
        mappings
      );
      const taxContext = buildTaxContext({
        sellerProfile,
        policyRules,
        businessScenario,
        itemName: mapped.name
      });
      return {
        id: item.id,
        title: item.title,
        subtitle: item.subtitle,
        itemName: item.itemName,
        specification: item.specification,
        unit: item.unit,
        defaultQuantity: item.defaultQuantity || item.quantity || '1',
        defaultUnitPrice: item.defaultUnitPrice || item.unitPrice || '',
        invoiceType: item.invoiceType,
        businessScenario,
        businessScenarioLabel: getBusinessScenarioConfig(businessScenario).label,
        defaultTaxRate: taxContext.policy.defaultTaxRate || item.defaultTaxRate || item.taxRate,
        taxPolicy: taxContext.policy,
        taxPolicySource: taxContext.taxPolicySource,
        missingFields: taxContext.missingFields,
        riskNote: taxContext.riskNote,
        confidence: score >= 100 ? 0.92 : (score >= 80 ? 0.84 : 0.72),
        source: 'menu',
        score,
        mappingSource: mapped.mappingSource,
        mappingConfidence: mapped.mappingConfidence,
        taxClassificationCode: mapped.taxClassificationCode || '',
        taxClassificationName: mapped.taxClassificationName || '',
        accountSubjectCode: mapped.accountSubjectCode || '',
        accountSubjectName: mapped.accountSubjectName || '',
        sourceMenu: {
          menuItemId: item.id,
          menuTitle: item.title,
          categoryId: item.categoryId,
          categoryName: category.name || '',
          invoiceType: item.invoiceType,
          defaultTaxRate: item.defaultTaxRate || item.taxRate,
          requires: item.requires || {}
        }
      };
    });
  const mappingResults = buildMappingResults(mappings, {
    query,
    queryText,
    requestedScenario,
    sellerProfile,
    policyRules
  });
  const results = dedupeSearchResults([
    ...historyResults,
    ...menuResults,
    ...mappingResults
  ].sort((left, right) => (
    Number(right.score || 0) - Number(left.score || 0)
    || resultSourcePriority(right.source) - resultSourcePriority(left.source)
  ))).slice(0, 12);
  return { query, results };
}

module.exports = {
  DEFAULT_MENU_KEY,
  findInvoiceMenuItemInStore,
  getClientInvoiceMenu,
  getInvoiceMenuFromStore,
  getIssuerInvoiceMenu,
  searchInvoiceItems,
  updateIssuerInvoiceMenu
};
