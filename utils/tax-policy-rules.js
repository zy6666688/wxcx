'use strict';

const TAX_POLICY_VERSION = 'cn-vat-2026-02';

const SOURCE_URLS = {
  latestVatRateTable2026: 'https://fgk.chinatax.gov.cn/zcfgk/c100016/c5248161/content.html',
  vatLaw: 'https://shanghai.chinatax.gov.cn/zcfw/zcfgk/zzs/202412/t474694.html',
  vatImplementation2026: 'https://fgk.chinatax.gov.cn/zcfgk/c100010/c5246349/content.html',
  taxableScope2026: 'https://fgk.chinatax.gov.cn/zcfgk/c102416/c5247431/content.html',
  invoiceClassification2017: 'https://fgk.chinatax.gov.cn/zcfgk/c100012/c5194763/content.html',
  classificationRename2026: 'https://guangxi.chinatax.gov.cn/nsfw/nszx/rdwd/202606/t20260625_434980.html',
  smallScale2023: 'https://fgk.chinatax.gov.cn/zcfgk/c102416/c5210457/content.html',
  transition2026: 'https://fgk.chinatax.gov.cn/zcfgk/c102416/c5247434/content.html',
  construction: 'https://www.chinatax.gov.cn/chinatax/n810356/n3010387/c5241869/content.html',
  realEstateLease: 'https://jiangsu.chinatax.gov.cn/art/2026/3/16/art_8353_1717901.html',
  agricultural: 'https://shanghai.chinatax.gov.cn/zcfw/rdwd/202112/t461368.html',
  usedVehicle: 'https://fgk.chinatax.gov.cn/zcfgk/c102416/c5202228/content.html'
};

const OFFICIAL_TAX_POLICY_SOURCES = {
  latest_vat_rate_table_2026: {
    id: 'latest_vat_rate_table_2026',
    title: '2026最新增值税税率表',
    issuer: '税务总局新媒体',
    url: SOURCE_URLS.latestVatRateTable2026,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    verifiedAt: '2026-07-08'
  },
  cn_vat_law_2026: {
    id: 'cn_vat_law_2026',
    title: '中华人民共和国增值税法',
    issuer: '全国人大常委会',
    url: SOURCE_URLS.vatLaw,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    verifiedAt: '2026-07-08'
  },
  cn_vat_implementation_2026: {
    id: 'cn_vat_implementation_2026',
    title: '中华人民共和国增值税法实施条例',
    issuer: '国务院',
    url: SOURCE_URLS.vatImplementation2026,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    verifiedAt: '2026-07-08'
  },
  cn_vat_taxable_scope_2026: {
    id: 'cn_vat_taxable_scope_2026',
    title: '增值税征税具体范围有关事项公告',
    issuer: '财政部、税务总局',
    url: SOURCE_URLS.taxableScope2026,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    verifiedAt: '2026-07-08'
  },
  cn_invoice_classification_2017: {
    id: 'cn_invoice_classification_2017',
    title: '增值税发票管理若干事项公告',
    issuer: '国家税务总局',
    url: SOURCE_URLS.invoiceClassification2017,
    effectiveStart: '2018-01-01',
    effectiveEnd: '2099-12-31',
    verifiedAt: '2026-07-08'
  },
  cn_tax_classification_rename_2026: {
    id: 'cn_tax_classification_rename_2026',
    title: '现代服务、生活服务合并为生产生活服务的税收分类编码答复',
    issuer: '国家税务总局广西壮族自治区税务局',
    url: SOURCE_URLS.classificationRename2026,
    effectiveStart: '2026-06-25',
    effectiveEnd: '2099-12-31',
    verifiedAt: '2026-07-08'
  },
  cn_small_scale_2023: {
    id: 'cn_small_scale_2023',
    title: '小规模纳税人减按1%征收率政策',
    issuer: '财政部、税务总局',
    url: SOURCE_URLS.smallScale2023,
    effectiveStart: '2023-01-01',
    effectiveEnd: '2027-12-31',
    verifiedAt: '2026-07-08'
  },
  cn_vat_transition_2026: {
    id: 'cn_vat_transition_2026',
    title: '增值税法施行后增值税优惠政策衔接事项公告',
    issuer: '财政部、税务总局',
    url: SOURCE_URLS.transition2026,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2027-12-31',
    verifiedAt: '2026-07-08'
  },
  cn_construction_vat: {
    id: 'cn_construction_vat',
    title: '建筑服务增值税政策口径',
    issuer: '国家税务总局',
    url: SOURCE_URLS.construction,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    verifiedAt: '2026-07-08'
  },
  js_real_estate_lease_vat_2026: {
    id: 'js_real_estate_lease_vat_2026',
    title: '不动产经营租赁增值税政策口径',
    issuer: '国家税务总局江苏省税务局',
    url: SOURCE_URLS.realEstateLease,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    verifiedAt: '2026-07-08'
  },
  sh_agricultural_vat: {
    id: 'sh_agricultural_vat',
    title: '自产农产品免征增值税口径',
    issuer: '国家税务总局上海市税务局',
    url: SOURCE_URLS.agricultural,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    verifiedAt: '2026-07-08'
  },
  cn_used_vehicle_vat: {
    id: 'cn_used_vehicle_vat',
    title: '二手车经销减按0.5%征收率政策',
    issuer: '财政部、税务总局',
    url: SOURCE_URLS.usedVehicle,
    effectiveStart: '2020-05-01',
    effectiveEnd: '2027-12-31',
    verifiedAt: '2026-07-08'
  }
};

const SOURCE_ID_BY_URL = Object.fromEntries(
  Object.values(OFFICIAL_TAX_POLICY_SOURCES).map((source) => [source.url, source.id])
);

const COMMON_SOURCE_IDS = ['latest_vat_rate_table_2026', 'cn_vat_law_2026', 'cn_vat_implementation_2026'];

function sourceIdsFor(urls = []) {
  return Array.from(new Set([
    ...COMMON_SOURCE_IDS,
    ...urls.map((url) => SOURCE_ID_BY_URL[url]).filter(Boolean)
  ]));
}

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
    verificationStatus: 'conflict',
    conflictMessage: '已按江苏税务 2026 年 2 月热点问答更正为 3%；内部税务负责人书面复核尚未提交，禁止生产放行。',
    reason: '企业小规模纳税人（除自然人）出租不动产，自 2026-01-01 起征收率为 3%',
    sourceIds: sourceIdsFor([SOURCE_URLS.realEstateLease]),
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.vatImplementation2026, SOURCE_URLS.realEstateLease],
    sortOrder: 10
  },
  {
    id: 'small-scale-real-estate-sale-2026',
    version: TAX_POLICY_VERSION,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    taxpayerType: 'small_scale',
    taxMethod: 'simple',
    businessScenario: 'real_estate_sale',
    defaultTaxRate: '5%',
    allowedTaxRates: ['5%', '3%'],
    requiresIssuerConfirmation: true,
    reason: '小规模销售不动产、转让土地使用权等不适用 3% 减按 1% 的普通口径，需按项目确认 5%/3%',
    sourceIds: sourceIdsFor([SOURCE_URLS.transition2026]),
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.vatImplementation2026, SOURCE_URLS.transition2026],
    sortOrder: 11
  },
  {
    id: 'small-scale-used-vehicle-2026',
    version: TAX_POLICY_VERSION,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2027-12-31',
    taxpayerType: 'small_scale',
    taxMethod: 'simple',
    businessScenario: 'used_vehicle',
    defaultTaxRate: '0.5%',
    allowedTaxRates: ['0.5%', '2%', '3%'],
    requiresIssuerConfirmation: true,
    reason: '从事二手车经销的纳税人销售其收购的二手车，按简易办法依 3% 征收率减按 0.5%',
    sourceIds: sourceIdsFor([SOURCE_URLS.usedVehicle, SOURCE_URLS.transition2026]),
    sources: [SOURCE_URLS.usedVehicle, SOURCE_URLS.transition2026],
    sortOrder: 12
  },
  {
    id: 'small-scale-self-produced-agricultural-exempt',
    version: TAX_POLICY_VERSION,
    effectiveStart: '2026-01-01',
    effectiveEnd: '2099-12-31',
    taxpayerType: 'small_scale',
    taxMethod: 'simple',
    businessScenario: 'agricultural_purchase,self_produced_agricultural_sale',
    defaultTaxRate: '0%',
    allowedTaxRates: ['0%', '1%', '3%'],
    requiresIssuerConfirmation: true,
    reason: '农业生产者销售自产农产品免征增值税；外购、加工后销售等不属于免税范围时按小规模征收率确认',
    sourceIds: sourceIdsFor([SOURCE_URLS.agricultural, SOURCE_URLS.transition2026]),
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.vatImplementation2026, SOURCE_URLS.agricultural],
    sortOrder: 13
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
    sourceIds: sourceIdsFor([SOURCE_URLS.smallScale2023, SOURCE_URLS.transition2026]),
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.vatImplementation2026, SOURCE_URLS.smallScale2023, SOURCE_URLS.transition2026],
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
    sourceIds: sourceIdsFor([]),
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.vatImplementation2026],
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
    sourceIds: sourceIdsFor([SOURCE_URLS.realEstateLease]),
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.vatImplementation2026, SOURCE_URLS.realEstateLease],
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
    sourceIds: sourceIdsFor([SOURCE_URLS.realEstateLease]),
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.vatImplementation2026, SOURCE_URLS.realEstateLease],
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
    sourceIds: sourceIdsFor([SOURCE_URLS.construction]),
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.vatImplementation2026, SOURCE_URLS.construction],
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
    sourceIds: sourceIdsFor([SOURCE_URLS.taxableScope2026, SOURCE_URLS.construction]),
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.vatImplementation2026, SOURCE_URLS.taxableScope2026, SOURCE_URLS.construction],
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
    itemNamePattern: '货物|商品|办公用品|设备|材料|成品油|汽油|柴油|有形动产租赁',
    defaultTaxRate: '13%',
    allowedTaxRates: ['13%'],
    requiresIssuerConfirmation: false,
    reason: '一般纳税人销售货物、加工修理修配、有形动产租赁等适用 13%',
    sourceIds: sourceIdsFor([SOURCE_URLS.taxableScope2026]),
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.vatImplementation2026, SOURCE_URLS.taxableScope2026],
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
    reason: '一般纳税人销售生产生活服务、金融服务、无形资产等默认适用 6%',
    sourceIds: sourceIdsFor([SOURCE_URLS.taxableScope2026, SOURCE_URLS.invoiceClassification2017, SOURCE_URLS.classificationRename2026]),
    sources: [SOURCE_URLS.vatLaw, SOURCE_URLS.vatImplementation2026, SOURCE_URLS.taxableScope2026, SOURCE_URLS.classificationRename2026],
    sortOrder: 90
  }
];

function normalizeTaxPolicyRule(rule = {}, index = 0) {
  const sourceIds = Array.isArray(rule.sourceIds) && rule.sourceIds.length
    ? rule.sourceIds.map((item) => String(item || '').trim()).filter(Boolean)
    : Array.from(new Set((Array.isArray(rule.sources) ? rule.sources : [])
      .map((url) => SOURCE_ID_BY_URL[url])
      .filter(Boolean)));
  const sourceDetails = sourceIds
    .map((id) => OFFICIAL_TAX_POLICY_SOURCES[id])
    .filter(Boolean);
  const urls = sourceDetails.map((source) => source.url);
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
    reviewRequired: rule.reviewRequired !== undefined
      ? Boolean(rule.reviewRequired)
      : Boolean(rule.requiresIssuerConfirmation),
    verificationStatus: String(rule.verificationStatus || 'verified').trim(),
    conflictMessage: String(rule.conflictMessage || '').trim(),
    reason: String(rule.reason || '').trim(),
    sourceIds,
    sourceDetails,
    sources: urls.length ? urls : (Array.isArray(rule.sources) ? rule.sources.map((item) => String(item || '').trim()).filter(Boolean) : []),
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
  OFFICIAL_TAX_POLICY_SOURCES,
  SOURCE_URLS,
  TAX_POLICY_VERSION,
  normalizeTaxPolicyRule,
  normalizeTaxPolicyRules
};
