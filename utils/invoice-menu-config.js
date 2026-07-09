'use strict';

const { normalizeTaxRate } = require('./tax-rate');
const { normalizeBusinessScenario } = require('./business-scenario-config');
const {
  DEFAULT_TAX_MAPPINGS,
  MAPPING_FIELDS,
  applyTaxMappingToItem
} = require('./tax-mapping-config');

const DEFAULT_INVOICE_MENU_CATEGORIES = [
  {
    id: 'common',
    key: 'common',
    name: '常用项目',
    sortOrder: 10,
    items: [
      {
        id: 'tax-consulting',
        key: 'tax-consulting',
        categoryId: 'common',
        title: '财税/咨询',
        subtitle: '咨询、顾问、财税服务',
        invoiceType: '增值税电子普通发票',
        itemName: '*生产生活服务*财税咨询服务费',
        specification: '',
        unit: '项',
        defaultQuantity: '1',
        quantity: '1',
        amountMode: 'custom',
        defaultUnitPrice: '',
        unitPrice: '',
        defaultTaxRate: '6%',
        taxRate: '6%',
        businessScenario: 'tax_service',
        enabled: true,
        sortOrder: 10,
        tags: ['财税', '咨询', '服务费'],
        requires: {
          attachment: false,
          buyerBank: false,
          transport: false
        }
      },
      {
        id: 'bookkeeping',
        key: 'bookkeeping',
        categoryId: 'common',
        title: '代理记账',
        subtitle: '代账、记账、申报服务',
        invoiceType: '增值税电子普通发票',
        itemName: '*生产生活服务*代理记账费',
        specification: '',
        unit: '项',
        defaultQuantity: '1',
        quantity: '1',
        amountMode: 'custom',
        defaultUnitPrice: '',
        unitPrice: '',
        defaultTaxRate: '6%',
        taxRate: '6%',
        businessScenario: 'tax_service',
        enabled: true,
        sortOrder: 20,
        tags: ['代账', '记账', '财税'],
        requires: {
          attachment: false,
          buyerBank: false,
          transport: false
        }
      },
      {
        id: 'tech-service',
        key: 'tech-service',
        categoryId: 'common',
        title: '技术服务',
        subtitle: '软件、系统、信息技术',
        invoiceType: '增值税电子普通发票',
        itemName: '*生产生活服务*技术服务费',
        specification: '',
        unit: '项',
        defaultQuantity: '1',
        quantity: '1',
        amountMode: 'custom',
        defaultUnitPrice: '',
        unitPrice: '',
        defaultTaxRate: '6%',
        taxRate: '6%',
        businessScenario: 'normal',
        enabled: true,
        sortOrder: 30,
        tags: ['技术', '软件', '信息技术'],
        aliases: ['软件开发'],
        requires: {
          attachment: false,
          buyerBank: false,
          transport: false
        }
      }
    ]
  },
  {
    id: 'business',
    key: 'business',
    name: '经营服务',
    sortOrder: 20,
    items: [
      {
        id: 'construction',
        key: 'construction',
        categoryId: 'business',
        title: '建筑施工',
        subtitle: '施工、安装、工程服务',
        invoiceType: '增值税电子普通发票',
        itemName: '*建筑服务*工程服务费',
        specification: '',
        unit: '项',
        defaultQuantity: '1',
        quantity: '1',
        amountMode: 'custom',
        defaultUnitPrice: '',
        unitPrice: '',
        defaultTaxRate: '9%',
        taxRate: '9%',
        businessScenario: 'construction',
        enabled: true,
        sortOrder: 5,
        tags: ['建筑', '施工', '工程', '安装'],
        requires: {
          attachment: false,
          buyerBank: false,
          transport: false
        }
      },
      {
        id: 'transport',
        key: 'transport',
        categoryId: 'business',
        title: '物流运输',
        subtitle: '运输、配送、货运',
        invoiceType: '增值税电子普通发票',
        itemName: '*交通运输服务*运输服务费',
        specification: '',
        unit: '项',
        defaultQuantity: '1',
        quantity: '1',
        amountMode: 'custom',
        defaultUnitPrice: '',
        unitPrice: '',
        defaultTaxRate: '9%',
        taxRate: '9%',
        businessScenario: 'cargo_transport',
        enabled: true,
        sortOrder: 10,
        tags: ['物流', '运输', '货运'],
        requires: {
          attachment: false,
          buyerBank: false,
          transport: true
        }
      },
      {
        id: 'real-estate-lease',
        key: 'real-estate-lease',
        categoryId: 'business',
        title: '房屋租赁',
        subtitle: '房租、不动产租赁',
        invoiceType: '增值税电子普通发票',
        itemName: '*经营租赁*不动产租赁服务',
        specification: '',
        unit: '平方米',
        defaultQuantity: '1',
        quantity: '1',
        amountMode: 'custom',
        defaultUnitPrice: '',
        unitPrice: '',
        defaultTaxRate: '9%',
        taxRate: '9%',
        businessScenario: 'real_estate_lease',
        enabled: true,
        sortOrder: 15,
        tags: ['房租', '租赁', '不动产', '房屋'],
        requires: {
          attachment: false,
          buyerBank: false,
          transport: false
        }
      },
      {
        id: 'ad-design',
        key: 'ad-design',
        categoryId: 'business',
        title: '广告设计',
        subtitle: '广告、推广、设计制作',
        invoiceType: '增值税电子普通发票',
        itemName: '*生产生活服务*广告服务费',
        specification: '',
        unit: '项',
        defaultQuantity: '1',
        quantity: '1',
        amountMode: 'custom',
        defaultUnitPrice: '',
        unitPrice: '',
        defaultTaxRate: '6%',
        taxRate: '6%',
        businessScenario: 'normal',
        enabled: true,
        sortOrder: 20,
        tags: ['广告', '设计', '推广'],
        requires: {
          attachment: false,
          buyerBank: false,
          transport: false
        }
      },
      {
        id: 'office-supplies',
        key: 'office-supplies',
        categoryId: 'business',
        title: '办公用品',
        subtitle: '耗材、办公用品、货物',
        invoiceType: '增值税电子普通发票',
        itemName: '*办公用品*办公用品',
        specification: '',
        unit: '批',
        defaultQuantity: '1',
        quantity: '1',
        amountMode: 'custom',
        defaultUnitPrice: '',
        unitPrice: '',
        defaultTaxRate: '13%',
        taxRate: '13%',
        businessScenario: 'normal',
        enabled: true,
        sortOrder: 30,
        tags: ['办公用品', '耗材', '货物'],
        requires: {
          attachment: false,
          buyerBank: false,
          transport: false
        }
      }
    ]
  },
  {
    id: 'custom',
    key: 'custom',
    name: '自定义',
    sortOrder: 30,
    items: [
      {
        id: 'custom-item',
        key: 'custom-item',
        categoryId: 'custom',
        title: '自定义项目',
        subtitle: '手动填写商品/服务名称',
        invoiceType: '增值税电子普通发票',
        itemName: '',
        specification: '',
        unit: '项',
        defaultQuantity: '1',
        quantity: '1',
        amountMode: 'custom',
        defaultUnitPrice: '',
        unitPrice: '',
        defaultTaxRate: '6%',
        taxRate: '6%',
        businessScenario: 'normal',
        enabled: true,
        sortOrder: 10,
        tags: ['自定义'],
        requires: {
          attachment: false,
          buyerBank: false,
          transport: false
        }
      }
    ]
  }
];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeRequires(input = {}) {
  return {
    attachment: Boolean(input.attachment),
    buyerBank: Boolean(input.buyerBank),
    transport: Boolean(input.transport)
  };
}

function normalizeStringList(input) {
  return Array.isArray(input) ? input.map((value) => String(value).trim()).filter(Boolean) : [];
}

function normalizeItemNameToCurrentTaxCategory(value) {
  let itemName = String(value || '').trim();
  if (!itemName) return '';
  DEFAULT_TAX_MAPPINGS.forEach((mapping) => {
    [mapping.itemPrefix, ...(mapping.legacyItemPrefixes || [])]
      .filter(Boolean)
      .forEach((prefix) => {
        if ((mapping.legacyItemPrefixes || []).includes(prefix) && itemName.startsWith(prefix)) {
          itemName = `${mapping.itemPrefix}${itemName.slice(prefix.length)}`;
        }
      });
  });
  return itemName;
}

function normalizeCategory(input = {}, index = 0) {
  const id = String(input.id || input.key || `category-${index + 1}`).trim();
  return {
    id,
    key: id,
    name: String(input.name || `分类 ${index + 1}`).trim(),
    sortOrder: Number.isFinite(Number(input.sortOrder)) ? Number(input.sortOrder) : (index + 1) * 10
  };
}

function normalizeMenuItem(input = {}, index = 0, fallbackCategoryId = 'common') {
  const id = String(input.id || input.key || `menu-${index + 1}`).trim();
  const categoryId = String(input.categoryId || fallbackCategoryId || 'common').trim();
  const taxRate = normalizeTaxRate(input.defaultTaxRate || input.taxRate || '6%') || '6%';
  const amountMode = input.amountMode === 'fixed' ? 'fixed' : 'custom';
  const unitPrice = amountMode === 'fixed'
    ? String(input.defaultUnitPrice ?? input.unitPrice ?? '').trim()
    : '';
  const quantity = String(input.defaultQuantity ?? input.quantity ?? '1').trim();
  const item = {
    id,
    key: id,
    categoryId,
    title: String(input.title || input.itemName || '自定义项目').trim(),
    subtitle: String(input.subtitle || '').trim(),
    invoiceType: String(input.invoiceType || '增值税电子普通发票').trim(),
    itemName: normalizeItemNameToCurrentTaxCategory(input.itemName),
    specification: String(input.specification || '').trim(),
    unit: String(input.unit || '项').trim(),
    defaultQuantity: quantity,
    quantity,
    amountMode,
    defaultUnitPrice: unitPrice,
    unitPrice,
    defaultTaxRate: taxRate,
    taxRate,
    businessScenario: normalizeBusinessScenario(input.businessScenario),
    enabled: input.enabled !== false,
    sortOrder: Number.isFinite(Number(input.sortOrder)) ? Number(input.sortOrder) : (index + 1) * 10,
    tags: normalizeStringList(input.tags),
    aliases: normalizeStringList(input.aliases),
    examples: normalizeStringList(input.examples),
    description: String(input.description || '').trim(),
    requires: normalizeRequires(input.requires)
  };
  MAPPING_FIELDS.forEach((field) => {
    if (input[field]) item[field] = String(input[field]).trim();
  });
  const mapped = applyTaxMappingToItem(
    { ...item, name: item.itemName },
    item.invoiceType,
    DEFAULT_TAX_MAPPINGS
  );
  MAPPING_FIELDS.forEach((field) => {
    if (mapped[field]) item[field] = mapped[field];
  });
  return item;
}

function flattenMenuItems(categories = []) {
  return categories.flatMap((category) => (
    Array.isArray(category.items)
      ? category.items.map((item) => ({ ...item, categoryId: item.categoryId || category.id || category.key }))
      : []
  ));
}

function normalizeInvoiceMenu(input = {}) {
  const sourceCategories = Array.isArray(input.categories) && input.categories.length
    ? input.categories
    : DEFAULT_INVOICE_MENU_CATEGORIES;
  const categories = sourceCategories.map(normalizeCategory);
  const sourceItems = Array.isArray(input.items) && input.items.length
    ? input.items
    : flattenMenuItems(sourceCategories);
  const categoryIds = new Set(categories.map((category) => category.id));
  const items = sourceItems
    .map((item, index) => normalizeMenuItem(item, index, item.categoryId || categories[0].id))
    .filter((item) => categoryIds.has(item.categoryId));
  return {
    categories,
    items,
    updatedAt: String(input.updatedAt || '').trim(),
    updatedBy: String(input.updatedBy || '').trim()
  };
}

function mergeById(defaultItems, savedItems) {
  const savedById = new Map(savedItems.map((item) => [item.id, item]));
  const merged = defaultItems.map((item) => ({ ...item, ...(savedById.get(item.id) || {}) }));
  const defaultIds = new Set(defaultItems.map((item) => item.id));
  savedItems.forEach((item) => {
    if (!defaultIds.has(item.id)) merged.push(item);
  });
  return merged;
}

function mergeWithDefaultInvoiceMenu(input = {}) {
  const defaults = normalizeInvoiceMenu({ categories: DEFAULT_INVOICE_MENU_CATEGORIES });
  const saved = normalizeInvoiceMenu(input);
  return normalizeInvoiceMenu({
    categories: mergeById(defaults.categories, saved.categories),
    items: mergeById(defaults.items, saved.items),
    updatedAt: saved.updatedAt,
    updatedBy: saved.updatedBy
  });
}

function buildClientMenu(menuInput = {}, options = {}) {
  const menu = normalizeInvoiceMenu(menuInput);
  const includeDisabled = Boolean(options.includeDisabled);
  const itemsByCategory = new Map();
  menu.items
    .filter((item) => includeDisabled || item.enabled)
    .sort((left, right) => left.sortOrder - right.sortOrder)
    .forEach((item) => {
      if (!itemsByCategory.has(item.categoryId)) itemsByCategory.set(item.categoryId, []);
      itemsByCategory.get(item.categoryId).push(item);
    });

  return menu.categories
    .slice()
    .sort((left, right) => left.sortOrder - right.sortOrder)
    .map((category) => ({
      ...category,
      items: itemsByCategory.get(category.id) || []
    }))
    .filter((category) => includeDisabled || category.items.length);
}

function findMenuItem(menuInput = {}, menuItemId) {
  const menu = normalizeInvoiceMenu(menuInput);
  const id = String(menuItemId || '').trim();
  return menu.items.find((item) => item.id === id || item.key === id) || null;
}

module.exports = {
  DEFAULT_INVOICE_MENU_CATEGORIES: clone(DEFAULT_INVOICE_MENU_CATEGORIES),
  buildClientMenu,
  flattenMenuItems,
  findMenuItem,
  mergeWithDefaultInvoiceMenu,
  normalizeItemNameToCurrentTaxCategory,
  normalizeInvoiceMenu,
  normalizeMenuItem,
  normalizeRequires
};
