'use strict';

const {
  invoiceFieldCatalog,
  specialScenarioRegistry,
  taxStandardSources,
  validateTaxStandardConfig
} = require('./tax-standard-config');
const {
  DEFAULT_TAX_POLICY_RULES,
  SOURCE_URLS,
  TAX_POLICY_VERSION,
  normalizeTaxPolicyRules
} = require('./tax-policy-rules');
const { normalizeTaxRate } = require('./tax-rate');
const { resolveTaxPolicy } = require('./tax-policy');

const COMPLIANCE_RULE_VERSION = 'cn-js-suzhou-invoice-2026-01';
const SEVERITIES = new Set(['blocking', 'accountant_review', 'warning', 'info']);

const officialSources = {
  ...taxStandardSources,
  cn_vat_transition_2026: {
    id: 'cn_vat_transition_2026',
    title: '增值税法施行后继续实施有关优惠政策的公告',
    issuer: '财政部、税务总局',
    sourceType: 'policy',
    url: SOURCE_URLS.transition2026,
    effectiveDate: '2026-01-01'
  },
  cn_vat_implementation_2026: {
    id: 'cn_vat_implementation_2026',
    title: '中华人民共和国增值税法实施条例',
    issuer: '国务院',
    sourceType: 'regulation',
    url: SOURCE_URLS.vatImplementation2026,
    effectiveDate: '2026-01-01'
  },
  cn_vat_taxable_scope_2026: {
    id: 'cn_vat_taxable_scope_2026',
    title: '增值税征税具体范围有关事项公告',
    issuer: '财政部、税务总局',
    sourceType: 'policy',
    url: SOURCE_URLS.taxableScope2026,
    effectiveDate: '2026-01-01'
  },
  cn_tax_classification_rename_2026: {
    id: 'cn_tax_classification_rename_2026',
    title: '现代服务、生活服务合并为生产生活服务的税收分类编码答复',
    issuer: '国家税务总局广西壮族自治区税务局',
    sourceType: 'operation',
    url: SOURCE_URLS.classificationRename2026,
    effectiveDate: '2026-06-25'
  },
  cn_vat_law_2026: {
    id: 'cn_vat_law_2026',
    title: '中华人民共和国增值税法',
    issuer: '全国人大常委会',
    sourceType: 'law',
    url: SOURCE_URLS.vatLaw,
    effectiveDate: '2026-01-01'
  },
  js_vat_transition_2026: {
    id: 'js_vat_transition_2026',
    title: '江苏省税务局增值税法施行后优惠政策本地公开来源',
    issuer: '国家税务总局江苏省税务局',
    sourceType: 'policy',
    url: 'https://jiangsu.chinatax.gov.cn/art/2026/1/30/art_23636_12061.html',
    effectiveDate: '2026-01-01'
  },
  js_vat_law_local_2026: {
    id: 'js_vat_law_local_2026',
    title: '江苏省税务局增值税法及实施口径本地公开来源',
    issuer: '国家税务总局江苏省税务局',
    sourceType: 'policy',
    url: 'https://jiangsu.chinatax.gov.cn/art/2025/12/25/art_23636_11621.html',
    effectiveDate: '2026-01-01'
  }
};

function hasValue(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string' && value.trim() === '') return false;
  if (Array.isArray(value) && value.length === 0) return false;
  return true;
}

function getNested(input, path) {
  return String(path || '')
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean)
    .reduce((value, key) => (value == null ? undefined : value[key]), input);
}

function firstValue(input, paths = []) {
  for (const path of paths) {
    const value = getNested(input, path);
    if (hasValue(value)) return value;
  }
  return undefined;
}

function fieldPathsFor(fieldKey) {
  const aliases = {
    'buyer.companyName': ['buyer.companyName', 'form.companyName', 'companyName'],
    'buyer.taxNumber': ['buyer.taxNumber', 'form.taxNumber', 'taxNumber'],
    'item.name': ['items.0.name', 'item.0.name'],
    'item.amount': ['items.0.amount', 'items.0.amountWithTax', 'totalAmount'],
    transportVehicleType: ['scenarioFields.transportVehicleType', 'transport.vehicleType', 'transport.type'],
    transportVehicleNumber: ['scenarioFields.transportVehicleNumber', 'transport.vehicleNumber', 'transport.vehicleNo'],
    departurePlace: ['scenarioFields.departurePlace', 'transport.departure', 'transport.departurePlace'],
    arrivalPlace: ['scenarioFields.arrivalPlace', 'transport.destination', 'transport.arrivalPlace'],
    cargoName: ['scenarioFields.cargoName', 'transport.cargoName'],
    noVehicleCarrierFlag: ['scenarioFields.noVehicleCarrierFlag', 'transport.noVehicleCarrierFlag'],
    actualCarrierName: ['scenarioFields.actualCarrierName', 'transport.actualCarrierName'],
    waybillNo: ['scenarioFields.waybillNo', 'transport.waybillNo']
  };
  return aliases[fieldKey] || [
    `scenarioFields.${fieldKey}`,
    `special.${fieldKey}`,
    `transport.${fieldKey}`,
    fieldKey
  ];
}

function valueForField(input, fieldKey) {
  return firstValue(input, fieldPathsFor(fieldKey));
}

function sourceTokens(value) {
  return (Array.isArray(value) ? value : String(value || '').split(/[,，;；]/))
    .map((item) => String(item || '').trim())
    .filter(Boolean);
}

function normalizeRule(rule = {}, index = 0) {
  return {
    id: String(rule.id || `compliance-rule-${index + 1}`).trim(),
    version: String(rule.version || COMPLIANCE_RULE_VERSION).trim(),
    category: String(rule.category || 'invoice_field').trim(),
    label: String(rule.label || rule.id || '').trim(),
    severity: String(rule.severity || 'warning').trim(),
    invoiceTypes: Array.isArray(rule.invoiceTypes) ? rule.invoiceTypes.map(String) : [],
    businessScenarios: Array.isArray(rule.businessScenarios) ? rule.businessScenarios.map(String) : [],
    businessTags: Array.isArray(rule.businessTags) ? rule.businessTags.map(String) : [],
    fieldKeys: Array.isArray(rule.fieldKeys) ? rule.fieldKeys.map(String) : [],
    sourceIds: Array.isArray(rule.sourceIds) ? rule.sourceIds.map(String) : [],
    effectiveStart: String(rule.effectiveStart || '2000-01-01').trim(),
    effectiveEnd: String(rule.effectiveEnd || '2099-12-31').trim(),
    reviewedBy: String(rule.reviewedBy || 'system-seed').trim(),
    lastReviewedAt: String(rule.lastReviewedAt || '2026-06-28').trim(),
    status: String(rule.status || 'active').trim(),
    message: String(rule.message || '').trim()
  };
}

function buildDefaultComplianceRules() {
  const rules = [
    {
      id: 'digital-invoice-face-basic-fields',
      category: 'invoice_field',
      label: '数电票基础票面字段',
      severity: 'info',
      invoiceTypes: ['数电票（专用）', '数电票（普通）', '数电票（通行费）', '数电票（机动车）', '增值税电子专用发票', '增值税电子普通发票'],
      fieldKeys: ['buyer.companyName', 'buyer.taxNumber', 'item.name', 'item.amount'],
      sourceIds: ['sat_digital_invoice_2024_11'],
      message: '数电票应具备购买方、项目和金额等基础票面信息'
    },
    {
      id: 'traditional-vat-special-buyer-bank-fields',
      category: 'invoice_field',
      label: '传统增值税专用发票购买方地址电话和银行信息',
      severity: 'blocking',
      invoiceTypes: ['增值税专用发票'],
      fieldKeys: ['buyer.address', 'buyer.phone', 'buyer.bankName', 'buyer.bankAccount'],
      sourceIds: ['sat_digital_invoice_2024_11'],
      message: '传统增值税专用发票仍按专票资料完整性阻断'
    },
    {
      id: 'digital-special-buyer-bank-fields-review',
      category: 'invoice_field',
      label: '数电/电子专票购买方地址电话和银行信息复核',
      severity: 'warning',
      invoiceTypes: ['数电票（专用）', '增值税电子专用发票'],
      fieldKeys: ['buyer.address', 'buyer.phone', 'buyer.bankName', 'buyer.bankAccount'],
      sourceIds: ['sat_digital_invoice_2024_11'],
      message: '数电/电子专票不按传统纸质专票强制阻断，缺失时仅提示会计复核'
    },
    {
      id: 'tax-policy-source-present',
      category: 'tax_rate',
      label: '税率政策来源留痕',
      severity: 'accountant_review',
      fieldKeys: ['taxPolicyVersion', 'taxPolicySource'],
      sourceIds: ['cn_vat_law_2026', 'cn_vat_implementation_2026', 'cn_vat_taxable_scope_2026', 'cn_vat_transition_2026', 'cn_tax_classification_rename_2026'],
      message: '税率应保留政策版本和来源，真实提交前由会计复核'
    },
    {
      id: 'tax-classification-mapping-required',
      category: 'tax_classification',
      label: '官方税收分类编码完整性',
      severity: 'blocking',
      fieldKeys: ['items.0.taxClassificationCode', 'items.0.taxClassificationName'],
      sourceIds: ['sat_digital_invoice_2024_11'],
      message: '税收分类编码、分类名称缺失或存在歧义时必须阻断真实开票'
    },
    {
      id: 'account-subject-mapping-review',
      category: 'account_subject',
      label: '可选会计科目映射',
      severity: 'accountant_review',
      fieldKeys: ['items.0.accountSubjectCode'],
      sourceIds: ['sat_digital_invoice_2024_11'],
      message: '会计科目只用于后续记账映射，缺失不得阻断开票'
    }
  ];

  Object.values(specialScenarioRegistry).forEach((scenario) => {
    if (scenario.status !== 'active') return;
    const fieldKeys = Array.from(new Set([
      ...(scenario.bossRequiredFields || []),
      ...(scenario.issuerConfirmFields || [])
    ]));
    if (!fieldKeys.length && !(scenario.requiredEvidence || []).length) return;
    rules.push({
      id: `scenario-${scenario.key}`,
      category: 'evidence',
      label: `${scenario.label}合规资料`,
      severity: scenario.requiresIssuerConfirmation || scenario.riskLevel === 'high'
        ? 'accountant_review'
        : 'warning',
      businessScenarios: [scenario.key],
      businessTags: [scenario.businessTag].filter(Boolean),
      fieldKeys,
      sourceIds: scenario.sourceIds,
      message: `${scenario.label}需核对专属字段和附件证据`
    });
  });

  return rules.map(normalizeRule);
}

function defaultComplianceCatalog() {
  validateTaxStandardConfig();
  return {
    version: COMPLIANCE_RULE_VERSION,
    sources: officialSources,
    taxPolicyRules: normalizeTaxPolicyRules(DEFAULT_TAX_POLICY_RULES),
    rules: buildDefaultComplianceRules(),
    updatedAt: '',
    updatedBy: ''
  };
}

function normalizeComplianceCatalog(input = {}) {
  const fallback = defaultComplianceCatalog();
  const source = input && typeof input === 'object' ? input : {};
  return {
    version: String(source.version || fallback.version).trim(),
    sources: source.sources && typeof source.sources === 'object' ? source.sources : fallback.sources,
    taxPolicyRules: normalizeTaxPolicyRules(source.taxPolicyRules || source.taxPolicies || fallback.taxPolicyRules),
    rules: (Array.isArray(source.rules) && source.rules.length ? source.rules : fallback.rules).map(normalizeRule),
    updatedAt: String(source.updatedAt || '').trim(),
    updatedBy: String(source.updatedBy || '').trim()
  };
}

function validateComplianceCatalog(input = {}) {
  const catalog = normalizeComplianceCatalog(input);
  const errors = [];
  catalog.rules.forEach((rule) => {
    if (!rule.id) errors.push('规则缺少 ID');
    if (!SEVERITIES.has(rule.severity)) errors.push(`${rule.id} 严重级别非法`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rule.effectiveStart) || !/^\d{4}-\d{2}-\d{2}$/.test(rule.effectiveEnd)) {
      errors.push(`${rule.id} 缺少有效期`);
    }
    if (rule.effectiveStart > rule.effectiveEnd) errors.push(`${rule.id} 有效期结束早于开始`);
    if (!rule.sourceIds.length) errors.push(`${rule.id} 缺少官方来源`);
    rule.sourceIds.forEach((sourceId) => {
      if (!catalog.sources[sourceId]) errors.push(`${rule.id} 引用了未知来源 ${sourceId}`);
    });
    rule.fieldKeys.forEach((fieldKey) => {
      const knownField = invoiceFieldCatalog[fieldKey]
        || fieldKey.startsWith('buyer.')
        || fieldKey.startsWith('items.')
        || ['taxPolicyVersion', 'taxPolicySource'].includes(fieldKey);
      if (!knownField) errors.push(`${rule.id} 引用了未知字段 ${fieldKey}`);
    });
  });
  return { ok: errors.length === 0, errors, catalog };
}

function appliesTo(rule, input = {}) {
  const invoiceType = String(input.invoiceType || input.form?.invoiceType || '');
  const businessScenario = String(input.businessScenario || '');
  const businessTag = String(input.businessTag || '');
  if (rule.invoiceTypes.length && !rule.invoiceTypes.includes(invoiceType)) return false;
  if (rule.businessScenarios.length && !rule.businessScenarios.includes(businessScenario)) return false;
  if (rule.businessTags.length && !rule.businessTags.includes(businessTag)) return false;
  return true;
}

function evaluateCompliance(input = {}, catalogInput) {
  const catalog = normalizeComplianceCatalog(catalogInput);
  const checks = [];
  catalog.rules
    .filter((rule) => rule.status === 'active' && appliesTo(rule, input))
    .forEach((rule) => {
      const missingFields = rule.fieldKeys.filter((fieldKey) => !hasValue(valueForField(input, fieldKey)));
      const status = missingFields.length ? 'missing' : 'passed';
      checks.push({
        ruleId: rule.id,
        category: rule.category,
        label: rule.label,
        status,
        severity: rule.severity,
        message: missingFields.length
          ? `${rule.message || rule.label}：缺少 ${missingFields.map((fieldKey) => invoiceFieldCatalog[fieldKey]?.label || fieldKey).join('、')}`
          : rule.message || rule.label,
        fieldPaths: missingFields,
        sourceIds: rule.sourceIds,
        sources: rule.sourceIds.map((sourceId) => catalog.sources[sourceId]).filter(Boolean)
      });
    });
  checks.push(...evaluateTaxPolicyConsistency(input, catalog));
  checks.push(...evaluateMappingReview(input, catalog));
  checks.push(...evaluateTaxTreatmentReview(input, catalog));
  const failed = checks.filter((check) => check.status !== 'passed');
  const blockingCount = failed.filter((check) => check.severity === 'blocking').length;
  const accountantReviewCount = failed.filter((check) => check.severity === 'accountant_review').length;
  const warningCount = failed.filter((check) => check.severity === 'warning').length;
  return {
    ruleVersion: catalog.version,
    checks,
    blockingCount,
    warningCount,
    accountantReviewCount,
    canProceedToAutomation: blockingCount === 0,
    canProceedToRealSubmit: blockingCount === 0 && accountantReviewCount === 0
  };
}

function hasRiskKeyword(input = {}) {
  const text = [
    input.businessScenario,
    input.businessTag,
    input.taxMethod,
    JSON.stringify(input.scenarioFields || {}),
    ...(Array.isArray(input.items) ? input.items.map((item) => [
      item.name,
      item.taxClassificationName,
      item.taxTreatmentLabel,
      item.taxTreatmentReason
    ].join(' ')) : [])
  ].join(' ');
  return /简易计税|清包工|甲供工程|老项目|分包扣除|不动产租赁|农产品|医疗免税|技术转让免税|差额征税|混合销售|兼营|跨境零税率|跨境免税|零税率|免税|不征税/.test(text);
}

function evaluateTaxTreatmentReview(input = {}, catalog) {
  const items = Array.isArray(input.items) ? input.items : [];
  const reviewPaths = [];
  const sourceIds = new Set(['cn_vat_law_2026']);
  items.forEach((item = {}, index) => {
    const code = String(item.taxTreatmentCode || '').trim();
    const needsReview = Boolean(item.taxTreatmentReviewRequired)
      || ['exempt', 'non_taxable', 'zero_rate', 'differential_taxation', 'simple_tax'].includes(code);
    if (!needsReview) return;
    reviewPaths.push(`items.${index}.taxTreatmentCode`);
    (item.taxTreatmentSourceIds || []).forEach((sourceId) => sourceIds.add(sourceId));
  });
  if (!reviewPaths.length && hasRiskKeyword(input)) {
    reviewPaths.push('businessScenario');
  }
  return [{
    ruleId: 'tax-treatment-accountant-review',
    category: 'tax_rate',
    label: '税务状态适用条件复核',
    status: reviewPaths.length ? 'review_required' : 'passed',
    severity: 'accountant_review',
    message: reviewPaths.length
      ? '免税、不征税、零税率、差额征税、简易计税及相关高风险场景需会计复核；老板只确认业务事实。'
      : '税务状态未触发专项复核。',
    fieldPaths: reviewPaths,
    sourceIds: Array.from(sourceIds),
    sources: Array.from(sourceIds).map((sourceId) => catalog.sources[sourceId]).filter(Boolean)
  }];
}

function evaluateTaxPolicyConsistency(input = {}, catalog) {
  const policy = resolveTaxPolicy({
    sellerTaxpayerType: input.sellerTaxpayerType,
    taxMethod: input.taxMethod,
    businessScenario: input.businessScenario,
    invoiceKind: input.invoiceKind,
    date: input.createdAt || input.invoiceDate || new Date(),
    leaseType: input.scenarioFields && input.scenarioFields.leaseType,
    sellerIndustry: input.sellerIndustry || input.seller?.industry,
    taxRegion: input.taxRegion || input.seller?.taxRegion || input.seller?.address,
    itemName: input.items && input.items[0] && input.items[0].name,
    policyRules: catalog.taxPolicyRules
  });
  const expectedRate = normalizeTaxRate(policy.defaultTaxRate);
  const actualRates = (Array.isArray(input.items) ? input.items : [])
    .map((item, index) => ({ index, taxRate: normalizeTaxRate(item.taxRate) }))
    .filter((item) => item.taxRate);
  const mismatchedRates = actualRates.filter((item) => item.taxRate !== expectedRate);
  const actualVersion = String(input.taxPolicyVersion || '').trim();
  const expectedSources = sourceTokens(policy.source);
  const actualSources = sourceTokens(input.taxPolicySource);
  const missingSources = expectedSources.filter((source) => (
    !actualSources.some((actual) => actual.includes(source) || source.includes(actual))
  ));
  const overrideReason = String(input.taxRateOverrideReason || '').trim();
  const policyConflict = policy.verificationStatus === 'conflict';
  const failed = policyConflict
    || mismatchedRates.length
    || (actualVersion && actualVersion !== policy.version)
    || (actualSources.length && missingSources.length)
    || overrideReason;
  return [{
    ruleId: 'tax-policy-consistency',
    category: 'tax_rate',
    label: '税率政策命中一致性',
    status: failed ? 'review_required' : 'passed',
    severity: 'accountant_review',
    message: failed
      ? (policyConflict ? policy.conflictMessage : `税率/政策来源需会计复核：系统命中 ${expectedRate || '未命中'}，规则 ${policy.ruleId || policy.version}`)
      : `税率政策已按 ${policy.ruleId || policy.version} 命中`,
    fieldPaths: [
      ...mismatchedRates.map((item) => `items.${item.index}.taxRate`),
      ...(actualVersion && actualVersion !== policy.version ? ['taxPolicyVersion'] : []),
      ...(actualSources.length && missingSources.length ? ['taxPolicySource'] : []),
      ...(overrideReason ? ['taxRateOverrideReason'] : []),
      ...(policyConflict ? ['taxPolicyVerificationStatus'] : [])
    ],
    sourceIds: ['cn_vat_law_2026', 'cn_vat_transition_2026'],
    sources: ['cn_vat_law_2026', 'cn_vat_transition_2026'].map((sourceId) => catalog.sources[sourceId]).filter(Boolean),
    policy: {
      ruleId: policy.ruleId,
      expectedTaxRate: expectedRate,
      expectedVersion: policy.version,
      expectedSources,
      verificationStatus: policy.verificationStatus,
      actualRates,
      actualVersion,
      actualSources
    }
  }];
}

function evaluateMappingReview(input = {}, catalog) {
  const items = Array.isArray(input.items) ? input.items : [];
  const missingClassification = [];
  const missingSubject = [];
  const lowConfidence = [];
  items.forEach((item = {}, index) => {
    if (!hasValue(item.taxClassificationCode)) missingClassification.push(`items.${index}.taxClassificationCode`);
    if (!hasValue(item.accountSubjectCode)) missingSubject.push(`items.${index}.accountSubjectCode`);
    if (Number(item.mappingConfidence || 0) > 0 && Number(item.mappingConfidence || 0) < 0.7) {
      lowConfidence.push(`items.${index}.mappingConfidence`);
    }
  });
  const fieldPaths = [...missingClassification, ...missingSubject, ...lowConfidence];
  return [{
    ruleId: 'tax-classification-account-subject-review',
    category: 'account_subject',
    label: '税收分类编码和会计科目快照',
    status: fieldPaths.length ? 'review_required' : 'passed',
    severity: 'accountant_review',
    message: fieldPaths.length
      ? '税收分类编码、会计科目或低置信度匹配需会计复核'
      : '税收分类编码和会计科目已具备复核快照',
    fieldPaths,
    sourceIds: ['sat_digital_invoice_2024_11'],
    sources: [catalog.sources.sat_digital_invoice_2024_11].filter(Boolean)
  }];
}

function buildScenarioCoverage() {
  return Object.values(specialScenarioRegistry).map((scenario) => {
    const fieldCount = new Set([
      ...(scenario.fieldKeys || []),
      ...(scenario.bossRequiredFields || []),
      ...(scenario.issuerConfirmFields || [])
    ]).size;
    const evidenceCount = (scenario.requiredEvidence || []).length;
    const state = scenario.status === 'reserved'
      ? 'reserved'
      : (fieldCount || evidenceCount ? 'ready' : 'manual_required');
    return {
      key: scenario.key,
      label: scenario.label,
      status: scenario.status,
      riskLevel: scenario.riskLevel || 'low',
      businessTag: scenario.businessTag || '',
      coverageState: state,
      fieldCount,
      bossRequiredFieldCount: (scenario.bossRequiredFields || []).length,
      issuerConfirmFieldCount: (scenario.issuerConfirmFields || []).length,
      evidenceCount,
      sourceIds: scenario.sourceIds || [],
      message: state === 'ready'
        ? '已有字段或证据规则'
        : (state === 'reserved' ? '预留场景，暂不自动化' : '缺少字段和证据规则，需人工处理')
    };
  });
}

module.exports = {
  COMPLIANCE_RULE_VERSION,
  buildScenarioCoverage,
  buildDefaultComplianceRules,
  defaultComplianceCatalog,
  evaluateCompliance,
  normalizeComplianceCatalog,
  validateComplianceCatalog
};
