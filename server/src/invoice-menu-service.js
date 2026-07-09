const {
  buildClientMenu,
  findMenuItem,
  flattenMenuItems,
  mergeWithDefaultInvoiceMenu,
  normalizeItemNameToCurrentTaxCategory,
  normalizeMenuItem,
  normalizeInvoiceMenu
} = require('../../utils/invoice-menu-config');
const XLSX = require('xlsx');
const { applyTaxMappingToItem, MAPPING_FIELDS } = require('../../utils/tax-mapping-config');
const {
  getBusinessScenarioConfig,
  missingScenarioFields,
  normalizeBusinessScenario
} = require('../../utils/business-scenario-config');
const { resolveTaxPolicy } = require('../../utils/tax-policy');
const { readStore, updateStore } = require('./store');
const { getTaxMappingsFromStore, getTaxPolicyRulesFromStore } = require('./tax-mapping-service');
const { searchHistoryItems } = require('./invoice-memory-runtime');
const {
  searchTaxClassificationCatalog,
  searchTaxClassificationCatalogPage
} = require('./tax-classification-catalog');

const DEFAULT_MENU_KEY = 'default';
const CUSTOM_CATEGORY_ID = 'custom';

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxLength = 200) {
  return String(value || '').trim().slice(0, maxLength);
}

function ensureClientInvoiceMenuItems(store) {
  store.clientInvoiceMenuItems = Array.isArray(store.clientInvoiceMenuItems)
    ? store.clientInvoiceMenuItems
    : [];
  return store.clientInvoiceMenuItems;
}

function isClientItemOwner(item = {}, identity = {}) {
  return item.tenantId === identity.tenantId && item.accountId === identity.accountId;
}

function publicClientItem(item = {}) {
  return {
    ...item,
    itemName: normalizeItemNameToCurrentTaxCategory(item.itemName),
    source: 'custom',
    editable: true,
    categoryName: item.categoryName || (item.categoryId === CUSTOM_CATEGORY_ID ? '自定义' : '')
  };
}

function clientItemsForIdentity(store, identity = {}) {
  if (!identity.accountId || !identity.tenantId) return [];
  return ensureClientInvoiceMenuItems(store)
    .filter((item) => isClientItemOwner(item, identity))
    .map(publicClientItem);
}

function createClientItemId(identity = {}) {
  return `client-menu-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${cleanText(identity.accountId, 20)}`;
}

function normalizeClientMenuItem(input = {}, identity = {}, current = {}) {
  const categoryId = cleanText(input.categoryId || current.categoryId || CUSTOM_CATEGORY_ID, 80) || CUSTOM_CATEGORY_ID;
  const normalized = normalizeMenuItem({
    ...current,
    ...input,
    id: current.id || input.id || createClientItemId(identity),
    categoryId,
    title: input.title || input.itemName || current.title || current.itemName || '自定义项目'
  }, 0, categoryId);
  return {
    ...normalized,
    tenantId: identity.tenantId,
    accountId: identity.accountId,
    source: 'custom',
    categoryName: cleanText(input.categoryName || current.categoryName || (categoryId === CUSTOM_CATEGORY_ID ? '自定义' : ''), 80),
    createdAt: current.createdAt || nowIso(),
    updatedAt: nowIso(),
    updatedBy: identity.accountId || 'client'
  };
}

function buildClientMenuWithCustom(menu, customItems = [], options = {}) {
  const categories = buildClientMenu(menu, options).map((category) => ({
    ...category,
    items: (category.items || []).map((item) => ({ ...item, source: 'menu', editable: false }))
  }));
  const categoryById = new Map(categories.map((category) => [category.id || category.key, category]));
  customItems
    .filter((item) => options.includeDisabled || item.enabled !== false)
    .sort((left, right) => Number(left.sortOrder || 0) - Number(right.sortOrder || 0))
    .forEach((item) => {
      const categoryId = item.categoryId || CUSTOM_CATEGORY_ID;
      if (!categoryById.has(categoryId)) {
        const category = {
          id: categoryId,
          key: categoryId,
          name: item.categoryName || (categoryId === CUSTOM_CATEGORY_ID ? '自定义' : categoryId),
          sortOrder: 999,
          items: []
        };
        categories.push(category);
        categoryById.set(categoryId, category);
      }
      categoryById.get(categoryId).items.push(publicClientItem(item));
    });
  return categories.filter((category) => options.includeDisabled || (category.items || []).length);
}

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

async function getClientInvoiceMenu(identity = {}) {
  const store = await readStore();
  const menu = ensureInvoiceMenus(store);
  const customItems = clientItemsForIdentity(store, identity);
  return {
    categories: buildClientMenuWithCustom(menu, customItems),
    updatedAt: menu.updatedAt || '',
    updatedBy: menu.updatedBy || '',
    customItemCount: customItems.length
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

async function listClientInvoiceMenuItems(identity = {}) {
  const store = await readStore();
  return { items: clientItemsForIdentity(store, identity) };
}

async function saveClientInvoiceMenuItem(identity = {}, input = {}) {
  if (!identity.accountId || !identity.tenantId) {
    throw Object.assign(new Error('请先登录后维护项目库'), { statusCode: 401 });
  }
  return updateStore((store) => {
    const items = ensureClientInvoiceMenuItems(store);
    const id = cleanText(input.id, 120);
    const index = id
      ? items.findIndex((item) => item.id === id && isClientItemOwner(item, identity))
      : -1;
    const current = index >= 0 ? items[index] : {};
    const item = normalizeClientMenuItem(input, identity, current);
    if (index >= 0) items[index] = item;
    else items.push(item);
    return { item: publicClientItem(item) };
  });
}

async function deleteClientInvoiceMenuItem(identity = {}, itemId) {
  const id = cleanText(itemId, 120);
  return updateStore((store) => {
    const items = ensureClientInvoiceMenuItems(store);
    const index = items.findIndex((item) => item.id === id && isClientItemOwner(item, identity));
    if (index < 0) throw Object.assign(new Error('客户项目不存在'), { statusCode: 404 });
    const [item] = items.splice(index, 1);
    return { deleted: true, item: publicClientItem(item) };
  });
}

const IMPORT_ALIASES = {
  categoryId: ['分类ID', '分类编码', 'categoryId'],
  categoryName: ['分类', '分类名称', 'categoryName'],
  title: ['项目', '项目名称', '名称', 'title'],
  subtitle: ['副标题', '说明短语', 'subtitle'],
  invoiceType: ['发票类型', '票种', 'invoiceType'],
  itemName: ['票面商品服务名', '商品服务名称', '商品名称', '服务名称', 'itemName'],
  specification: ['规格型号', '规格', 'specification'],
  unit: ['单位', 'unit'],
  defaultQuantity: ['数量', '默认数量', 'defaultQuantity', 'quantity'],
  amountMode: ['金额模式', '单价模式', 'amountMode'],
  defaultUnitPrice: ['单价', '默认单价', 'defaultUnitPrice', 'unitPrice'],
  defaultTaxRate: ['税率', '默认税率', 'defaultTaxRate', 'taxRate'],
  businessScenario: ['业务场景', '业务类型', 'businessScenario'],
  taxClassificationCode: ['税收分类编码', '商品税收编码', 'taxClassificationCode'],
  taxClassificationName: ['税收分类名称', 'taxClassificationName'],
  accountSubjectCode: ['会计科目编码', 'accountSubjectCode'],
  accountSubjectName: ['会计科目名称', 'accountSubjectName'],
  taxTreatmentCode: ['税务状态编码', 'taxTreatmentCode'],
  taxTreatmentLabel: ['税务状态', 'taxTreatmentLabel'],
  taxTreatmentReason: ['税务状态说明', 'taxTreatmentReason'],
  tags: ['标签', 'tags'],
  aliases: ['别名', 'aliases'],
  examples: ['示例', 'examples'],
  description: ['说明', '描述', 'description'],
  enabled: ['启用', '状态', 'enabled'],
  sortOrder: ['排序', 'sortOrder'],
  'requires.attachment': ['需要附件', '附件要求'],
  'requires.buyerBank': ['需要购方开户行', '购方开户行要求'],
  'requires.transport': ['需要运输信息', '运输信息要求']
};

function yes(value) {
  return ['true', '1', 'yes', 'y', '启用', '是', '需要'].includes(String(value || '').trim().toLowerCase());
}

function splitList(value) {
  return String(value || '').split(/[,，、\s]+/).map((item) => item.trim()).filter(Boolean);
}

function valueFor(row, field) {
  const aliases = IMPORT_ALIASES[field] || [field];
  const key = aliases.find((name) => row[name] !== undefined && row[name] !== '');
  return key ? row[key] : '';
}

function rowToInput(row = {}) {
  const input = {};
  Object.keys(IMPORT_ALIASES).forEach((field) => {
    const value = valueFor(row, field);
    if (value === '') return;
    if (field.startsWith('requires.')) {
      input.requires = input.requires || {};
      input.requires[field.split('.')[1]] = yes(value);
    } else if (field === 'tags' || field === 'aliases' || field === 'examples') {
      input[field] = splitList(value);
    } else if (field === 'enabled') {
      input.enabled = !['false', '0', '否', '停用', '禁用'].includes(String(value).trim().toLowerCase());
    } else {
      input[field] = String(value).trim();
    }
  });
  return input;
}

function parseClientMenuImport(uploadInput = {}) {
  const workbook = XLSX.read(uploadInput.buffer, { type: 'buffer', raw: false });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = sheet ? XLSX.utils.sheet_to_json(sheet, { defval: '' }) : [];
  const imported = [];
  const errorRows = [];
  rows.forEach((row, index) => {
    const rowNumber = index + 2;
    const input = rowToInput(row);
    if (!input.title && !input.itemName) {
      errorRows.push({ rowNumber, message: '缺少项目名称或票面商品服务名' });
      return;
    }
    imported.push(input);
  });
  return {
    imported,
    report: {
      totalRows: rows.length,
      importedCount: imported.length,
      errorRows,
      unknownColumns: rows[0]
        ? Object.keys(rows[0]).filter((key) => !Object.values(IMPORT_ALIASES).some((aliases) => aliases.includes(key)))
        : []
    }
  };
}

async function importClientInvoiceMenuItems(identity = {}, uploadInput = {}) {
  if (!uploadInput.buffer) throw Object.assign(new Error('请上传商品管理项目文件'), { statusCode: 400 });
  const parsed = parseClientMenuImport(uploadInput);
  const saved = await updateStore((store) => {
    const items = ensureClientInvoiceMenuItems(store);
    const nextItems = parsed.imported.map((input) => normalizeClientMenuItem(input, identity));
    items.push(...nextItems);
    return nextItems.map(publicClientItem);
  });
  return {
    items: saved,
    importReport: {
      ...parsed.report,
      savedCount: saved.length
    }
  };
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
  const aliases = (mapping.aliases || []).map(searchText).filter(Boolean);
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
    || aliases.some((alias) => queryText.includes(alias))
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
  if (source === 'tax_catalog') return 4;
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
  if (options.source === 'tax_catalog') {
    return searchTaxClassificationCatalogPage(query, {
      offset: options.offset,
      limit: options.limit
    });
  }
  const queryText = searchText(query);
  const requestedScenario = options.businessScenario
    ? normalizeBusinessScenario(options.businessScenario)
    : '';
  const store = await readStore();
  const menu = getInvoiceMenuFromStore(store);
  const sellerProfile = (store.sellerProfiles || {})[identity.tenantId] || {};
  const mappings = getTaxMappingsFromStore(store);
  const policyRules = getTaxPolicyRulesFromStore(store);
  const clientCategories = buildClientMenuWithCustom(menu, clientItemsForIdentity(store, identity), { includeDisabled: false });
  const categories = new Map(clientCategories.map((category) => [category.id, category]));
  const historyResults = searchHistoryItems(store, identity, {
    q: query,
    businessScenario: requestedScenario,
    entryCode: options.entryCode,
    customerId: options.customerId
  });
  const items = flattenMenuItems(clientCategories);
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
      const mappingInput = {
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
        },
      };
      MAPPING_FIELDS.forEach((field) => {
        if (item[field]) mappingInput[field] = item[field];
      });
      const mapped = applyTaxMappingToItem(mappingInput, item.invoiceType, mappings);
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
        source: item.source === 'custom' ? 'custom' : 'menu',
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
  const catalogResults = searchTaxClassificationCatalog(query);
  const results = dedupeSearchResults([
    ...historyResults,
    ...menuResults,
    ...mappingResults,
    ...catalogResults
  ].sort((left, right) => (
    Number(right.score || 0) - Number(left.score || 0)
    || resultSourcePriority(right.source) - resultSourcePriority(left.source)
  ))).slice(0, 12);
  return { query, results };
}

module.exports = {
  DEFAULT_MENU_KEY,
  deleteClientInvoiceMenuItem,
  findInvoiceMenuItemInStore,
  getClientInvoiceMenu,
  getInvoiceMenuFromStore,
  getIssuerInvoiceMenu,
  importClientInvoiceMenuItems,
  listClientInvoiceMenuItems,
  saveClientInvoiceMenuItem,
  searchInvoiceItems,
  updateIssuerInvoiceMenu
};
