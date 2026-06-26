'use strict';

const { normalizeTaxRate } = require('./tax-rate');
const { normalizeBusinessScenario } = require('./business-scenario-config');
const {
  DEFAULT_TAX_POLICY_RULES,
  SOURCE_URLS: SOURCES,
  TAX_POLICY_VERSION,
  normalizeTaxPolicyRules
} = require('./tax-policy-rules');

const SOURCE_KEYWORDS = {
  [SOURCES.vatLaw]: '\u4e2d\u534e\u4eba\u6c11\u5171\u548c\u56fd\u589e\u503c\u7a0e\u6cd5 \u7a0e\u7387 \u7b2c\u5341\u6761',
  [SOURCES.smallScale2023]: '\u5c0f\u89c4\u6a21\u7eb3\u7a0e\u4eba 3% \u51cf\u6309 1% \u653f\u7b56',
  [SOURCES.transition2026]: '2026 \u5c0f\u89c4\u6a21\u589e\u503c\u7a0e\u8fc7\u6e21\u653f\u7b56',
  [SOURCES.construction]: '\u5efa\u7b51\u670d\u52a1 \u589e\u503c\u7a0e 9% 3% \u7b80\u6613\u8ba1\u7a0e \u6e05\u5305\u5de5 \u7532\u4f9b\u5de5\u7a0b \u8001\u9879\u76ee',
  [SOURCES.realEstateLease]: '\u4e0d\u52a8\u4ea7\u7ecf\u8425\u79df\u8d41 \u589e\u503c\u7a0e \u7b80\u6613\u8ba1\u7a0e \u5f81\u6536\u7387'
};

function sourceKeyword(source) {
  const text = String(source || '').trim();
  if (!text) return '';
  if (SOURCE_KEYWORDS[text]) return SOURCE_KEYWORDS[text];
  if (/^https?:\/\//i.test(text)) {
    try {
      return new URL(text).hostname.replace(/^www\./, '');
    } catch {
      return text.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];
    }
  }
  return text;
}

function normalizeTaxpayerType(value) {
  const text = String(value || '').trim().toLowerCase();
  if (['small_scale', 'small', '小规模', '小规模纳税人'].includes(text)) return 'small_scale';
  return 'general';
}

function normalizeTaxMethod(value, taxpayerType) {
  const text = String(value || '').trim().toLowerCase();
  if (['simple', '简易', '简易计税'].includes(text)) return 'simple';
  if (['general', '一般', '一般计税'].includes(text)) return 'general';
  return normalizeTaxpayerType(taxpayerType) === 'small_scale' ? 'simple' : 'general';
}

function isWithinSmallScaleOnePercent(date = new Date()) {
  const time = new Date(date).getTime();
  return time >= Date.parse('2026-01-01T00:00:00+08:00')
    && time <= Date.parse('2027-12-31T23:59:59+08:00');
}

function dateTime(value, endOfDay = false) {
  const text = String(value || '').trim();
  const date = text ? new Date(`${text}T${endOfDay ? '23:59:59' : '00:00:00'}+08:00`) : new Date(0);
  return Number.isNaN(date.getTime()) ? 0 : date.getTime();
}

function listIncludes(value, list) {
  const items = String(list || '*')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return items.includes('*') || items.includes(value);
}

function scopeMatches(value, scope) {
  const items = String(scope || '*')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (!items.length || items.includes('*')) return true;
  const text = String(value || '').trim();
  return items.some((item) => text === item || text.includes(item) || item.includes(text));
}

function patternMatches(pattern, value) {
  if (!pattern) return true;
  try {
    return new RegExp(pattern).test(String(value || ''));
  } catch {
    return false;
  }
}

function matchesRule(rule, context) {
  const time = new Date(context.date || new Date()).getTime();
  if (time < dateTime(rule.effectiveStart) || time > dateTime(rule.effectiveEnd, true)) return false;
  if (!listIncludes(context.sellerTaxpayerType, rule.taxpayerType === '*' ? '*' : normalizeTaxpayerType(rule.taxpayerType))) return false;
  if (!listIncludes(context.taxMethod, rule.taxMethod === '*' ? '*' : normalizeTaxMethod(rule.taxMethod, context.sellerTaxpayerType))) return false;
  if (!scopeMatches(context.sellerIndustry, rule.industryScope)) return false;
  if (!scopeMatches(context.taxRegion, rule.regionScope)) return false;
  if (!listIncludes(context.businessScenario, rule.businessScenario === '*' ? '*' : rule.businessScenario
    .split(',')
    .map((item) => normalizeBusinessScenario(item))
    .join(','))) return false;
  return patternMatches(rule.itemNamePattern, context.itemName)
    && patternMatches(rule.leaseTypePattern, context.leaseType);
}

function findPolicyRule(input, context) {
  return normalizeTaxPolicyRules(input.policyRules || input.rules || DEFAULT_TAX_POLICY_RULES)
    .filter((rule) => rule.enabled !== false)
    .find((rule) => matchesRule(rule, context));
}

function resolveTaxPolicy(input = {}) {
  const sellerTaxpayerType = normalizeTaxpayerType(input.sellerTaxpayerType || input.taxpayerType);
  const businessScenario = normalizeBusinessScenario(input.businessScenario);
  const taxMethod = normalizeTaxMethod(input.taxMethod, sellerTaxpayerType);
  const leaseType = String(input.leaseType || input.scenarioFields?.leaseType || '').trim();
  const rule = findPolicyRule(input, {
    sellerTaxpayerType,
    businessScenario,
    taxMethod,
    leaseType,
    sellerIndustry: input.sellerIndustry || input.industry,
    taxRegion: input.taxRegion || input.region,
    itemName: input.itemName,
    date: input.invoiceDate || input.date || new Date()
  }) || normalizeTaxPolicyRules(DEFAULT_TAX_POLICY_RULES).at(-1);
  const requiresIssuerConfirmation = Boolean(rule.requiresIssuerConfirmation || businessScenario === 'special');

  return {
    version: rule.version || TAX_POLICY_VERSION,
    ruleId: rule.id,
    businessScenario,
    sellerTaxpayerType,
    taxMethod,
    defaultTaxRate: normalizeTaxRate(rule.defaultTaxRate),
    allowedTaxRates: (rule.allowedTaxRates || [rule.defaultTaxRate]).map(normalizeTaxRate).filter(Boolean),
    taxRateLocked: true,
    lockLevel: requiresIssuerConfirmation ? 'issuer_confirm' : 'system',
    requiresIssuerConfirmation,
    reason: rule.reason || '按本地政策知识库锁定税率',
    source: Array.from(new Set([SOURCES.vatLaw, ...(rule.sources || [])].map(sourceKeyword).filter(Boolean)))
  };
}

function applyTaxPolicyToItems(items = [], policy) {
  const taxRate = policy.defaultTaxRate;
  return (Array.isArray(items) ? items : []).map((item) => ({
    ...item,
    taxRate,
    taxRateLocked: true,
    taxPolicyVersion: policy.version,
    taxPolicySource: policy.source,
    taxRateLockLevel: policy.lockLevel
  }));
}

module.exports = {
  DEFAULT_TAX_POLICY_RULES,
  SOURCES,
  TAX_POLICY_VERSION,
  applyTaxPolicyToItems,
  isWithinSmallScaleOnePercent,
  normalizeTaxMethod,
  normalizeTaxpayerType,
  normalizeTaxPolicyRules,
  resolveTaxPolicy
};
