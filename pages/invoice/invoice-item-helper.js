const { MAPPING_FIELDS } = require('../../utils/tax-mapping-config');
const {
  calculateInvoice,
  convertItemsPriceMode,
  normalizePriceMode,
  priceModeToIncludeTax
} = require('../../utils/invoice-calculator');
const { getTypeConfig, getBusinessTags, getSpecialFieldDefinitions } = require('../../utils/invoice-types-config');
const { normalizeTaxRate } = require('../../utils/tax-rate');
const {
  getBusinessScenarioConfig,
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium
} = require('../../utils/business-scenario-config');
const {
  buildTaxStandardInfo,
  createItem,
  getAttachmentHint,
  getAvailableTaxRates,
  getInvoiceModeKey,
  getScenarioFieldsWithValues,
  mergeScenarioFieldsWithDefaults
} = require('./invoice-page-model');

function copyMappingFields(target, source = {}) {
  MAPPING_FIELDS.forEach((field) => {
    if (source[field]) target[field] = source[field];
  });
  return target;
}

function hasOnlyEmptyItem(items = []) {
  return items.length === 1 && !items[0].name && !items[0].unitPrice;
}

function buildProjectEditorOpenPatch(data = {}) {
  const form = data.form || {};
  const items = Array.isArray(data.items) && data.items.length
    ? data.items
    : [createItem(form.taxRate || '6%', data.taxRates)];
  const first = items[0] || createItem(form.taxRate || '6%', data.taxRates);
  const name = String(first.name || '').trim();
  const defaultName = getBusinessScenarioConfig(form.businessScenario).defaultItemName;
  const shouldUseDefaultName = !name || /^\d+(\.\d+)?$/.test(name);
  return {
    projectEditorVisible: true,
    items: [{
      ...first,
      name: shouldUseDefaultName ? defaultName : first.name,
      unit: first.unit || '项',
      quantity: first.quantity || '1',
      taxRate: first.taxRate || form.taxRate || '6%'
    }].concat(items.slice(1))
  };
}

function buildItemMenuSource(category = {}, menuItem = {}, fallbackInvoiceType) {
  return copyMappingFields({
    menuItemId: menuItem.id || menuItem.key,
    menuTitle: menuItem.title,
    categoryId: category.id || category.key,
    categoryName: category.name,
    invoiceType: menuItem.invoiceType || fallbackInvoiceType,
    defaultTaxRate: menuItem.defaultTaxRate || menuItem.taxRate,
    requires: menuItem.requires || {}
  }, menuItem);
}

function buildSuggestionPatch(data = {}, suggestion = {}, sourceChannel = 'item_search') {
  const form = data.form || {};
  const currentItems = data.items || [];
  const editingItem = data.projectEditorVisible ? currentItems[0] : null;
  const businessScenario = normalizeBusinessScenario(suggestion.businessScenario);
  const scenarioFields = mergeScenarioFieldsWithDefaults(
    businessScenario,
    suggestion.scenarioFields || form.scenarioFields || {}
  );
  const invoiceType = suggestion.invoiceType || form.invoiceType;
  const taxRates = getAvailableTaxRates(invoiceType);
  const taxRate = normalizeTaxRate(suggestion.defaultTaxRate || form.taxRate) || taxRates[0] || '6%';
  const invoiceMedium = normalizeInvoiceMedium('', invoiceType);
  const invoiceKind = normalizeInvoiceKind('', invoiceType);
  const priceMode = normalizePriceMode(suggestion.priceMode || form.priceMode || 'tax_included');
  const blankItem = createItem(taxRate, taxRates);
  const nextItem = copyMappingFields({
    ...blankItem,
    id: (editingItem && editingItem.id) || blankItem.id,
    name: suggestion.itemName || suggestion.title || '',
    specification: suggestion.specification || '',
    unit: suggestion.unit || '项',
    quantity: String((editingItem && editingItem.quantity) || suggestion.defaultQuantity || '1'),
    unitPrice: String((editingItem && editingItem.unitPrice) || suggestion.defaultUnitPrice || ''),
    taxRate,
    taxRateIndex: Math.max(taxRates.indexOf(taxRate), 0),
    sourceMenu: suggestion.sourceMenu || null,
    mappingSource: suggestion.mappingSource || '',
    mappingConfidence: Number(suggestion.mappingConfidence || 0),
    memoryTemplateId: suggestion.source === 'template' ? suggestion.id || '' : '',
    memoryTemplateKey: suggestion.source === 'template' ? suggestion.key || '' : ''
  }, suggestion);
  return {
    'form.invoiceType': invoiceType,
    'form.invoiceMedium': invoiceMedium,
    'form.invoiceKind': invoiceKind,
    'form.businessScenario': businessScenario,
    'form.businessTag': getBusinessScenarioConfig(businessScenario).businessTag || '',
    'form.scenarioFields': scenarioFields,
    'form.priceMode': priceMode,
    'form.includeTax': priceModeToIncludeTax(priceMode),
    'form.remark': suggestion.remark || form.remark || '',
    currentInvoiceModeKey: getInvoiceModeKey(invoiceMedium, invoiceKind),
    currentScenarioFields: getScenarioFieldsWithValues(businessScenario, scenarioFields),
    taxStandardInfo: buildTaxStandardInfo(data.taxStandards, businessScenario, scenarioFields),
    attachmentHint: getAttachmentHint(businessScenario),
    taxRates,
    currentSpecialFields: getSpecialFieldDefinitions(invoiceType),
    businessTagOptions: getBusinessTags(invoiceType),
    itemSearchQuery: suggestion.title || suggestion.itemName || data.itemSearchQuery,
    itemSearchResults: [],
    itemSearchError: '',
    taxCodePanelVisible: false,
    items: (hasOnlyEmptyItem(currentItems) || data.projectEditorVisible) ? [nextItem].concat(currentItems.slice(1)) : currentItems.concat(nextItem),
    quickMode: true,
    cartCollapsed: false,
    sourceChannel
  };
}

function buildQuickMenuItemPatch(data = {}, category = {}, menuItem = {}, itemKey = '') {
  const form = data.form || {};
  const invoiceType = menuItem.invoiceType || form.invoiceType;
  const typeConfig = getTypeConfig(invoiceType);
  const taxRates = getAvailableTaxRates(invoiceType);
  const menuTaxRate = normalizeTaxRate(menuItem.defaultTaxRate || menuItem.taxRate || form.taxRate);
  const defaultTaxRate = normalizeTaxRate(typeConfig && typeConfig.defaultTaxRate);
  const taxRate = taxRates.includes(menuTaxRate)
    ? menuTaxRate
    : (taxRates.includes(defaultTaxRate) ? defaultTaxRate : taxRates[0] || form.taxRate);
  const nextItem = copyMappingFields({
    ...createItem(taxRate, taxRates),
    name: menuItem.itemName,
    specification: menuItem.specification || '',
    unit: menuItem.unit || '项',
    quantity: String(menuItem.defaultQuantity || menuItem.quantity || '1'),
    unitPrice: menuItem.amountMode === 'fixed'
      ? String(menuItem.defaultUnitPrice ?? menuItem.unitPrice ?? '')
      : '',
    taxRate,
    taxRateIndex: Math.max(taxRates.indexOf(taxRate), 0),
    sourceMenu: itemKey === 'custom-item' ? null : buildItemMenuSource(category, menuItem, form.invoiceType)
  }, menuItem);
  const currentItems = data.items || [];
  const patch = {
    items: hasOnlyEmptyItem(currentItems) ? [nextItem] : currentItems.concat(nextItem),
    quickMode: itemKey !== 'custom-item',
    cartCollapsed: false,
    sourceChannel: itemKey === 'custom-item' ? 'manual' : 'quick_menu'
  };
  if (invoiceType !== form.invoiceType && typeConfig) {
    patch['form.invoiceType'] = invoiceType;
    patch['form.taxRate'] = taxRate;
    patch.taxRates = taxRates;
    patch.currentSpecialFields = getSpecialFieldDefinitions(invoiceType);
    patch.showTransport = Boolean(typeConfig.showTransport || (menuItem.requires && menuItem.requires.transport));
  } else if (menuItem.requires && menuItem.requires.transport) {
    patch.showTransport = true;
  }
  return patch;
}

function buildPriceModePatch(data = {}, rawMode) {
  const form = data.form || {};
  const priceMode = normalizePriceMode(rawMode);
  if (!rawMode || priceMode === form.priceMode) return null;
  return {
    'form.priceMode': priceMode,
    'form.includeTax': priceModeToIncludeTax(priceMode),
    items: convertItemsPriceMode(
      data.items || [],
      priceMode,
      form.priceMode || (form.includeTax === false ? 'tax_excluded' : 'tax_included')
    )
  };
}

function buildCalculationPatch(data = {}) {
  const form = data.form || {};
  const priceMode = form.priceMode || (form.includeTax === false ? 'tax_excluded' : 'tax_included');
  const calculation = calculateInvoice(data.items || [], priceMode);
  const resetDiscountPreview = data.discountAdjustment && data.discountAdjustment.preview
    ? {
      'discountAdjustment.preview': null,
      'discountAdjustment.error': '金额变更后请重新预览折扣。'
    }
    : {};
  return {
    items: calculation.items,
    'form.priceMode': calculation.priceMode,
    'form.includeTax': calculation.includeTax,
    totalAmount: calculation.amountWithTax,
    totalWithoutTax: calculation.amountWithoutTax,
    totalTax: calculation.taxAmount,
    ...resetDiscountPreview
  };
}

module.exports = {
  buildCalculationPatch,
  buildItemMenuSource,
  buildPriceModePatch,
  buildProjectEditorOpenPatch,
  buildQuickMenuItemPatch,
  buildSuggestionPatch
};
