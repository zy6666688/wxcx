'use strict';

const { normalizeTaxRate } = require('./tax-rate');

const MAPPING_FIELDS = [
  'taxClassificationCode',
  'taxClassificationName',
  'accountSubjectCode',
  'accountSubjectName',
  'taxTreatmentCode',
  'taxTreatmentLabel',
  'taxTreatmentReason',
  'taxTreatmentSourceIds',
  'taxTreatmentReviewRequired'
];

const DEFAULT_TAX_MAPPINGS = [
  {
    id: 'map-tax-consulting',
    keyword: '咨询',
    aliases: ['咨询费', '顾问', '顾问费', '财税咨询'],
    itemPrefix: '*生产生活服务*财税咨询',
    legacyItemPrefixes: ['*现代服务*财税咨询'],
    taxClassificationCode: '3040603990000000000',
    taxClassificationName: '其他咨询服务',
    defaultTaxRate: '6%',
    accountSubjectCode: '600101',
    accountSubjectName: '主营业务收入-咨询服务',
    invoiceTypes: [],
    enabled: true,
    sortOrder: 10
  },
  {
    id: 'map-bookkeeping',
    keyword: '代理记账',
    aliases: ['代账', '记账', '账务服务', '会计服务', '纳税申报'],
    itemPrefix: '*生产生活服务*代理记账',
    legacyItemPrefixes: ['*现代服务*代理记账'],
    taxClassificationCode: '3040603990000000000',
    taxClassificationName: '其他商务辅助服务',
    defaultTaxRate: '6%',
    accountSubjectCode: '600102',
    accountSubjectName: '主营业务收入-代理记账',
    invoiceTypes: [],
    enabled: true,
    sortOrder: 20
  },
  {
    id: 'map-tech-service',
    keyword: '技术服务',
    aliases: ['软件开发', '软件服务', '信息技术', '系统开发', '技术咨询'],
    itemPrefix: '*生产生活服务*技术',
    legacyItemPrefixes: ['*信息技术服务*技术', '*现代服务*技术'],
    taxClassificationCode: '3040203000000000000',
    taxClassificationName: '信息技术服务',
    defaultTaxRate: '6%',
    accountSubjectCode: '600103',
    accountSubjectName: '主营业务收入-技术服务',
    invoiceTypes: [],
    enabled: true,
    sortOrder: 30
  },
  {
    id: 'map-construction',
    keyword: '建筑',
    aliases: ['工程', '工程款', '施工', '安装', '装修', '建安'],
    itemPrefix: '*建筑服务*',
    taxClassificationCode: '3050100000000000000',
    taxClassificationName: '建筑服务',
    defaultTaxRate: '9%',
    accountSubjectCode: '600107',
    accountSubjectName: '主营业务收入-建筑服务',
    invoiceTypes: [],
    enabled: true,
    sortOrder: 35
  },
  {
    id: 'map-transport',
    keyword: '运输',
    aliases: ['交通', '运费', '物流', '货运', '配送', '陆运'],
    itemPrefix: '*交通运输服务*运输',
    taxClassificationCode: '3010100000000000000',
    taxClassificationName: '陆路运输服务',
    defaultTaxRate: '9%',
    accountSubjectCode: '600104',
    accountSubjectName: '主营业务收入-运输服务',
    invoiceTypes: [],
    enabled: true,
    sortOrder: 40
  },
  {
    id: 'map-real-estate-lease',
    keyword: '租赁',
    aliases: ['房租', '租金', '房屋出租', '不动产出租', '场地租赁'],
    itemPrefix: '*经营租赁*不动产租赁',
    taxClassificationCode: '3040502020000000000',
    taxClassificationName: '不动产经营租赁服务',
    defaultTaxRate: '9%',
    accountSubjectCode: '600108',
    accountSubjectName: '主营业务收入-不动产租赁',
    invoiceTypes: [],
    enabled: true,
    sortOrder: 45
  },
  {
    id: 'map-tax-service',
    keyword: '涉税',
    aliases: ['税务服务', '涉税服务', '税务代理', '办税服务'],
    itemPrefix: '*生产生活服务*涉税',
    legacyItemPrefixes: ['*现代服务*涉税'],
    taxClassificationCode: '3040603990000000000',
    taxClassificationName: '其他商务辅助服务',
    defaultTaxRate: '6%',
    accountSubjectCode: '600109',
    accountSubjectName: '主营业务收入-涉税服务',
    invoiceTypes: [],
    enabled: true,
    sortOrder: 48
  },
  {
    id: 'map-ad-service',
    keyword: '广告',
    aliases: ['广告费', '推广', '宣传', '设计制作', '广告设计'],
    itemPrefix: '*生产生活服务*广告',
    legacyItemPrefixes: ['*现代服务*广告'],
    taxClassificationCode: '3040303000000000000',
    taxClassificationName: '广告服务',
    defaultTaxRate: '6%',
    accountSubjectCode: '600105',
    accountSubjectName: '主营业务收入-广告服务',
    invoiceTypes: [],
    enabled: true,
    sortOrder: 50
  },
  {
    id: 'map-office-supplies',
    keyword: '办公用品',
    aliases: ['办公耗材', '文具', '纸张', '墨盒', '打印耗材'],
    itemPrefix: '*办公用品*',
    taxClassificationCode: '1060512990000000000',
    taxClassificationName: '其他文教办公用品',
    defaultTaxRate: '13%',
    accountSubjectCode: '600201',
    accountSubjectName: '主营业务收入-商品销售',
    invoiceTypes: [],
    enabled: true,
    sortOrder: 60
  },
  {
    id: 'map-gasoline',
    keyword: '汽油',
    aliases: ['加汽油', '车用汽油', '汽油费'],
    itemPrefix: '*成品油*汽油',
    taxClassificationCode: '1070101010100000000',
    taxClassificationName: '汽油',
    defaultTaxRate: '13%',
    accountSubjectCode: '600201',
    accountSubjectName: '主营业务收入-商品销售',
    invoiceTypes: [],
    enabled: true,
    sortOrder: 65
  },
  {
    id: 'map-toll',
    keyword: '通行费',
    aliases: ['过路费', '高速费', '道路通行'],
    itemPrefix: '*通行费*',
    taxClassificationCode: '3010500000000000000',
    taxClassificationName: '道路通行服务',
    defaultTaxRate: '3%',
    accountSubjectCode: '600106',
    accountSubjectName: '主营业务收入-通行费',
    invoiceTypes: ['数电票（通行费）'],
    enabled: true,
    sortOrder: 70
  },
  {
    id: 'map-vehicle-sale',
    keyword: '机动车',
    aliases: ['汽车销售', '车辆销售', '新车销售'],
    itemPrefix: '*机动车*',
    taxClassificationCode: '1090305000000000000',
    taxClassificationName: '汽车',
    defaultTaxRate: '13%',
    accountSubjectCode: '600202',
    accountSubjectName: '主营业务收入-机动车销售',
    invoiceTypes: ['机动车销售统一发票', '数电票（机动车）'],
    enabled: true,
    sortOrder: 80
  },
  {
    id: 'map-rail-ticket',
    keyword: '火车票',
    aliases: ['高铁票', '动车票', '铁路客票'],
    itemPrefix: '*运输服务*',
    taxClassificationCode: '3010200000000000000',
    taxClassificationName: '铁路运输服务',
    defaultTaxRate: '9%',
    accountSubjectCode: '660202',
    accountSubjectName: '销售费用-差旅费',
    invoiceTypes: ['火车票'],
    enabled: true,
    sortOrder: 90
  },
  {
    id: 'map-air-ticket',
    keyword: '机票',
    aliases: ['飞机票', '航空票', '航空客票'],
    itemPrefix: '*运输服务*',
    taxClassificationCode: '3010400000000000000',
    taxClassificationName: '航空运输服务',
    defaultTaxRate: '9%',
    accountSubjectCode: '660202',
    accountSubjectName: '销售费用-差旅费',
    invoiceTypes: ['航空运输电子客票行程单'],
    enabled: true,
    sortOrder: 100
  }
];

function text(value) {
  return String(value || '').trim();
}

function normalizeSearchText(value) {
  return text(value).replace(/\s+/g, '').toLowerCase();
}

function normalizeInvoiceTypes(input) {
  if (Array.isArray(input)) return input.map(text).filter(Boolean);
  return text(input)
    .split(/[,，、\s]+/)
    .map(text)
    .filter(Boolean);
}

function normalizeStringList(input) {
  if (Array.isArray(input)) return input.map(text).filter(Boolean);
  return text(input).split(/[,，、\s]+/).map(text).filter(Boolean);
}

function normalizeTaxMapping(input = {}, index = 0) {
  const id = text(input.id || `tax-mapping-${index + 1}`);
  return {
    id,
    keyword: text(input.keyword),
    aliases: normalizeStringList(input.aliases),
    itemPrefix: text(input.itemPrefix),
    legacyItemPrefixes: normalizeStringList(input.legacyItemPrefixes),
    taxClassificationCode: text(input.taxClassificationCode),
    taxClassificationName: text(input.taxClassificationName),
    defaultTaxRate: normalizeTaxRate(input.defaultTaxRate) || '',
    accountSubjectCode: text(input.accountSubjectCode),
    accountSubjectName: text(input.accountSubjectName),
    taxTreatmentCode: text(input.taxTreatmentCode),
    taxTreatmentLabel: text(input.taxTreatmentLabel),
    taxTreatmentReason: text(input.taxTreatmentReason),
    taxTreatmentSourceIds: Array.isArray(input.taxTreatmentSourceIds) ? input.taxTreatmentSourceIds.map(text).filter(Boolean) : [],
    taxTreatmentReviewRequired: Boolean(input.taxTreatmentReviewRequired),
    invoiceTypes: normalizeInvoiceTypes(input.invoiceTypes),
    enabled: input.enabled !== false,
    sortOrder: Number.isFinite(Number(input.sortOrder)) ? Number(input.sortOrder) : (index + 1) * 10
  };
}

function normalizeTaxMappings(input = DEFAULT_TAX_MAPPINGS) {
  const source = Array.isArray(input)
    ? input
    : Array.isArray(input.mappings)
      ? input.mappings
      : Array.isArray(input.items)
        ? input.items
        : DEFAULT_TAX_MAPPINGS;
  return source
    .map(normalizeTaxMapping)
    .filter((item) => item.id)
    .sort((left, right) => left.sortOrder - right.sortOrder);
}

function mappingSupportsInvoiceType(mapping, invoiceType) {
  if (!mapping.invoiceTypes || !mapping.invoiceTypes.length) return true;
  return mapping.invoiceTypes.includes(invoiceType);
}

function isMappingComplete(mapping) {
  return Boolean(
    mapping
      && mapping.taxClassificationCode
      && mapping.taxClassificationName
  );
}

function findMenuBoundMapping(item = {}, menuSelections = []) {
  const sourceMenu = item.sourceMenu && typeof item.sourceMenu === 'object' ? item.sourceMenu : null;
  if (sourceMenu && isMappingComplete(sourceMenu)) return sourceMenu;

  const itemName = normalizeSearchText(item.name);
  const sourceMenuId = sourceMenu && text(sourceMenu.menuItemId);
  return (Array.isArray(menuSelections) ? menuSelections : []).find((selection) => (
    isMappingComplete(selection)
    && (
      (sourceMenuId && text(selection.menuItemId) === sourceMenuId)
      || (itemName && normalizeSearchText(selection.itemName || selection.name) === itemName)
    )
  )) || null;
}

function findKeywordMapping(item = {}, invoiceType, mappings = []) {
  const haystack = normalizeSearchText([
    item.name,
    item.specification,
    item.sourceMenu && item.sourceMenu.menuTitle
  ].filter(Boolean).join(' '));
  if (!haystack) return null;
  return mappings.find((mapping) => (
    mapping.enabled
    && isMappingComplete(mapping)
    && mappingSupportsInvoiceType(mapping, invoiceType)
    && mapping.keyword
    && haystack.includes(normalizeSearchText(mapping.keyword))
  )) || null;
}

function findPrefixMapping(item = {}, invoiceType, mappings = []) {
  const itemName = normalizeSearchText(item.name);
  if (!itemName) return null;
  const mapping = mappings.find((itemMapping) => (
    itemMapping.enabled
    && isMappingComplete(itemMapping)
    && mappingSupportsInvoiceType(itemMapping, invoiceType)
    && [itemMapping.itemPrefix, ...(itemMapping.legacyItemPrefixes || [])]
      .filter(Boolean)
      .some((prefix) => itemName.startsWith(normalizeSearchText(prefix)))
  ));
  if (!mapping) return null;
  const legacy = (mapping.legacyItemPrefixes || [])
    .some((prefix) => itemName.startsWith(normalizeSearchText(prefix)));
  return { mapping, legacy };
}

function copyMappingFields(target, mapping) {
  MAPPING_FIELDS.forEach((field) => {
    if (mapping[field]) target[field] = mapping[field];
  });
  return target;
}

function applyTaxMappingToItem(item = {}, invoiceType = '', mappingsInput = [], context = {}) {
  const itemCopy = { ...item };
  if (isMappingComplete(itemCopy)) {
    itemCopy.mappingSource = itemCopy.mappingSource || 'manual';
    itemCopy.mappingConfidence = Number(itemCopy.mappingConfidence || 1);
    return itemCopy;
  }

  const menuMapping = findMenuBoundMapping(itemCopy, context.menuSelections);
  if (menuMapping) {
    copyMappingFields(itemCopy, menuMapping);
    itemCopy.mappingSource = 'menu';
    itemCopy.mappingConfidence = 1;
    return itemCopy;
  }

  const mappings = normalizeTaxMappings(mappingsInput);
  const keywordMapping = findKeywordMapping(itemCopy, invoiceType, mappings);
  if (keywordMapping) {
    copyMappingFields(itemCopy, keywordMapping);
    if (!itemCopy.taxRate && keywordMapping.defaultTaxRate) itemCopy.taxRate = keywordMapping.defaultTaxRate;
    itemCopy.mappingSource = 'keyword';
    itemCopy.mappingConfidence = 0.85;
    return itemCopy;
  }

  const prefixMapping = findPrefixMapping(itemCopy, invoiceType, mappings);
  if (prefixMapping) {
    copyMappingFields(itemCopy, prefixMapping.mapping);
    if (!itemCopy.taxRate && prefixMapping.mapping.defaultTaxRate) itemCopy.taxRate = prefixMapping.mapping.defaultTaxRate;
    itemCopy.mappingSource = 'itemPrefix';
    itemCopy.mappingConfidence = prefixMapping.legacy ? 0.7 : 0.8;
    return itemCopy;
  }

  itemCopy.mappingSource = itemCopy.mappingSource || 'unmatched';
  itemCopy.mappingConfidence = Number(itemCopy.mappingConfidence || 0);
  return itemCopy;
}

function applyTaxMappingsToItems(items = [], invoiceType = '', mappingsInput = [], context = {}) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => applyTaxMappingToItem(item, invoiceType, mappingsInput, context));
}

module.exports = {
  DEFAULT_TAX_MAPPINGS,
  MAPPING_FIELDS,
  applyTaxMappingToItem,
  applyTaxMappingsToItems,
  isMappingComplete,
  normalizeTaxMapping,
  normalizeTaxMappings
};
