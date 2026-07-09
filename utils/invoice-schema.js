'use strict';

const {
  getBusinessTags,
  getSpecialFieldDefinitions,
  getTypeConfig,
  getTypeTemplate
} = require('./invoice-types-config');
const {
  getBusinessScenarioConfig,
  getScenarioFieldDefinitions,
  normalizeBusinessScenario
} = require('./business-scenario-config');
const {
  invoiceFieldCatalog,
  specialScenarioRegistry
} = require('./tax-standard-config');
const { buildDefaultComplianceRules } = require('./compliance-rules');
const { getSampleTemplate } = require('./invoice-sample-template-config');

const BASE_FIELDS = [
  ['form.companyName', '购买方名称', 'blocking', 'buyer', 'buyer.companyName'],
  ['form.taxNumber', '购买方税号', 'blocking', 'buyer', 'buyer.taxNumber'],
  ['form.address', '购买方注册地址', 'warning', 'buyer', 'buyer.addressPhone'],
  ['form.phone', '购买方电话', 'warning', 'buyer', 'buyer.addressPhone'],
  ['form.bankName', '购买方开户银行', 'warning', 'buyer', 'buyer.bankAccount'],
  ['form.bankAccount', '购买方银行账号', 'warning', 'buyer', 'buyer.bankAccount'],
  ['seller.companyName', '销售方名称', 'blocking', 'seller', 'seller.companyName'],
  ['seller.taxNumber', '销售方税号', 'blocking', 'seller', 'seller.taxNumber'],
  ['seller.addressPhone', '销售方地址电话', 'warning', 'seller', 'seller.addressPhone'],
  ['seller.bankAccount', '销售方开户行账号', 'warning', 'seller', 'seller.bankAccount'],
  ['items.0.name', '项目名称', 'blocking', 'item', 'items.0.name'],
  ['items.0.specification', '规格型号', 'info', 'item', 'items.0.specification'],
  ['items.0.unit', '单位', 'blocking', 'item', 'items.0.unit'],
  ['items.0.quantity', '数量', 'blocking', 'item', 'items.0.quantity'],
  ['items.0.unitPrice', '单价', 'blocking', 'item', 'items.0.unitPrice'],
  ['items.0.taxRate', '税率', 'blocking', 'item', 'items.0.taxRate'],
  ['items.0.amount', '金额', 'warning', 'item', 'items.0.amount'],
  ['items.0.taxAmount', '税额', 'warning', 'item', 'items.0.taxAmount'],
  ['transport.vehicleType', '运输工具类型', 'warning', 'transport', 'transport.vehicleType'],
  ['transport.vehicleNumber', '车牌号', 'warning', 'transport', 'transport.vehicleNumber'],
  ['transport.departure', '起运地', 'warning', 'transport', 'transport.departure'],
  ['transport.destination', '到达地', 'warning', 'transport', 'transport.destination'],
  ['transport.cargoName', '货物名称', 'warning', 'transport', 'transport.cargoName'],
  ['totals.amountWithoutTax', '合计金额', 'warning', 'total', 'totals.amountWithoutTax'],
  ['totals.taxAmount', '合计税额', 'warning', 'total', 'totals.taxAmount'],
  ['totals.amountWithTax', '价税合计', 'blocking', 'total', 'totals.amountWithTax'],
  ['form.remark', '备注', 'info', 'base', 'remark']
];
const DIGITAL_VEHICLE_BASE_FIELD_PATHS = new Set([
  'form.companyName', 'form.taxNumber',
  'seller.companyName', 'seller.taxNumber', 'seller.addressPhone', 'seller.bankAccount',
  'items.0.name', 'items.0.specification', 'items.0.unit', 'items.0.quantity',
  'items.0.unitPrice', 'items.0.amount', 'items.0.taxRate', 'items.0.taxAmount',
  'totals.amountWithoutTax', 'totals.taxAmount', 'totals.amountWithTax', 'form.remark'
]);
const MOTOR_VEHICLE_BASE_FIELD_PATHS = new Set([
  'form.companyName', 'form.taxNumber',
  'seller.companyName', 'seller.taxNumber', 'seller.addressPhone', 'seller.bankAccount',
  'items.0.unitPrice', 'items.0.taxRate', 'items.0.taxAmount',
  'totals.amountWithoutTax', 'totals.taxAmount', 'totals.amountWithTax'
]);
const USED_VEHICLE_BASE_FIELD_PATHS = new Set([
  'form.companyName', 'form.taxNumber', 'seller.companyName', 'seller.taxNumber',
  'totals.amountWithTax'
]);
const TOLL_BASE_FIELD_PATHS = new Set([
  'form.companyName', 'form.taxNumber', 'seller.companyName', 'seller.taxNumber',
  'items.0.name', 'items.0.amount', 'items.0.taxRate', 'items.0.taxAmount',
  'transport.vehicleType', 'transport.vehicleNumber',
  'totals.amountWithoutTax', 'totals.taxAmount', 'totals.amountWithTax', 'form.remark'
]);
const ROLL_BASE_FIELD_PATHS = new Set([
  'form.companyName', 'form.taxNumber', 'seller.companyName', 'seller.taxNumber',
  'items.0.name', 'items.0.quantity', 'items.0.unitPrice', 'items.0.amount', 'items.0.taxAmount',
  'totals.amountWithTax'
]);
const TEMPLATE_ONLY_FIELD_PATHS = new Set(['form.drawer', 'form.invoiceName', 'form.invoiceNumber', 'form.invoiceDate', 'totals.uppercaseAmount']);

function addField(map, input) {
  if (!input.fieldPath) return;
  const existing = map.get(input.fieldPath) || {};
  map.set(input.fieldPath, {
    fieldPath: input.fieldPath,
    label: input.label || existing.label || input.fieldPath,
    requiredLevel: strongerLevel(existing.requiredLevel, input.requiredLevel || 'info'),
    owner: input.owner || existing.owner || 'base',
    sourceIds: Array.from(new Set([...(existing.sourceIds || []), ...(input.sourceIds || [])])),
    ui: { ...(existing.ui || {}), ...(input.ui || {}) },
    sampleVisibility: input.sampleVisibility || existing.sampleVisibility || 'printed',
    sampleTemplate: input.sampleTemplate || existing.sampleTemplate || null,
    rpaTarget: { ...(existing.rpaTarget || {}), ...(input.rpaTarget || {}) },
    appliesTo: { ...(existing.appliesTo || {}), ...(input.appliesTo || {}) }
  });
}

function strongerLevel(left = 'info', right = 'info') {
  const rank = { blocking: 3, accountant_review: 2, warning: 1, info: 0 };
  return rank[right] > rank[left] ? right : left;
}

function sourceIdsForField(key) {
  return (invoiceFieldCatalog[key] && invoiceFieldCatalog[key].sourceIds) || [];
}

function sourceIdsForPath(path) {
  const key = path
    .replace(/^form\./, 'buyer.')
    .replace(/^items\.0\./, 'item.');
  return sourceIdsForField(key);
}

function samplePreview(invoiceType, businessScenario) {
  return {
    invoiceType,
    layoutTemplate: getTypeTemplate(invoiceType),
    businessScenario,
    buyer: {},
    seller: {},
    items: [{}],
    transport: {},
    special: {},
    scenarioFields: {}
  };
}

function getNested(input, path) {
  return String(path || '')
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean)
    .reduce((value, key) => (value == null ? undefined : value[key]), input);
}

function canonicalInvoiceFieldPath(fieldPath = '') {
  return String(fieldPath || '').replace(/^items\.\d+\./, 'items.0.');
}

function isTemplateOnlyFieldPath(fieldPath = '') {
  return TEMPLATE_ONLY_FIELD_PATHS.has(fieldPath);
}

function isInvoiceSchemaFieldPath(schemaFieldPaths = [], fieldPath = '') {
  const canonical = canonicalInvoiceFieldPath(fieldPath);
  return (schemaFieldPaths || []).some((item) => canonicalInvoiceFieldPath(item) === canonical);
}

function readInvoiceSchemaValue(input = {}, fieldPath = '') {
  const direct = getNested(input, fieldPath);
  if (direct !== undefined) return direct;
  if (fieldPath === 'form.companyName') return getNested(input, 'buyer.companyName');
  if (fieldPath === 'form.taxNumber') return getNested(input, 'buyer.taxNumber');
  if (fieldPath === 'form.address') return getNested(input, 'buyer.address');
  if (fieldPath === 'form.phone') return getNested(input, 'buyer.phone');
  if (fieldPath === 'form.bankName') return getNested(input, 'buyer.bankName');
  if (fieldPath === 'form.bankAccount') return getNested(input, 'buyer.bankAccount');
  if (fieldPath === 'form.remark') return input.remark || getNested(input, 'buyer.remark');
  if (fieldPath === 'seller.addressPhone') return [getNested(input, 'seller.address'), getNested(input, 'seller.phone')].filter(Boolean).join(' ');
  if (fieldPath === 'seller.bankAccount') return [getNested(input, 'seller.bankName'), getNested(input, 'seller.bankAccount')].filter(Boolean).join(' ');
  if (fieldPath.startsWith('form.special.')) return getNested(input, fieldPath.replace(/^form\./, ''));
  if (fieldPath.startsWith('form.scenarioFields.')) return getNested(input, fieldPath.replace(/^form\./, ''));
  if (fieldPath === 'items.0.amount') return getNested(input, 'items.0.amount') || getNested(input, 'items.0.amountWithTax');
  if (fieldPath === 'totals.amountWithoutTax') return input.totalWithoutTax || getNested(input, fieldPath);
  if (fieldPath === 'totals.taxAmount') return input.totalTax || getNested(input, fieldPath);
  if (fieldPath === 'totals.amountWithTax') return input.totalAmount || getNested(input, fieldPath);
  return '';
}

function buildInvoiceSchema(options = {}) {
  const invoiceType = String(options.invoiceType || '数电票（普通）').trim();
  const businessScenario = normalizeBusinessScenario(options.businessScenario || 'normal');
  const typeConfig = getTypeConfig(invoiceType) || {};
  const scenarioConfig = getBusinessScenarioConfig(businessScenario);
  const scenario = specialScenarioRegistry[businessScenario] || null;
  const fields = new Map();

  const typeBaseFields = typeConfig.category === 'transport'
    ? []
    : BASE_FIELDS.filter(([fieldPath]) => {
      if (invoiceType === '二手车销售统一发票') return USED_VEHICLE_BASE_FIELD_PATHS.has(fieldPath);
      if (invoiceType === '数电票（通行费）') return TOLL_BASE_FIELD_PATHS.has(fieldPath);
      if (invoiceType === '数电票（机动车）') return DIGITAL_VEHICLE_BASE_FIELD_PATHS.has(fieldPath);
      if (invoiceType === '机动车销售统一发票') return MOTOR_VEHICLE_BASE_FIELD_PATHS.has(fieldPath);
      if (typeConfig.group === 'roll') return ROLL_BASE_FIELD_PATHS.has(fieldPath);
      return true;
    });
  typeBaseFields.forEach(([fieldPath, label, requiredLevel, owner, rpaKey]) => addField(fields, {
    fieldPath,
    label,
    requiredLevel,
    owner,
    sourceIds: sourceIdsForPath(fieldPath),
    rpaTarget: { fieldKey: rpaKey, label }
  }));
  if (invoiceType === '数电票（通行费）') {
    ['transport.vehicleType', 'transport.vehicleNumber'].forEach((fieldPath) => addField(fields, {
      fieldPath,
      requiredLevel: 'blocking'
    }));
  }

  (typeConfig.requiredExtraFields || []).forEach((key) => addField(fields, {
    fieldPath: `form.${key}`,
    label: {
      address: '购买方注册地址',
      phone: '购买方电话',
      bankName: '购买方开户银行',
      bankAccount: '购买方银行账号'
    }[key] || key,
    requiredLevel: 'blocking',
    owner: 'invoiceType',
    sourceIds: ['sat_digital_invoice_2024_11'],
    appliesTo: { invoiceType }
  }));

  getSpecialFieldDefinitions(invoiceType).forEach((field) => addField(fields, {
    fieldPath: `form.special.${field.key}`,
    label: field.label,
    requiredLevel: field.required ? 'blocking' : 'warning',
    owner: field.key === 'tollTaxTreatment' ? 'variantSelection' : 'invoiceType',
    sampleVisibility: field.sampleVisibility || (field.key === 'tollTaxTreatment' ? 'variant_selector' : 'printed'),
    ui: { placeholder: field.placeholder || '' },
    sourceIds: sourceIdsForField(field.key),
    rpaTarget: { fieldKey: `special.${field.key}`, label: field.label },
    appliesTo: { invoiceType }
  }));

  getScenarioFieldDefinitions(businessScenario).forEach((field) => addField(fields, {
    fieldPath: `form.scenarioFields.${field.key}`,
    label: field.label,
    requiredLevel: field.required ? 'blocking' : 'warning',
    owner: 'businessScenario',
    sampleVisibility: field.sampleVisibility || 'printed',
    ui: { placeholder: field.placeholder || '' },
    sourceIds: sourceIdsForField(field.key),
    rpaTarget: { fieldKey: `scenario.${field.key}`, label: field.label },
    appliesTo: { businessScenario }
  }));

  buildDefaultComplianceRules()
    .filter((rule) => !rule.invoiceTypes.length || rule.invoiceTypes.includes(invoiceType))
    .filter((rule) => !rule.businessScenarios.length || rule.businessScenarios.includes(businessScenario))
    .forEach((rule) => (rule.fieldKeys || []).forEach((key) => {
      const fieldPath = key.startsWith('buyer.') ? key.replace(/^buyer\./, 'form.') : key;
      if (!fields.has(fieldPath)) return;
      addField(fields, {
        fieldPath,
        requiredLevel: rule.severity,
        owner: 'compliance',
        sourceIds: rule.sourceIds,
        appliesTo: { complianceRuleId: rule.id }
      });
    }));

  const template = getSampleTemplate(samplePreview(invoiceType, businessScenario));
  (template.fields || []).forEach((field) => {
    const existing = fields.get(field.fieldPath);
    if (!existing) return;
    addField(fields, {
      fieldPath: field.fieldPath,
      label: field.label,
      requiredLevel: existing.requiredLevel,
      owner: existing.owner,
      sampleTemplate: {
        key: template.key,
        imageUrl: template.imageUrl,
        x: field.x,
        y: field.y,
        w: field.w,
        h: field.h,
        align: field.align || '',
        inputType: field.inputType || 'text'
      }
    });
  });
  Object.entries(template.fieldAliases || {}).forEach(([fieldPath, targetPath]) => {
    const existing = fields.get(fieldPath);
    const target = (template.fields || []).find((field) => field.fieldPath === targetPath);
    if (!existing || !target) return;
    addField(fields, {
      fieldPath,
      label: existing.label,
      requiredLevel: existing.requiredLevel,
      owner: existing.owner,
      sampleTemplate: {
        key: template.key,
        imageUrl: template.imageUrl,
        x: target.x,
        y: target.y,
        w: target.w,
        h: target.h,
        align: target.align || '',
        inputType: target.inputType || 'text',
        embeddedIn: targetPath
      }
    });
  });

  return {
    invoiceType,
    businessScenario,
    partyRoleMode: scenarioConfig.partyRoleMode || 'standard_sale',
    invoiceLayoutTemplate: getTypeTemplate(invoiceType),
    typeConfig: {
      category: typeConfig.category || '',
      categoryName: typeConfig.categoryName || '',
      canDeduct: Boolean(typeConfig.canDeduct),
      taxRates: typeConfig.taxRates || [],
      businessTags: getBusinessTags(invoiceType)
    },
    scenario: scenario ? {
      key: scenario.key,
      label: scenario.label,
      riskLevel: scenario.riskLevel,
      sourceIds: scenario.sourceIds || [],
      requiredEvidence: scenario.requiredEvidence || []
    } : {
      key: businessScenario,
      label: scenarioConfig.label,
      riskLevel: 'low',
      sourceIds: [],
      requiredEvidence: []
    },
    fields: Array.from(fields.values())
  };
}

module.exports = {
  buildInvoiceSchema,
  canonicalInvoiceFieldPath,
  isInvoiceSchemaFieldPath,
  isTemplateOnlyFieldPath,
  readInvoiceSchemaValue
};
