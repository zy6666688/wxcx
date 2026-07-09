/**
 * 发票预览数据构建服务
 * 根据票据类型和表单数据，自动生成预览所需的数据结构和样式配置
 *
 * 票据类型现已统一从 invoice-types-config.js 读取
 */

'use strict';

const {
  getBusinessTagConfig,
  getBusinessTags,
  getTypeLayout,
  getTypeConfig,
  getTypeTemplate
} = require('../utils/invoice-types-config');
const { calculateInvoice, normalizePriceMode, priceModeToIncludeTax } = require('../utils/invoice-calculator');
const { moneyToChinese } = require('../utils/money-uppercase');
const { auditInvoice } = require('../utils/invoice-quality');

// ── 辅助函数 ─────────────────────────────────────────────────────────────────

function generatePreviewCode() {
  return Array.from({ length: 8 }, () => String(Math.floor(Math.random() * 10))).join('');
}

function generatePreviewInvoiceCode() {
  return Array.from({ length: 10 }, () => String(Math.floor(Math.random() * 10))).join('');
}

function generatePreviewInvoiceNumber(invoiceType) {
  const template = getTypeTemplate(invoiceType);
  const length = ['digital', 'electronic'].includes(template) ? 20 : 8;
  return Array.from({ length }, () => String(Math.floor(Math.random() * 10))).join('');
}

function generateFakePassword() {
  return Array.from({ length: 24 }, (_, i) =>
    i % 5 === 4 ? ' ' : String.fromCharCode(65 + Math.floor(Math.random() * 26))
  ).join('');
}

function formatDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}年${m}月${d}日`;
}

// ── 特殊票据类型预览数据构建 ────────────────────────────────────────────────

/**
 * 构建特殊票据类型的专属预览字段
 * @param {string} invoiceType - 票据类型
 * @param {Object} form - 表单数据
 * @returns {Object} 特殊字段数据
 */
function buildSpecialFields(invoiceType, form) {
  const special = form.special || {};
  const typeConfig = getTypeConfig(invoiceType);
  if (!typeConfig) return {};
  return (typeConfig.specialFields || []).reduce((result, key) => {
    result[key] = special[key] || '';
    return result;
  }, {});
}

/**
 * 获取特殊票据类型的显示标题
 * @param {string} invoiceType
 * @returns {string}
 */
function getSpecialDisplayTitle(invoiceType) {
  const titles = {
    '数电票（专用）': '电子发票（增值税专用发票）',
    '数电票（普通）': '电子发票（普通发票）',
    '增值税电子专用发票': '电子发票（增值税专用发票）',
    '增值税电子普通发票': '电子发票（普通发票）',
    '火车票': '铁路旅客运输票',
    '航空运输电子客票行程单': '航空运输电子客票行程单',
    '出租车发票': '出租汽车客票',
    '机动车销售统一发票': '机动车销售统一发票',
    '二手车销售统一发票': '二手车销售统一发票',
    '数电票（通行费）': '通行费电子发票',
    '数电票（机动车）': '数电发票（机动车）'
  };
  return titles[invoiceType] || invoiceType;
}

function resolveBusinessTag(invoiceType, value) {
  if (!getBusinessTags(invoiceType).length) return null;
  return getBusinessTagConfig(value);
}

function resolvePreviewLayout(invoiceType) {
  const layout = getTypeLayout(invoiceType);
  const isDigitalLike = ['digital', 'electronic'].includes(layout.template);
  if (isDigitalLike && /专用/.test(invoiceType)) {
    return {
      ...layout,
      titleColor: '#9b0a0a',
      borderColor: '#9b0a0a',
      icon: 'red'
    };
  }
  return layout;
}

// ── 主构建函数 ─────────────────────────────────────────────────────────────────

/**
 * 生成预览数据
 * @param {Object} form - 表单数据
 * @param {Array} items - 商品明细
 * @param {Object} sellerProfile - 销售方信息
 * @param {Object} transport - 运输信息
 * @param {boolean} includeTax - 是否含税
 * @returns {Object} { preview, layout, quality }
 */
function buildPreviewData(form, items, sellerProfile, transport, includeTax) {
  // 1. 计算金额
  const priceMode = normalizePriceMode(form.priceMode, includeTax !== false);
  const calculation = calculateInvoice(items || [], priceMode);

  // 2. 获取版式配置（现在支持所有票据类型）
  const invoiceType = form.invoiceType || '增值税电子普通发票';
  const layout = resolvePreviewLayout(invoiceType);
  const typeConfig = getTypeConfig(invoiceType);
  const businessTag = resolveBusinessTag(invoiceType, form.businessTag);
  const isTaxIncluded = priceModeToIncludeTax(priceMode);

  // 3. 构建预览对象
  const preview = {
    // 版式标识
    layout: layout,
    layoutTemplate: getTypeTemplate(invoiceType),

    // 票据基本信息
    invoiceType: invoiceType,
    entryCode: form.entryCode || '',
    customerId: form.customerId || '',
    invoiceMedium: form.invoiceMedium || '',
    invoiceKind: form.invoiceKind || '',
    businessScenario: form.businessScenario || 'normal',
    scenarioFields: form.scenarioFields || {},
    recipientEmail: form.recipientEmail || '',
    recipientPhone: form.recipientPhone || '',
    sourceScene: form.sourceScene || '',
    sellerTaxpayerType: form.sellerTaxpayerType || sellerProfile.taxpayerType || 'general',
    taxMethod: form.taxMethod || sellerProfile.taxMethod || '',
    taxPolicyVersion: form.taxPolicyVersion || '',
    taxPolicySource: form.taxPolicySource || '',
    taxRateLocked: form.taxRateLocked === true,
    taxRateOverrideReason: form.taxRateOverrideReason || '',
    includeTax: isTaxIncluded,
    priceMode,
    priceModeLabel: isTaxIncluded ? '含税单价录入' : '不含税单价录入',
    enteredUnitPriceLabel: isTaxIncluded ? '含税单价' : '不含税单价',
    enteredAmountLabel: isTaxIncluded ? '含税金额' : '不含税金额',
    invoiceDisplayTitle: getSpecialDisplayTitle(invoiceType),
    businessTag: businessTag ? businessTag.key : '',
    businessTagLabel: businessTag ? businessTag.label : '',
    categoryName: typeConfig ? typeConfig.categoryName : '',
    canDeduct: typeConfig ? typeConfig.canDeduct : false,
    invoiceCode: '不可用',
    invoiceNumber: '不可用',
    invoiceDate: form.invoiceDate || formatDate(new Date()),
    collectionNumber: '不可用',
    downloadCount: form.downloadCount || '1',
    printCount: form.printCount || '0',

    // 购买方信息
    buyer: {
      companyName: form.companyName || '',
      taxNumber: (form.headerType === 'company' || !form.headerType)
        ? (form.taxNumber || '个人')
        : '个人',
      address: form.address || '',
      phone: form.phone || '',
      bankName: form.bankName || '',
      bankAccount: form.bankAccount || '',
      remark: form.remark || '',
      headerType: form.headerType || 'company',
    },

    // 销售方信息
    seller: {
      companyName: sellerProfile.companyName || '',
      taxNumber: sellerProfile.taxNumber || '',
      address: sellerProfile.address || '',
      phone: sellerProfile.phone || '',
      bankName: sellerProfile.bankName || '',
      bankAccount: sellerProfile.bankAccount || '',
      taxRegion: sellerProfile.taxRegion || '',
      regionKey: sellerProfile.regionKey || '',
    },
    regionKey: form.regionKey || sellerProfile.regionKey || sellerProfile.taxRegion || '',
    sellerVerification: sellerProfile.sellerVerification || {},
    watermarkText: sellerProfile.sellerVerification?.status === 'pending'
      ? '主体未核验 · 样票 · 非正式发票 · 不可查验'
      : '样票 · 非正式发票 · 不可查验',

    // 商品明细
    items: (calculation.items || []).map(item => ({
      id: item.id || `item-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      name: item.name || '',
      specification: item.specification || '',
      unit: item.unit || '',
      quantity: item.quantity || '',
      unitPrice: item.unitPrice || '',
      enteredUnitPrice: item.enteredUnitPrice || item.unitPrice || '',
      enteredAmount: item.enteredAmount || item.amount || '0.00',
      standardUnitPrice: item.standardUnitPrice || item.unitPrice || '',
      amountWithoutTax: item.amountWithoutTax || '0.00',
      taxRate: item.taxRate || '',
      taxAmount: item.taxAmount || '0.00',
      taxClassificationCode: item.taxClassificationCode || '',
      taxClassificationName: item.taxClassificationName || '',
      taxClassificationAmbiguous: item.taxClassificationAmbiguous === true,
      mappingAmbiguous: item.mappingAmbiguous === true,
      accountSubjectCode: item.accountSubjectCode || '',
      accountSubjectName: item.accountSubjectName || '',
      amount: item.amount || '0.00',
      amountWithTax: item.amountWithTax || item.amount || '0.00',
      priceMode: item.priceMode || priceMode
    })),

    // 合计
    totalWithoutTax: calculation.amountWithoutTax || '0.00',
    totalTax: calculation.taxAmount || '0.00',
    totalAmount: calculation.amountWithTax || '0.00',
    totalEnteredAmount: isTaxIncluded ? calculation.amountWithTax : calculation.amountWithoutTax,
    totalUppercase: moneyToChinese(calculation.amountWithTax || '0'),

    // 运输信息
    transport: {
      vehicleType: transport && transport.vehicleType ? transport.vehicleType : '',
      vehicleNumber: transport && transport.vehicleNumber ? transport.vehicleNumber : '',
      departure: transport && transport.departure ? transport.departure : '',
      destination: transport && transport.destination ? transport.destination : '',
      cargoName: transport && transport.cargoName ? transport.cargoName : '',
    },

    // 特殊票据类型专属字段
    special: buildSpecialFields(invoiceType, form),

    // 开票人信息（演示用）
    payee: sellerProfile.payee || '收款人',
    reviewer: sellerProfile.reviewer || '复核',
    drawer: sellerProfile.drawer || '开票人',

    // 密码区（专用类发票）
    password1: layout.showPasswordArea ? generateFakePassword() : '',
    password2: layout.showPasswordArea ? generateFakePassword() : '',
    password3: layout.showPasswordArea ? generateFakePassword() : '',
    password4: layout.showPasswordArea ? generateFakePassword() : '',
  };

  // 4. 附加信息
  preview.itemCount = preview.items.length;
  preview.hasTransportInfo = !!(
    preview.transport.vehicleType || preview.transport.vehicleNumber ||
    preview.transport.departure || preview.transport.destination ||
    preview.transport.cargoName ||
    preview.scenarioFields.transportVehicleType || preview.scenarioFields.transportVehicleNumber ||
    preview.scenarioFields.departurePlace || preview.scenarioFields.arrivalPlace ||
    preview.scenarioFields.cargoName
  );
  preview.hasSpecialInfo = !!(
    Object.values(preview.special).some(v => v && String(v).trim() !== '')
  );

  // 5. 质量检查
  const quality = auditInvoice({
    seller: preview.seller,
    buyer: preview.buyer,
    items: preview.items,
    invoiceType: preview.invoiceType,
    totalAmount: preview.totalAmount,
    totalWithoutTax: preview.totalWithoutTax,
    totalTax: preview.totalTax,
    checkSeller: true,
    special: preview.special,
    transport: preview.transport
  });

  return { preview, layout, quality };
}

/**
 * 验证预览数据是否完整（用于防呆）
 * @returns {Object} { errors, warnings, valid }
 */
function validatePreview(preview) {
  const errors = [];
  const warnings = [];

  if (!preview.buyer.companyName) errors.push('购买方名称未填写');
  if (!preview.items.length || !preview.items[0].name) errors.push('商品明细未填写');
  if (!preview.totalAmount || parseFloat(preview.totalAmount) <= 0) errors.push('金额合计为 0');

  // 税号格式检查（仅企业抬头）
  if (preview.buyer.headerType === 'company' || preview.buyer.headerType === undefined) {
    if (!preview.buyer.taxNumber || preview.buyer.taxNumber === '个人') {
      errors.push('购买方税号未填写');
    } else if (!/^[0-9A-HJ-NPQRTUWXY]{15,20}$/i.test(preview.buyer.taxNumber)) {
      warnings.push('购买方税号格式异常，请核对');
    }
  }

  // 特殊票据类型字段检查
  const typeConfig = getTypeConfig(preview.invoiceType);
  if (typeConfig && typeConfig.group === 'vehicle') {
    if (!preview.special.vehicleModel) {
      warnings.push('车辆型号未填写（机动车发票建议填写）');
    }
  }

  return {
    errors,
    warnings,
    valid: errors.length === 0
  };
}

module.exports = {
  buildPreviewData,
  validatePreview,
  buildSpecialFields,
  getSpecialDisplayTitle
};
