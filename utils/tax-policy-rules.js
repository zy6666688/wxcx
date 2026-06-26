'use strict';

const TAX_POLICY_VERSION = 'cn-vat-2026-01';

const SOURCE_URLS = {
  vatLaw: 'https://shanghai.chinatax.gov.cn/zcfw/zcfgk/zzs/202412/t474694.html',
  smallScale2023: 'https://fgk.chinatax.gov.cn/zcfgk/c102416/c5210457/content.html',
  transition2026: 'https://fgk.chinatax.gov.cn/zcfgk/c102416/c5247434/content.html',
  construction: 'https://www.chinatax.gov.cn/chinatax/n810356/n3010387/c5241869/content.html',
  realEstateLease: 'https://jiangsu.chinatax.gov.cn/art/2026/3/16/art_8353_1717901.html'
};

const DEFAULT_TAX_POLICY_RULES = [
  {
    id: 'small-scale-real-estate-lease-2026',
    version: TAX_POLICY_VERSION,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    taxpayerType: 'small_scale',
    taxMethod: 'simple',
    businessScenario: 'real_estate_lease',
    defaultTaxRate: '3%',
    allowedTaxRates: ['3%'],
    requiresIssuerConfirmation: true,
    reason: '2026-01-01 起小规模（除自然人）出租不动产按 3% 征收率',
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.realEstateLease],
    sortOrder: 10
  },
  {
    id: 'small-scale-one-percent-2026-2027',
    version: TAX_POLICY_VERSION,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2027-12-31',
    taxpayerType: 'small_scale',
    taxMethod: 'simple',
    businessScenario: '*',
    defaultTaxRate: '1%',
    allowedTaxRates: ['1%'],
    requiresIssuerConfirmation: false,
    reason: '2026-01-01 至 2027-12-31 小规模适用 3% 征收率项目减按 1%',
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.smallScale2023, SOURCE_URLS.transition2026],
    sortOrder: 20
  },
  {
    id: 'small-scale-three-percent',
    version: TAX_POLICY_VERSION,
    effectiveStart: '2028-01-01',
    effectiveEnd: '2099-12-31',
    taxpayerType: 'small_scale',
    taxMethod: 'simple',
    businessScenario: '*',
    defaultTaxRate: '3%',
    allowedTaxRates: ['3%'],
    requiresIssuerConfirmation: false,
    reason: '小规模纳税人简易计税按 3% 征收率',
    sources: [SOURCE_URLS.vatLaw],
    sortOrder: 30
  },
  {
    id: 'general-simple-real-estate-housing',
    version: TAX_POLICY_VERSION,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    taxpayerType: 'general',
    taxMethod: 'simple',
    businessScenario: 'real_estate_lease',
    leaseTypePattern: '住房',
    defaultTaxRate: '1.5%',
    allowedTaxRates: ['1.5%'],
    requiresIssuerConfirmation: true,
    reason: '出租住房特殊征收率',
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.realEstateLease],
    sortOrder: 40
  },
  {
    id: 'general-simple-real-estate-lease',
    version: TAX_POLICY_VERSION,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    taxpayerType: 'general',
    taxMethod: 'simple',
    businessScenario: 'real_estate_lease',
    defaultTaxRate: '5%',
    allowedTaxRates: ['5%'],
    requiresIssuerConfirmation: true,
    reason: '不动产租赁简易计税按 5%',
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.realEstateLease],
    sortOrder: 50
  },
  {
    id: 'general-simple-three-percent',
    version: TAX_POLICY_VERSION,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    taxpayerType: 'general',
    taxMethod: 'simple',
    businessScenario: '*',
    defaultTaxRate: '3%',
    allowedTaxRates: ['3%'],
    requiresIssuerConfirmation: true,
    reason: '一般纳税人适用简易计税项目按 3% 征收率',
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.construction],
    sortOrder: 60
  },
  {
    id: 'general-building-transport-lease-nine-percent',
    version: TAX_POLICY_VERSION,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    taxpayerType: 'general',
    taxMethod: 'general',
    businessScenario: 'construction,cargo_transport,real_estate_lease',
    defaultTaxRate: '9%',
    allowedTaxRates: ['9%'],
    requiresIssuerConfirmation: false,
    reason: '一般纳税人建筑、交通运输、不动产租赁等适用 9%',
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.construction],
    sortOrder: 70
  },
  {
    id: 'general-goods-thirteen-percent',
    version: TAX_POLICY_VERSION,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    taxpayerType: 'general',
    taxMethod: 'general',
    businessScenario: '*',
    itemNamePattern: '货物|商品|办公用品|设备|材料|有形动产租赁',
    defaultTaxRate: '13%',
    allowedTaxRates: ['13%'],
    requiresIssuerConfirmation: false,
    reason: '一般纳税人销售货物、加工修理修配、有形动产租赁等适用 13%',
    sources: [SOURCE_URLS.vatLaw],
    sortOrder: 80
  },
  {
    id: 'general-services-six-percent',
    version: TAX_POLICY_VERSION,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    taxpayerType: 'general',
    taxMethod: 'general',
    businessScenario: '*',
    defaultTaxRate: '6%',
    allowedTaxRates: ['6%'],
    requiresIssuerConfirmation: false,
    reason: '一般纳税人销售服务、无形资产默认适用 6%',
    sources: [SOURCE_URLS.vatLaw],
    sortOrder: 90
  }
];

function normalizeTaxPolicyRule(rule = {}, index = 0) {
  return {
    id: String(rule.id || `tax-policy-${index + 1}`).trim(),
    version: String(rule.version || TAX_POLICY_VERSION).trim(),
    effectiveStart: String(rule.effectiveStart || '2000-01-01').trim(),
    effectiveEnd: String(rule.effectiveEnd || '2099-12-31').trim(),
    taxpayerType: String(rule.taxpayerType || '*').trim(),
    taxMethod: String(rule.taxMethod || '*').trim(),
    industryScope: String(rule.industryScope || '*').trim(),
    regionScope: String(rule.regionScope || '*').trim(),
    businessScenario: String(rule.businessScenario || '*').trim(),
    itemNamePattern: String(rule.itemNamePattern || '').trim(),
    leaseTypePattern: String(rule.leaseTypePattern || '').trim(),
    defaultTaxRate: String(rule.defaultTaxRate || '').trim(),
    allowedTaxRates: Array.isArray(rule.allowedTaxRates) && rule.allowedTaxRates.length
      ? rule.allowedTaxRates.map((item) => String(item || '').trim()).filter(Boolean)
      : [String(rule.defaultTaxRate || '').trim()].filter(Boolean),
    requiresIssuerConfirmation: Boolean(rule.requiresIssuerConfirmation),
    reason: String(rule.reason || '').trim(),
    sources: Array.isArray(rule.sources) ? rule.sources.map((item) => String(item || '').trim()).filter(Boolean) : [],
    sortOrder: Number.isFinite(Number(rule.sortOrder)) ? Number(rule.sortOrder) : index + 1,
    enabled: rule.enabled !== false
  };
}

function normalizeTaxPolicyRules(rules = DEFAULT_TAX_POLICY_RULES) {
  const source = Array.isArray(rules) && rules.length ? rules : DEFAULT_TAX_POLICY_RULES;
  return source
    .map(normalizeTaxPolicyRule)
    .filter((rule) => rule.defaultTaxRate)
    .sort((left, right) => left.sortOrder - right.sortOrder);
}

module.exports = {
  DEFAULT_TAX_POLICY_RULES,
  SOURCE_URLS,
  TAX_POLICY_VERSION,
  normalizeTaxPolicyRule,
  normalizeTaxPolicyRules
};
