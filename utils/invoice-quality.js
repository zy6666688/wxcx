/**
 * 发票质量检查工具
 * 包含税号格式校验、金额合理性检查、票据类型感知校验
 *
 * 票据类型相关判断现已统一从 invoice-types-config.js 读取
 */

'use strict';

const { getTypeConfig } = require('./invoice-types-config');
const {
  SUPPORTED_TAX_RATE_LIST,
  SUPPORTED_TAX_RATES,
  normalizeTaxRates,
  parseTaxRate
} = require('./tax-rate');

const TAX_NUMBER_PATTERN = /^[0-9A-HJ-NPQRTUWXY]{15,20}$/i;
const MAX_INVOICE_AMOUNT = 100000000;
const MAX_ITEM_COUNT = 100;

function text(value) {
  return String(value || '').trim();
}

function decimalPlaces(value) {
  const normalized = String(value == null ? '' : value).trim();
  const match = normalized.match(/\.(\d+)$/);
  return match ? match[1].length : 0;
}

function unique(messages) {
  return [...new Set(messages)];
}

/**
 * 判断是否为可抵扣票据（专用类）
 * @param {string} invoiceType
 * @returns {boolean}
 */
function isDeductible(invoiceType) {
  const config = getTypeConfig(invoiceType);
  return config ? config.canDeduct : false;
}

/**
 * 获取票据类型分组
 * @param {string} invoiceType
 * @returns {string}
 */
function getTypeGroup(invoiceType) {
  const config = getTypeConfig(invoiceType);
  return config ? config.group : 'electronic';
}

/**
 * 主质量检查函数
 * @param {Object} input - { seller, buyer, items, invoiceType, totalAmount, totalWithoutTax, totalTax, checkSeller }
 * @returns {Object} { errors, warnings, passed, summary }
 */
function auditInvoice(input) {
  const seller = input.seller || {};
  const buyer = input.buyer || {};
  const items = Array.isArray(input.items) ? input.items : [];
  const invoiceType = text(input.invoiceType || buyer.invoiceType);
  const typeConfig = getTypeConfig(invoiceType);
  const typeGroup = getTypeGroup(invoiceType);
  const isDed = isDeductible(invoiceType);

  const errors = [];
  const warnings = [];

  // ── 销售方校验 ────────────────────────────────────────────────────
  if (input.checkSeller !== false) {
    if (!text(seller.companyName)) errors.push('缺少销售方企业全称');
    if (!TAX_NUMBER_PATTERN.test(text(seller.taxNumber))) {
      errors.push('销售方统一社会信用代码格式不正确');
    }
  }

  // ── 购买方校验 ────────────────────────────────────────────────────
  if (!text(buyer.companyName || buyer.buyerName)) errors.push('缺少购买方企业全称');

  const buyerTaxNumber = text(buyer.taxNumber || buyer.buyerTaxNumber).toUpperCase();
  const sellerTaxNumber = text(seller.taxNumber).toUpperCase();
  const isCompany = buyer.headerType !== 'personal';
  if (isCompany && !TAX_NUMBER_PATTERN.test(buyerTaxNumber)) {
    errors.push('购买方统一社会信用代码格式不正确');
  }
  if (buyerTaxNumber && sellerTaxNumber && buyerTaxNumber === sellerTaxNumber) {
    errors.push('购买方与销售方统一社会信用代码不能相同');
  }

  // ── 商品明细校验 ─────────────────────────────────────────────────
  if (!items.length) errors.push('至少需要一条商品或服务明细');
  if (items.length > MAX_ITEM_COUNT) errors.push(`单张发票明细不能超过 ${MAX_ITEM_COUNT} 条`);

  const allowedRates = normalizeTaxRates(typeConfig ? typeConfig.taxRates : SUPPORTED_TAX_RATE_LIST);
  const allowedRateSet = new Set(allowedRates);

  items.forEach((item, index) => {
    const label = `第 ${index + 1} 条明细`;
    const quantity = Number(item.quantity);
    const unitPrice = Number(item.unitPrice);
    const rateInfo = parseTaxRate(item.taxRate);
    const rate = rateInfo.normalized || text(item.taxRate);

    if (!text(item.name)) errors.push(`${label}缺少商品或服务名称`);
    if (!text(item.unit)) errors.push(`${label}缺少单位`);
    if (!Number.isFinite(quantity) || quantity <= 0) errors.push(`${label}数量必须大于 0`);
    if (!Number.isFinite(unitPrice) || unitPrice <= 0) errors.push(`${label}单价必须大于 0`);

    if (!rateInfo.valid) {
      errors.push(`${label}${rateInfo.message}`);
    } else if (!allowedRateSet.has(rate)) {
      errors.push(`${label}税率 ${rate} 不在 ${typeConfig?.categoryName || '当前票据类型'} 支持范围内`);
    }
    if (decimalPlaces(item.quantity) > 6) errors.push(`${label}数量最多保留 6 位小数`);
    if (decimalPlaces(item.unitPrice) > 8) errors.push(`${label}单价最多保留 8 位小数`);
    if (quantity * unitPrice > MAX_INVOICE_AMOUNT) errors.push(`${label}金额异常大，请核对数量和单价`);
    if (text(item.name) && !text(item.name).startsWith('*')) {
      warnings.push(`${label}商品名称未包含税收分类简称，请确认开票系统可识别`);
    }
    if (!text(item.taxClassificationCode) || !text(item.taxClassificationName)) {
      errors.push(`${label}缺少明确的官方税收分类编码或分类名称`);
    } else if (item.taxClassificationAmbiguous === true || item.mappingAmbiguous === true) {
      errors.push(`${label}税收分类存在歧义，必须由开票员确认唯一分类后再提交`);
    }
    if (!text(item.accountSubjectCode) || !text(item.accountSubjectName)) {
      warnings.push(`${label}未维护可选会计科目映射；不阻断开票，记账时再补充`);
    }
  });

  // ── 金额汇总校验 ─────────────────────────────────────────────────
  const totalAmount = Number(input.totalAmount);
  const totalWithoutTax = Number(input.totalWithoutTax);
  const totalTax = Number(input.totalTax);
  if (![totalAmount, totalWithoutTax, totalTax].every(Number.isFinite)) {
    errors.push('价税金额计算结果异常');
  } else {
    if (totalAmount <= 0) errors.push('价税合计必须大于 0');
    if (totalAmount > MAX_INVOICE_AMOUNT) errors.push('价税合计异常大，请核对开票金额');
    if (Math.abs(totalWithoutTax + totalTax - totalAmount) > 0.01) {
      errors.push('不含税金额、税额与价税合计不一致');
    }
  }

  // ── 票据类型感知校验 ─────────────────────────────────────────────
  const buyerAddress = text(buyer.address || buyer.buyerAddress);
  const buyerPhone = text(buyer.phone || buyer.buyerPhone);
  const buyerBankName = text(buyer.bankName || buyer.buyerBankName);
  const buyerBankAccount = text(buyer.bankAccount || buyer.buyerBankAccount);

  // 可抵扣票据（专用类）需要完整的地址电话银行信息
  if (isDed) {
    if (!buyerAddress || !buyerPhone) warnings.push('专用发票购买方地址或电话不完整');
    if (!buyerBankName || !buyerBankAccount) {
      warnings.push('专用发票购买方开户行或账号不完整');
    }
    if (input.checkSeller !== false) {
      if (!text(seller.address) || !text(seller.phone)) warnings.push('销售方地址或电话不完整');
      if (!text(seller.bankName) || !text(seller.bankAccount)) warnings.push('销售方开户行或账号不完整');
    }
  } else {
    // 非专用类，只警告
    if (isCompany && !buyerAddress) warnings.push('购买方注册地址未填写，请确认对方是否要求');
    if (input.checkSeller !== false) {
      if (!text(seller.address) || !text(seller.phone)) warnings.push('销售方地址或电话不完整');
      if (!text(seller.bankName) || !text(seller.bankAccount)) warnings.push('销售方开户行或账号不完整');
    }
  }

  // ── 特殊票据类型专项校验 ─────────────────────────────────────────
  const special = input.special || {};

  if (typeGroup === 'vehicle') {
    if (invoiceType === '机动车销售统一发票' || invoiceType === '数电票（机动车）') {
      if (!special.vehicleModel) warnings.push('机动车发票建议填写车辆型号');
      if (!special.vin) warnings.push('机动车发票建议填写车架号/VIN');
    }
    if (invoiceType === '二手车销售统一发票') {
      if (!special.vin) warnings.push('二手车发票建议填写车架号/VIN');
    }
  }

  if (typeGroup === 'toll') {
    if (!input.transport?.vehicleNumber && !input.transport?.vehicleType) {
      warnings.push('通行费发票建议填写运输工具信息');
    }
  }

  if (typeGroup === 'rail' || typeGroup === 'air') {
    if (!special.passengerName) warnings.push('旅客运输票据建议填写乘客姓名');
  }

  if (text(buyer.remark).length > 200) warnings.push('备注超过 200 字，正式开票时可能被截断');

  return {
    errors: unique(errors),
    warnings: unique(warnings),
    passed: errors.length === 0,
    summary: errors.length
      ? `${errors.length} 项必须修改`
      : warnings.length
        ? `${warnings.length} 项需要人工核对`
        : '关键字段和金额检查通过'
  };
}

module.exports = {
  auditInvoice,
  isDeductible,
  getTypeGroup,
  MAX_INVOICE_AMOUNT,
  MAX_ITEM_COUNT,
  SUPPORTED_TAX_RATE_LIST,
  SUPPORTED_TAX_RATES,
  TAX_NUMBER_PATTERN
};
