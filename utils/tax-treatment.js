'use strict';

const TAX_TREATMENTS = {
  normal: {
    code: 'normal',
    label: '正常征税',
    reason: '按适用税率正常计税',
    sourceIds: ['cn_vat_law_2026'],
    reviewRequired: false
  },
  exempt: {
    code: 'exempt',
    label: '免税',
    reason: '免税适用条件需会计复核',
    sourceIds: ['cn_vat_law_2026', 'cn_vat_transition_2026'],
    reviewRequired: true
  },
  non_taxable: {
    code: 'non_taxable',
    label: '不征税',
    reason: '不征税收入口径需会计复核',
    sourceIds: ['cn_vat_law_2026'],
    reviewRequired: true
  },
  zero_rate: {
    code: 'zero_rate',
    label: '零税率',
    reason: '零税率适用条件需会计复核',
    sourceIds: ['cn_vat_law_2026'],
    reviewRequired: true
  },
  differential_taxation: {
    code: 'differential_taxation',
    label: '差额征税',
    reason: '差额征税扣除口径需会计复核',
    sourceIds: ['cn_vat_law_2026'],
    reviewRequired: true
  },
  simple_tax: {
    code: 'simple_tax',
    label: '简易计税',
    reason: '简易计税适用条件需会计复核',
    sourceIds: ['cn_vat_law_2026', 'cn_vat_transition_2026'],
    reviewRequired: true
  },
  small_scale_reduced: {
    code: 'small_scale_reduced',
    label: '小规模减按',
    reason: '小规模减按政策口径留痕',
    sourceIds: ['cn_vat_transition_2026'],
    reviewRequired: false
  }
};

function text(value) {
  return String(value || '').trim();
}

function normalizeTaxTreatmentCode(value) {
  const raw = text(value).toLowerCase();
  if (!raw) return '';
  if (TAX_TREATMENTS[raw]) return raw;
  if (['免税', '免征', 'tax_exempt'].includes(raw)) return 'exempt';
  if (['不征税', 'non-taxable', 'not_taxable'].includes(raw)) return 'non_taxable';
  if (['零税率', '0税率', 'zero-rate', 'zero'].includes(raw)) return 'zero_rate';
  if (['差额', '差额征税', 'differential'].includes(raw)) return 'differential_taxation';
  if (['简易', '简易计税', 'simple'].includes(raw)) return 'simple_tax';
  if (['小规模减按', '小规模1%', 'small_scale_1'].includes(raw)) return 'small_scale_reduced';
  return 'normal';
}

function includesAny(value, patterns) {
  const source = text(value);
  return patterns.some((pattern) => pattern.test(source));
}

function inferTaxTreatmentCode(input = {}) {
  const item = input.item || input;
  const policy = input.policy || {};
  const businessScenario = text(input.businessScenario || policy.businessScenario || item.businessScenario);
  const businessTag = text(input.businessTag || item.businessTag);
  const taxMethod = text(input.taxMethod || policy.taxMethod || item.taxMethod);
  const sellerTaxpayerType = text(input.sellerTaxpayerType || policy.sellerTaxpayerType);
  const taxRate = text(item.taxRate || policy.defaultTaxRate);
  const haystack = [
    item.name,
    item.taxClassificationName,
    item.remark,
    businessScenario,
    businessTag,
    JSON.stringify(input.scenarioFields || item.scenarioFields || {})
  ].join(' ');

  if (businessScenario === 'differential_taxation' || includesAny(haystack, [/差额征税/, /差额扣除/])) {
    return 'differential_taxation';
  }
  if (includesAny(haystack, [/不征税/])) return 'non_taxable';
  if (includesAny(haystack, [/免税/, /医疗免税/, /技术转让免税/, /跨境免税/])) return 'exempt';
  if (taxRate === '0%' && ['agricultural_purchase', 'self_produced_agricultural_sale'].includes(businessScenario)) return 'exempt';
  if (includesAny(haystack, [/零税率/, /跨境零税率/])) return 'zero_rate';
  if (taxMethod === 'simple' || includesAny(haystack, [/简易计税/, /清包工/, /甲供工程/, /老项目/, /分包扣除/])) {
    if (sellerTaxpayerType === 'small_scale' && taxRate === '1%') return 'small_scale_reduced';
    return 'simple_tax';
  }
  if (sellerTaxpayerType === 'small_scale' && taxRate === '1%') return 'small_scale_reduced';
  return 'normal';
}

function normalizeSourceIds(value, fallback = []) {
  if (Array.isArray(value)) return value.map(text).filter(Boolean);
  return text(value).split(/[,，、\s]+/).map(text).filter(Boolean).concat(fallback).filter(Boolean);
}

function buildTaxTreatment(input = {}) {
  const explicitCode = normalizeTaxTreatmentCode(input.taxTreatmentCode || input.taxTreatment || input.taxTreatmentLabel);
  const code = explicitCode || inferTaxTreatmentCode(input);
  const definition = TAX_TREATMENTS[code] || TAX_TREATMENTS.normal;
  const reviewRequired = input.taxTreatmentReviewRequired === undefined
    ? definition.reviewRequired
    : Boolean(input.taxTreatmentReviewRequired);
  return {
    taxTreatmentCode: definition.code,
    taxTreatmentLabel: text(input.taxTreatmentLabel) || definition.label,
    taxTreatmentReason: text(input.taxTreatmentReason) || definition.reason,
    taxTreatmentSourceIds: normalizeSourceIds(input.taxTreatmentSourceIds, definition.sourceIds),
    taxTreatmentReviewRequired: reviewRequired
  };
}

function applyTaxTreatmentToItem(item = {}, context = {}) {
  return {
    ...item,
    ...buildTaxTreatment({
      ...context,
      ...item,
      item,
      policy: context.policy
    })
  };
}

module.exports = {
  TAX_TREATMENTS,
  applyTaxTreatmentToItem,
  buildTaxTreatment,
  inferTaxTreatmentCode,
  normalizeTaxTreatmentCode
};
