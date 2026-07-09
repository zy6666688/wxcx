const { getTaxRatesForType } = require('../../utils/invoice-validator');
const {
  getCommonTypes,
  getAllTypeNames,
  getTypeSelectorData
} = require('../../utils/invoice-types-config');
const {
  BOSS_BUSINESS_SCENARIO_KEYS,
  BUSINESS_SCENARIOS,
  getBusinessScenarioConfig,
  getScenarioDefaultFields,
  getScenarioFieldDefinitions,
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium,
  normalizeScenarioFields
} = require('../../utils/business-scenario-config');

const COMMON_INVOICE_TYPES = getCommonTypes();
const ALL_INVOICE_TYPES = getAllTypeNames();
const DEFAULT_TAX_RATES = ['0%', '0.5%', '1%', '1.5%', '2%', '3%', '5%', '6%', '9%', '13%'];
const INVOICE_MODE_OPTIONS = [
  { key: 'digital_special', medium: 'digital', kind: 'special', label: '数电专票' },
  { key: 'digital_normal', medium: 'digital', kind: 'normal', label: '数电普票' },
  { key: 'paper_special', medium: 'paper', kind: 'special', label: '纸质专票' },
  { key: 'paper_normal', medium: 'paper', kind: 'normal', label: '纸质普票' }
];
const INVOICE_MEDIUM_OPTIONS = [
  { key: 'digital', label: '数电' },
  { key: 'paper', label: '纸质' }
];
const INVOICE_KIND_OPTIONS = [
  { key: 'special', label: '专票' },
  { key: 'normal', label: '普票' }
];
const BUSINESS_SCENARIO_OPTIONS = BOSS_BUSINESS_SCENARIO_KEYS.map((key) => BUSINESS_SCENARIOS[key]);
const GUIDE_STEPS = [
  { key: 'items', label: '选项目' },
  { key: 'buyer', label: '填购买方' },
  { key: 'submit', label: '核对提交' }
];
const SCENARIO_ATTACHMENT_HINTS = {
  normal: '可上传合同、订单、付款截图，方便会计核对。',
  construction: '建议上传施工合同、项目资料、结算单或工程确认单。',
  cargo_transport: '建议上传运单、车辆信息、起运到达信息和货物明细。',
  real_estate_lease: '建议上传租赁合同、产权证号、租期和面积资料。',
  tax_service: '建议上传服务说明、申报资料、代理事项或对账截图。'
};
const DEFAULT_TENANT_PREFERENCES = {
  avatarUrl: '',
  autoAuditEnabled: false,
  sendQuotaEnabled: false,
  wechatGroupName: '',
  defaultInvoiceMedium: 'digital',
  defaultInvoiceKind: 'normal',
  defaultBusinessScenario: 'normal'
};

function normalizePreferences(input = {}) {
  return {
    ...DEFAULT_TENANT_PREFERENCES,
    ...input
  };
}

function createItem(defaultTaxRate, taxRates) {
  const taxRate = defaultTaxRate || '6%';
  const availableRates = taxRates || DEFAULT_TAX_RATES;
  return {
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    name: '',
    specification: '',
    unit: '项',
    quantity: '1',
    unitPrice: '',
    taxRate,
    taxRateIndex: Math.max(availableRates.indexOf(taxRate), 0),
    priceMode: 'tax_included',
    amount: '0.00',
    amountWithTax: '0.00',
    amountWithoutTax: '0.00',
    taxAmount: '0.00'
  };
}

function getAvailableTaxRates(invoiceType) {
  return getTaxRatesForType(invoiceType);
}

function getInvoiceModeKey(medium, kind) {
  return `${normalizeInvoiceMedium(medium)}_${normalizeInvoiceKind(kind)}`;
}

function decodeEntrySceneDetails(options = {}) {
  const raw = options.entry || options.code || options.scene || '';
  let decoded = '';
  try {
    decoded = decodeURIComponent(String(raw || '').trim());
  } catch (_) {
    return { entryCode: '', tenantId: '', sourceScene: '' };
  }
  if (!decoded) return { entryCode: '', tenantId: '', sourceScene: '' };
  const parts = {};
  decoded.split('&').forEach((part) => {
    const index = part.indexOf('=');
    if (index <= 0) return;
    const key = part.slice(0, index);
    const value = part.slice(index + 1);
    try {
      parts[key] = decodeURIComponent(value).trim();
    } catch (_) {
      parts[key] = '';
    }
  });
  const entryCode = (parts.e || parts.entry || parts.code || '').trim();
  const orderTokenCode = String(parts.o || '').trim();
  const generalTokenCode = String(parts.g || '').trim();
  if (orderTokenCode || generalTokenCode) {
    return {
      entryCode: '',
      tenantId: '',
      entryType: orderTokenCode ? 'order' : 'general',
      tokenCode: orderTokenCode || generalTokenCode,
      sourceScene: decoded
    };
  }
  if (entryCode) {
    return {
      entryCode,
      tenantId: (parts.t || parts.tenantId || '').trim(),
      sourceScene: decoded
    };
  }
  if (decoded.includes('=')) return { entryCode: '', tenantId: '', sourceScene: decoded };
  return /^[A-Za-z0-9_-]{6,40}$/.test(decoded)
    ? { entryCode: decoded, tenantId: '', sourceScene: decoded }
    : { entryCode: '', tenantId: '', sourceScene: decoded };
}

function decodeEntryScene(options = {}) {
  return decodeEntrySceneDetails(options).entryCode;
}

function hasRecipientContact(form = {}) {
  return Boolean(String(form.recipientEmail || '').trim() || String(form.recipientPhone || '').trim());
}

function getScenarioFieldsWithValues(businessScenario, values = {}) {
  const scenarioFields = normalizeScenarioFields(values);
  return getScenarioFieldDefinitions(businessScenario).map((field) => ({
    ...field,
    value: scenarioFields[field.key] || '',
    optionIndex: Math.max((field.options || []).indexOf(scenarioFields[field.key] || ''), 0)
  }));
}

function mergeScenarioFieldsWithDefaults(businessScenario, values = {}) {
  const existing = normalizeScenarioFields(values);
  return {
    ...getScenarioDefaultFields(businessScenario),
    ...Object.fromEntries(Object.entries(existing).filter(([, value]) => String(value || '').trim()))
  };
}

function getAttachmentHint(businessScenario) {
  return SCENARIO_ATTACHMENT_HINTS[normalizeBusinessScenario(businessScenario)] || SCENARIO_ATTACHMENT_HINTS.normal;
}

function hasSubjectMapping(item = {}) {
  return Boolean(
    item.accountSubjectCode
      || item.accountSubjectName
      || item.taxClassificationCode
      || item.taxClassificationName
  );
}

function applyScenarioDefaultsToItems(items, businessScenario, scenarioFields = {}) {
  const config = getBusinessScenarioConfig(businessScenario);
  const currentItems = Array.isArray(items) && items.length ? items : [createItem()];
  const defaultItemNames = new Set(Object.values(BUSINESS_SCENARIOS).map((item) => item.defaultItemName));
  return currentItems.map((item, index) => {
    if (index > 0) return item;
    const currentName = String(item.name || '').trim();
    const shouldUseScenarioDefault = !currentName || defaultItemNames.has(currentName) || Boolean(item.sourceMenu);
    const next = {
      ...item,
      name: shouldUseScenarioDefault ? config.defaultItemName : item.name,
      sourceMenu: shouldUseScenarioDefault ? null : item.sourceMenu
    };
    if (businessScenario === 'real_estate_lease') {
      if (scenarioFields.areaUnit) next.unit = scenarioFields.areaUnit;
      if (scenarioFields.area) next.quantity = scenarioFields.area;
    }
    if (businessScenario === 'agricultural_purchase') {
      if (scenarioFields.agriculturalProductName) next.name = `*农产品*${scenarioFields.agriculturalProductName}`;
      if (scenarioFields.agriculturalUnit) next.unit = scenarioFields.agriculturalUnit;
      if (scenarioFields.agriculturalQuantity) next.quantity = scenarioFields.agriculturalQuantity;
      if (scenarioFields.agriculturalUnitPrice) next.unitPrice = scenarioFields.agriculturalUnitPrice;
    }
    return next;
  });
}

function patchTransportFromScenarioField(transport = {}, field, value) {
  const map = {
    transportVehicleType: 'vehicleType',
    transportVehicleNumber: 'vehicleNumber',
    departurePlace: 'departure',
    arrivalPlace: 'destination',
    cargoName: 'cargoName'
  };
  const target = map[field];
  return target ? { ...transport, [target]: value } : transport;
}

function hasPricedItem(items) {
  return (items || []).some((item) => (
    String(item.name || '').trim()
    && Number(item.quantity || 0) > 0
    && Number(item.unitPrice || 0) > 0
  ));
}

function isBuyerConfirmed(form, selectedCompanyId) {
  if (form.headerType === 'personal') return Boolean(String(form.companyName || '').trim());
  return Boolean(
    String(form.companyName || '').trim()
    && String(form.taxNumber || '').trim()
  );
}

function buildQuickGuide(data) {
  const itemReady = hasPricedItem(data.items);
  const buyerReady = isBuyerConfirmed(data.form, data.selectedCompanyId);
  const active = !itemReady ? 'items' : (!buyerReady ? 'buyer' : 'submit');
  const activeIndex = GUIDE_STEPS.findIndex((step) => step.key === active);
  const copy = {
    items: {
      title: '先选一个开票项目',
      desc: '选择常用服务后，再按真实交易填写金额。',
      action: '去选择项目'
    },
    buyer: {
      title: '再确认购买方企业',
      desc: '可查询企业，也可手填名称和税号后进入样票核对。',
      action: '填写购买方'
    },
    submit: {
      title: '最后核对样票',
      desc: '样票只用于核对，保存后可继续编辑，不会生成正式发票。',
      action: '生成样票'
    }
  }[active];
  return {
    active,
    currentIndex: activeIndex,
    steps: GUIDE_STEPS.map((step, index) => ({
      ...step,
      done: index < activeIndex,
      active: step.key === active
    })),
    ...copy
  };
}

function buildTaxStandardInfo(standards, businessScenario, scenarioFields = {}) {
  const sources = standards && standards.sources ? standards.sources : {};
  const fieldCatalog = standards && standards.fieldCatalog ? standards.fieldCatalog : {};
  const scenarios = standards && standards.specialScenarios ? standards.specialScenarios : {};
  const scenarioKey = normalizeBusinessScenario(businessScenario);
  const scenario = scenarios[scenarioKey] || null;
  const fieldKeys = scenario ? (scenario.bossRequiredFields || scenario.fieldKeys || []) : [];
  const sourceIds = scenario ? (scenario.sourceIds || []) : ['sat_digital_invoice_2024_11'];
  const requiredLabels = fieldKeys.map((key) => (fieldCatalog[key] && fieldCatalog[key].label) || key);
  const missingLabels = fieldKeys
    .filter((key) => !String(scenarioFields[key] || '').trim())
    .map((key) => (fieldCatalog[key] && fieldCatalog[key].label) || key);
  const evidenceChecklist = scenario && Array.isArray(scenario.requiredEvidence) && scenario.requiredEvidence.length
    ? scenario.requiredEvidence
    : (scenarioKey !== 'normal' ? ['业务合同或订单', '付款/结算凭证', '税局要求的特定业务资料'] : []);
  const issuerConfirmFields = scenario && Array.isArray(scenario.issuerConfirmFields)
    ? scenario.issuerConfirmFields.map((key) => (fieldCatalog[key] && fieldCatalog[key].label) || key)
    : [];
  const riskPrompts = [
    scenario && scenario.riskLevel === 'high' ? `${scenario.label}需要会计复核税务口径。` : '',
    issuerConfirmFields.length ? `会计确认：${issuerConfirmFields.join('、')}` : ''
  ].filter(Boolean);
  return {
    scenarioKey,
    scenarioLabel: scenario ? scenario.label : (BUSINESS_SCENARIOS[scenarioKey] || BUSINESS_SCENARIOS.normal).label,
    status: scenario ? scenario.status || 'active' : 'active',
    riskLevel: scenario ? scenario.riskLevel || 'low' : 'low',
    requiredLabels,
    missingLabels,
    requiredText: requiredLabels.join('、'),
    missingText: missingLabels.join('、'),
    requiredCountText: `${requiredLabels.length} 项`,
    missingCountText: missingLabels.length ? `${missingLabels.length} 项` : '已采集',
    evidenceChecklist,
    evidenceText: evidenceChecklist.join('、'),
    riskPrompts,
    riskPromptText: riskPrompts.join('；'),
    sourceText: sourceIds.map((id) => (sources[id] && (sources[id].keywords || sources[id].title)) || '税务政策依据').join('；') || '国家税务标准目录',
    sourceCount: Object.keys(sources).length,
    fieldCount: Object.keys(fieldCatalog).length,
    requiresIssuerConfirmation: Boolean(scenario && (scenario.requiresIssuerConfirmation || scenario.riskLevel === 'high'))
  };
}

module.exports = {
  ALL_INVOICE_TYPES,
  BUSINESS_SCENARIO_OPTIONS,
  COMMON_INVOICE_TYPES,
  DEFAULT_TAX_RATES,
  INVOICE_KIND_OPTIONS,
  INVOICE_MEDIUM_OPTIONS,
  INVOICE_MODE_OPTIONS,
  applyScenarioDefaultsToItems,
  buildQuickGuide,
  buildTaxStandardInfo,
  createItem,
  decodeEntryScene,
  decodeEntrySceneDetails,
  hasRecipientContact,
  getAttachmentHint,
  getAvailableTaxRates,
  getInvoiceModeKey,
  getScenarioFieldsWithValues,
  getTypeSelectorData,
  hasSubjectMapping,
  mergeScenarioFieldsWithDefaults,
  normalizePreferences,
  patchTransportFromScenarioField
};
