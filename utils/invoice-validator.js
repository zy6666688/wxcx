/**
 * 发票字段三级防呆校验器
 * A 级：阻塞 — 缺失则无法生成票样
 * B 级：警告 — 缺失则显示警告，但可生成票样
 * C 级：选填 — 不阻塞
 *
 * 票据类型相关校验现已统一从 invoice-types-config.js 读取
 */

'use strict';

const { TAX_NUMBER_PATTERN } = require('./invoice-quality');
const {
  getSpecialFieldDefinitions,
  getTypeConfig
} = require('./invoice-types-config');
const {
  SUPPORTED_TAX_RATE_LIST,
  normalizeTaxRates,
  parseTaxRate
} = require('./tax-rate');
const { evaluateCompliance } = require('./compliance-rules');

// ── 字段级别配置（基础通用字段）───────────────────────────────────────────────

/**
 * A 级必填字段 — 缺失则阻塞生成票样
 * key: 点号分隔的嵌套路径
 * label: 用户看到的字段中文名
 * condition: 生效条件，null 表示始终检查
 */
const BLOCKING_FIELDS = [
  { key: 'invoiceType', label: '票据类型', condition: null },
  { key: 'companyName', label: '购买方名称', condition: null },
  { key: 'taxNumber', label: '购买方纳税人识别号', condition: 'headerType==="company"' },
  { key: 'items.length', label: '至少一项商品明细', condition: null, validator: 'hasValidItem' },
  { key: 'item[0].name', label: '第 1 项商品名称', condition: 'hasItems', validator: 'itemField' },
  { key: 'item[0].unit', label: '第 1 项单位', condition: 'hasItems', validator: 'itemField' },
  { key: 'item[0].quantity', label: '第 1 项数量', condition: 'hasItems', validator: 'itemField' },
  { key: 'item[0].unitPrice', label: '第 1 项单价', condition: 'hasItems', validator: 'itemField' },
  { key: 'item[0].taxRate', label: '第 1 项税率', condition: 'hasItems', validator: 'itemField' },
];

/**
 * B 级警告字段 — 缺失则显示警告，不阻塞
 */
const WARNING_FIELDS = [
  { key: 'buyer.taxNumber', label: '购买方税号格式', condition: 'headerType==="company"', check: 'format' },
  { key: 'buyer.address', label: '购买方注册地址', condition: 'headerType==="company"' },
  { key: 'buyer.phone', label: '购买方电话', condition: 'headerType==="company"' },
  { key: 'buyer.bankName', label: '购买方开户银行', condition: 'headerType==="company"' },
  { key: 'buyer.bankAccount', label: '购买方银行账号', condition: 'headerType==="company"' },
  { key: 'seller.address', label: '销售方注册地址', condition: null },
  { key: 'seller.phone', label: '销售方电话', condition: null },
  { key: 'seller.bankName', label: '销售方开户银行', condition: null },
  { key: 'seller.bankAccount', label: '销售方银行账号', condition: null },
  { key: 'remark', label: '备注', condition: null, level: 'C' },
];

// ── 票据类型特殊字段配置 ─────────────────────────────────────────────────────

/**
 * 各票据类型的额外必填/警告字段配置
 * 这些字段由 invoice-types-config.js 的 requiredExtraFields 和 specialFields 驱动
 */
const TYPE_SPECIFIC_FIELDS = {
  // ── 机动车销售统一发票 ──────────────────────────────
  '机动车销售统一发票': {
    level: 'B',
    fields: [
      { key: 'special.vehiclePlateNumber', label: '车牌号', condition: null },
      { key: 'special.vehicleModel', label: '车辆型号', condition: null },
      { key: 'special.vin', label: '车架号/VIN', condition: null },
    ]
  },
  // ── 火车票 ───────────────────────────────────────
  '火车票': {
    level: 'B',
    fields: [
      { key: 'special.passengerName', label: '乘客姓名', condition: null },
      { key: 'special.trainNumber', label: '车次', condition: null },
      { key: 'special.departureStation', label: '出发站', condition: null },
      { key: 'special.arrivalStation', label: '到达站', condition: null },
    ]
  },
  // ── 航空行程单 ────────────────────────────────────
  '航空运输电子客票行程单': {
    level: 'B',
    fields: [
      { key: 'special.passengerName', label: '乘客姓名', condition: null },
      { key: 'special.flightNumber', label: '航班号', condition: null },
      { key: 'special.departureAirport', label: '出发机场', condition: null },
      { key: 'special.arrivalAirport', label: '到达机场', condition: null },
    ]
  },
  // ── 出租车发票 ────────────────────────────────────
  '出租车发票': {
    level: 'B',
    fields: [
      { key: 'special.taxiNumber', label: '出租车号', condition: null },
      { key: 'special.date', label: '乘车日期', condition: null },
    ]
  }
};

// ── 辅助函数 ─────────────────────────────────────────────────────────────────

function getNested(obj, path) {
  if (!path) return undefined;
  return path.replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function hasValue(val) {
  if (val === null || val === undefined) return false;
  if (typeof val === 'string' && val.trim() === '') return false;
  if (Array.isArray(val) && val.length === 0) return false;
  return true;
}

function hasValidItem(items) {
  if (!items || items.length === 0) return false;
  const item = items[0];
  return hasValue(item.name) && hasValue(item.unit)
    && hasValue(item.quantity) && parseFloat(item.quantity) > 0
    && hasValue(item.unitPrice) && parseFloat(item.unitPrice) > 0
    && hasValue(item.taxRate);
}

/**
 * 根据 form 判断条件是否满足
 */
function checkCondition(condition, form, items) {
  if (!condition) return true;
  if (condition === 'always') return true;
  if (condition === 'hasItems') return items && items.length > 0;
  if (condition === 'headerType==="company"') return form.headerType === 'company';
  return true;
}

/**
 * 根据票据类型动态获取额外必填字段
 */
function getTypeSpecificFields(invoiceType) {
  const typeConfig = getTypeConfig(invoiceType);
  if (!typeConfig) return [];

  const extra = [];
  const extraRequired = typeConfig.requiredExtraFields || [];

  // 通用企业的地址/电话/银行字段，根据类型决定是否升级为 A 级
  for (const field of extraRequired) {
    extra.push({
      key: `buyer.${field}`,
      label: `购买方${fieldLabelMap[field] || field}`,
      condition: 'headerType==="company"',
      level: 'A'   // 专用类发票这些字段升为 A 级
    });
  }

  // 特殊票据类型的专属字段
  for (const field of getSpecialFieldDefinitions(invoiceType)) {
    extra.push({
      key: `special.${field.key}`,
      label: field.label,
      condition: null,
      level: field.required ? 'A' : 'B'
    });
  }

  return extra;
}

const fieldLabelMap = {
  address: '注册地址',
  phone: '注册电话',
  bankName: '开户银行',
  bankAccount: '银行账号'
};

// ── 主校验函数 ─────────────────────────────────────────────────────────────────

/**
 * 校验发票表单
 * @param {Object} form - 表单数据
 * @param {Array} items - 商品明细
 * @param {Object} sellerProfile - 销售方信息
 * @returns {Object} { blocking, warnings, canSubmit }
 */
function validateInvoiceFields(form, items, sellerProfile) {
  const blocking = [];
  const warnings = [];
  const blockingKeys = [];
  const warningKeys = [];

  // 1. 动态生成当前票据类型的额外字段
  const dynamicExtraFields = getTypeSpecificFields(form.invoiceType).map(f => ({ ...f }));
  const captureOnly = getTypeConfig(form.invoiceType)?.category === 'transport';

  // 2. 合并所有字段配置
  const allFields = [
    ...BLOCKING_FIELDS.filter((field) => !captureOnly || field.key === 'invoiceType').map(f => ({ ...f, level: 'A' })),
    ...WARNING_FIELDS.filter(() => !captureOnly).map(f => ({ ...f, level: 'B' })),
    ...dynamicExtraFields
  ];

  for (const field of allFields) {
    if (!checkCondition(field.condition, form, items)) continue;

    if (field.validator === 'hasValidItem') {
      if (!hasValidItem(items)) {
        blocking.push(field.label);
        blockingKeys.push(field.key);
      }
      continue;
    }

    if (field.validator === 'itemField') {
      const idx = parseInt(field.key.match(/\[(\d+)\]/)[1]);
      const itemField = field.key.split('.')[1];
      const value = items && items[idx] ? items[idx][itemField] : undefined;
      if (!hasValue(value)) {
        blocking.push(field.label);
        blockingKeys.push(field.key);
      }
      continue;
    }

    // 格式检查
    if (field.check === 'format') {
      const val = getNested(form, field.key) || '';
      if (field.key === 'buyer.taxNumber' && hasValue(val)) {
        if (!TAX_NUMBER_PATTERN.test(val.trim())) {
          warnings.push(`${field.label}格式不正确（应为18位统一社会信用代码）`);
          warningKeys.push(field.key);
        }
      }
      continue;
    }

    // 通用字段值检查
    let value;
    if (field.key.startsWith('item[') || field.key === 'items.length') {
      value = getNested({ items }, field.key);
    } else if (field.key.startsWith('buyer.') || field.key.startsWith('seller.')) {
      const prefix = field.key.split('.')[0];
      const subKey = field.key.replace(`${prefix}.`, '');
      const source = prefix === 'buyer' ? form : sellerProfile;
      value = getNested(source, subKey);
    } else if (field.key.startsWith('special.')) {
      // 特殊字段（如机动车、火车票等），从 form.special 中读取
      const subKey = field.key.replace('special.', '');
      value = getNested(form, `special.${subKey}`);
    } else {
      value = getNested(form, field.key);
    }

    if (!hasValue(value)) {
      if (field.level === 'A') {
        blocking.push(field.label);
        blockingKeys.push(field.key);
      } else if (field.level === 'B') {
        warnings.push(field.label);
        warningKeys.push(field.key);
      }
    }
  }

  // 销售方税号格式检查
  if (hasValue(getNested(sellerProfile, 'taxNumber'))) {
    const sn = getNested(sellerProfile, 'taxNumber').trim();
    if (!TAX_NUMBER_PATTERN.test(sn)) {
      warnings.push('销售方税号格式不正确');
      warningKeys.push('seller.taxNumber');
    }
  }

  // 金额合理性检查
  if (items && items.length > 0) {
    items.forEach((item, idx) => {
      const qty = parseFloat(item.quantity);
      const price = parseFloat(item.unitPrice);
      if (qty > 0 && price > 0 && qty * price > 100000000) {
        warnings.push(`第 ${idx + 1} 项金额异常大（超过1亿），请核对`);
        warningKeys.push(`item[${idx}].unitPrice`);
      }
    });
  }

  // 票据类型税率合法性检查
  const typeConfig = getTypeConfig(form.invoiceType);
  if (typeConfig && items && items.length > 0) {
    const allowedRates = normalizeTaxRates(typeConfig.taxRates || []);
    items.forEach((item, idx) => {
      const rateInfo = parseTaxRate(item.taxRate);
      if (item.taxRate && !rateInfo.valid) {
        blocking.push(`第 ${idx + 1} 项${rateInfo.message}`);
        blockingKeys.push(`item[${idx}].taxRate`);
      } else if (rateInfo.valid && !allowedRates.includes(rateInfo.normalized)) {
        blocking.push(`第 ${idx + 1} 项税率 ${rateInfo.normalized} 不在 ${typeConfig.categoryName} 支持范围内`);
        blockingKeys.push(`item[${idx}].taxRate`);
      }
    });
  }

  // 购买方/销售方相同性检查
  const buyerTax = getNested(form, 'taxNumber') || '';
  const sellerTax = getNested(sellerProfile, 'taxNumber') || '';
  if (hasValue(buyerTax) && hasValue(sellerTax)
    && buyerTax.trim().toUpperCase() === sellerTax.trim().toUpperCase()) {
    warnings.push('购买方与销售方税号相同，请确认是否为同一企业');
    warningKeys.push('taxNumber');
  }

  const compliance = evaluateCompliance({
    invoiceType: form.invoiceType,
    buyer: {
      companyName: form.companyName,
      taxNumber: form.taxNumber,
      address: form.address,
      phone: form.phone,
      bankName: form.bankName,
      bankAccount: form.bankAccount
    },
    seller: sellerProfile || {},
    items: items || [],
    businessScenario: form.businessScenario,
    businessTag: form.businessTag,
    scenarioFields: form.scenarioFields || {},
    special: form.special || {},
    transport: form.transport || {}
  });
  compliance.checks
    .filter((check) => check.category === 'invoice_field' && check.status !== 'passed' && check.severity !== 'info')
    .forEach((check) => {
      if (check.severity === 'blocking') {
        blocking.push(check.message);
        blockingKeys.push((check.fieldPaths && check.fieldPaths[0]) || '');
      } else {
        warnings.push(check.message);
        warningKeys.push((check.fieldPaths && check.fieldPaths[0]) || '');
      }
    });

  return {
    blocking,
    warnings,
    blockingKeys,
    warningKeys,
    canSubmit: blocking.length === 0,
    canSubmitSafely: blocking.length === 0 && warnings.length === 0,
    blockingCount: blocking.length,
    warningCount: warnings.length
  };
}

/**
 * 获取每个字段的填写状态
 * @returns {Object} { 'fieldKey': 'filled'|'empty'|'skip' }
 */
function getFieldStatus(form, items, sellerProfile) {
  const status = {};
  const dynamicExtraFields = getTypeSpecificFields(form.invoiceType);
  const captureOnly = getTypeConfig(form.invoiceType)?.category === 'transport';
  const allFields = [
    ...BLOCKING_FIELDS.filter((field) => !captureOnly || field.key === 'invoiceType'),
    ...WARNING_FIELDS.filter(() => !captureOnly),
    ...dynamicExtraFields
  ];

  for (const field of allFields) {
    if (!checkCondition(field.condition, form, items)) {
      status[field.key] = 'skip';
      continue;
    }

    if (field.validator === 'hasValidItem') {
      status[field.key] = hasValidItem(items) ? 'filled' : 'empty';
      continue;
    }

    let value;
    if (field.key.startsWith('item[')) {
      const idx = parseInt(field.key.match(/\[(\d+)\]/)[1]);
      const itemField = field.key.split('.')[1];
      value = items && items[idx] ? items[idx][itemField] : undefined;
    } else if (field.key.startsWith('buyer.') || field.key.startsWith('seller.')) {
      const prefix = field.key.split('.')[0];
      const subKey = field.key.replace(`${prefix}.`, '');
      const source = prefix === 'buyer' ? form : sellerProfile;
      value = getNested(source, subKey);
    } else if (field.key.startsWith('special.')) {
      const subKey = field.key.replace('special.', '');
      value = getNested(form, `special.${subKey}`);
    } else {
      value = getNested(form, field.key);
    }

    status[field.key] = hasValue(value) ? 'filled' : 'empty';
  }

  return status;
}

/**
 * 获取缺失字段对应的页面区域，用于滚动定位
 */
function getMissingFieldSection(validation) {
  const sectionMap = {
    companyName: 'buyer-section',
    taxNumber: 'buyer-section',
    'buyer.taxNumber': 'buyer-section',
    'buyer.address': 'more-section',
    'buyer.phone': 'more-section',
    'buyer.bankName': 'more-section',
    'buyer.bankAccount': 'more-section',
    'item[0].name': 'items-section',
    'item[0].unit': 'items-section',
    'item[0].quantity': 'items-section',
    'item[0].unitPrice': 'items-section',
    'item[0].taxRate': 'items-section',
    // 特殊字段定位
    'special.vehiclePlateNumber': 'special-section',
    'special.vehicleModel': 'special-section',
    'special.vin': 'special-section',
    'special.passengerName': 'special-section',
    'special.trainNumber': 'special-section',
    'special.departureStation': 'special-section',
    'special.arrivalStation': 'special-section',
    'special.flightNumber': 'special-section',
    'special.departureAirport': 'special-section',
    'special.arrivalAirport': 'special-section',
    'special.taxiNumber': 'special-section',
    'special.date': 'special-section',
  };

  const first = (validation.blockingKeys && validation.blockingKeys[0]) || '';
  if (first.startsWith('item[') || first === 'items.length') return 'items-section';
  if (first.startsWith('scenario.')) return 'scenario-section';
  return sectionMap[first] || 'buyer-section';
}

/**
 * 获取当前票据类型支持的所有税率
 * @param {string} invoiceType
 * @returns {string[]}
 */
function getTaxRatesForType(invoiceType) {
  const config = getTypeConfig(invoiceType);
  return normalizeTaxRates(config ? config.taxRates : SUPPORTED_TAX_RATE_LIST);
}

module.exports = {
  validateInvoiceFields,
  getFieldStatus,
  getMissingFieldSection,
  getTaxRatesForType,
  getTypeSpecificFields,
  BLOCKING_FIELDS,
  WARNING_FIELDS,
  TYPE_SPECIFIC_FIELDS
};
