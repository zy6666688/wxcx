'use strict';

const { normalizeTaxRate } = require('./tax-rate');
const { normalizeBusinessScenario } = require('./business-scenario-config');
const {
  DEFAULT_TAX_POLICY_RULES,
  OFFICIAL_TAX_POLICY_SOURCES,
  SOURCE_URLS: SOURCES,
  TAX_POLICY_VERSION,
  normalizeTaxPolicyRules
} = require('./tax-policy-rules');
const { applyTaxTreatmentToItem } = require('./tax-treatment');

const SOURCE_KEYWORDS = {
  [SOURCES.latestVatRateTable2026]: '2026最新增值税税率表',
  [SOURCES.vatLaw]: '\u4e2d\u534e\u4eba\u6c11\u5171\u548c\u56fd\u589e\u503c\u7a0e\u6cd5 \u7a0e\u7387 \u7b2c\u5341\u6761',
  [SOURCES.vatImplementation2026]: '2026 \u589e\u503c\u7a0e\u6cd5\u5b9e\u65bd\u6761\u4f8b \u751f\u4ea7\u751f\u6d3b\u670d\u52a1',
  [SOURCES.taxableScope2026]: '2026 \u589e\u503c\u7a0e \u9500\u552e\u670d\u52a1 \u65e0\u5f62\u8d44\u4ea7 \u4e0d\u52a8\u4ea7\u6ce8\u91ca',
  [SOURCES.invoiceClassification2017]: '商品和服务税收分类编码',
  [SOURCES.classificationRename2026]: '2026 \u7a0e\u6536\u5206\u7c7b\u7f16\u7801 \u751f\u4ea7\u751f\u6d3b\u670d\u52a1',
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

function uniqueTaxRateOptions(options) {
  const seen = new Set();
  return options
    .map((option) => ({
      ...option,
      taxRate: normalizeTaxRate(option.taxRate)
    }))
    .filter((option) => option.taxRate && !seen.has(option.taxRate) && seen.add(option.taxRate));
}

function buildTaxRateOptions(rule, context) {
  const baseRates = [rule.defaultTaxRate, ...(rule.allowedTaxRates || [])]
    .map(normalizeTaxRate)
    .filter(Boolean)
    .map((taxRate) => ({
      taxRate,
      condition: taxRate === normalizeTaxRate(rule.defaultTaxRate)
        ? (rule.reason || '')
        : '\u9700\u5f00\u7968\u5458\u786e\u8ba4\u8be5\u7a0e\u7387\u7684\u9002\u7528\u6761\u4ef6'
    }));
  if (!DEFAULT_TAX_POLICY_RULES.some((item) => item.id === rule.id)) {
    return uniqueTaxRateOptions(baseRates);
  }
  const taxpayerType = normalizeTaxpayerType(context.sellerTaxpayerType);
  const taxMethod = normalizeTaxMethod(context.taxMethod, taxpayerType);
  if (taxpayerType === 'general' && taxMethod === 'general') {
    baseRates.push(
      {
        taxRate: '6%',
        condition: '\u751f\u4ea7\u751f\u6d3b\u670d\u52a1\u3001\u91d1\u878d\u670d\u52a1\u3001\u65e0\u5f62\u8d44\u4ea7\u7b49\uff0c\u4e14\u4e0d\u5c5e\u4e8e 9%/13% \u6863'
      },
      {
        taxRate: '9%',
        condition: '\u4ea4\u901a\u8fd0\u8f93\u3001\u90ae\u653f\u3001\u57fa\u7840\u7535\u4fe1\u3001\u5efa\u7b51\u3001\u4e0d\u52a8\u4ea7\u79df\u8d41/\u9500\u552e\u3001\u8f6c\u8ba9\u571f\u5730\u4f7f\u7528\u6743\u7b49'
      },
      {
        taxRate: '13%',
        condition: '\u9500\u552e\u8d27\u7269\u3001\u52a0\u5de5\u4fee\u7406\u4fee\u914d\u52b3\u52a1\u3001\u6709\u5f62\u52a8\u4ea7\u79df\u8d41\u7b49'
      }
    );
  } else if (taxpayerType === 'general' && taxMethod === 'simple') {
    baseRates.push(
      {
        taxRate: '3%',
        condition: '\u4e00\u822c\u7eb3\u7a0e\u4eba\u7b80\u6613\u8ba1\u7a0e\u5e38\u89c1\u5f81\u6536\u7387'
      },
      {
        taxRate: '5%',
        condition: '\u4e0d\u52a8\u4ea7\u7ecf\u8425\u79df\u8d41\u7b49\u7b26\u5408\u6761\u4ef6\u7684\u7b80\u6613\u8ba1\u7a0e\u573a\u666f'
      },
      {
        taxRate: '1.5%',
        condition: '\u4f4f\u623f\u51fa\u79df\u7b49\u7b26\u5408\u6761\u4ef6\u7684\u7279\u6b8a\u5f81\u6536\u7387'
      }
    );
  } else if (taxpayerType === 'small_scale' && taxMethod === 'simple') {
    if (['agricultural_purchase', 'self_produced_agricultural_sale'].includes(context.businessScenario)) {
      baseRates.push(
        {
          taxRate: '0%',
          condition: '\u519c\u4e1a\u751f\u4ea7\u8005\u9500\u552e\u81ea\u4ea7\u519c\u4ea7\u54c1\u514d\u5f81\u589e\u503c\u7a0e\uff0c\u9700\u6838\u5bf9\u81ea\u4ea7\u8eab\u4efd\u548c\u519c\u4ea7\u54c1\u8303\u56f4'
        },
        {
          taxRate: '1%',
          condition: '\u5916\u8d2d\u6216\u4e0d\u7b26\u5408\u514d\u7a0e\u6761\u4ef6\u7684\u519c\u4ea7\u54c1\u9500\u552e\uff0c2026-2027 \u53ef\u6309\u5c0f\u89c4\u6a21 1% \u53e3\u5f84\u786e\u8ba4'
        },
        {
          taxRate: '3%',
          condition: '\u4e0d\u9002\u7528 1% \u4f18\u60e0\u6216\u4f18\u60e0\u5230\u671f\u540e\u6309 3% \u5f81\u6536\u7387'
        }
      );
    } else if (context.businessScenario === 'real_estate_lease') {
      baseRates.push({
        taxRate: '3%',
        condition: '\u4f01\u4e1a\u5c0f\u89c4\u6a21\u7eb3\u7a0e\u4eba\uff08\u9664\u81ea\u7136\u4eba\uff09\u51fa\u79df\u4e0d\u52a8\u4ea7\uff0c\u81ea 2026-01-01 \u8d77\u5f81\u6536\u7387\u4e3a 3%'
      });
    } else if (context.businessScenario === 'real_estate_sale') {
      baseRates.push(
        {
          taxRate: '5%',
          condition: '\u5c0f\u89c4\u6a21\u9500\u552e\u4e0d\u52a8\u4ea7\u7b49\u9879\u76ee\u9700\u786e\u8ba4 5% \u53e3\u5f84'
        },
        {
          taxRate: '3%',
          condition: '\u5b58\u91cf\u7b80\u6613\u53e3\u5f84\u6216\u975e 5% \u9879\u76ee\u6309 3% \u5f81\u6536\u7387\u786e\u8ba4'
        }
      );
    } else if (context.businessScenario === 'used_vehicle') {
      baseRates.push(
        {
          taxRate: '0.5%',
          condition: '\u4ece\u4e8b\u4e8c\u624b\u8f66\u7ecf\u9500\u9500\u552e\u6536\u8d2d\u7684\u4e8c\u624b\u8f66\uff0c\u7b26\u5408\u6761\u4ef6\u65f6\u51cf\u6309 0.5%'
        },
        {
          taxRate: '2%',
          condition: '\u9500\u552e\u81ea\u5df1\u4f7f\u7528\u8fc7\u7684\u56fa\u5b9a\u8d44\u4ea7\u7b49\u5b58\u91cf\u7b80\u6613\u53e3\u5f84'
        },
        {
          taxRate: '3%',
          condition: '\u4e0d\u7b26\u5408 0.5%/2% \u7279\u6b8a\u53e3\u5f84\u65f6\u6309 3% \u5f81\u6536\u7387'
        }
      );
    } else {
      baseRates.push(
        {
          taxRate: '1%',
          condition: '2026-01-01 \u81f3 2027-12-31\uff0c\u9002\u7528 3% \u5f81\u6536\u7387\u7684\u5c0f\u89c4\u6a21\u5e94\u7a0e\u9500\u552e\u6536\u5165\u51cf\u6309 1%'
        },
        {
          taxRate: '3%',
          condition: '\u5c0f\u89c4\u6a21\u4e0d\u9002\u7528 1% \u4f18\u60e0\u6216\u7279\u5b9a\u573a\u666f\u6309 3% \u5f81\u6536\u7387'
        },
        {
          taxRate: '0%',
          condition: '\u514d\u7a0e\u3001\u4e0d\u5f81\u7a0e\u6216\u96f6\u7a0e\u7387\u573a\u666f\uff0c\u5fc5\u987b\u7531\u4f1a\u8ba1\u786e\u8ba4\u7a0e\u52a1\u6027\u8d28'
        }
      );
    }
  }
  return uniqueTaxRateOptions(baseRates);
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
  const context = {
    sellerTaxpayerType,
    businessScenario,
    taxMethod,
    leaseType,
    sellerIndustry: input.sellerIndustry || input.industry,
    taxRegion: input.taxRegion || input.region,
    itemName: input.itemName,
    date: input.invoiceDate || input.date || new Date()
  };
  const rule = findPolicyRule(input, context) || normalizeTaxPolicyRules(DEFAULT_TAX_POLICY_RULES).at(-1);
  const requiresIssuerConfirmation = Boolean(rule.requiresIssuerConfirmation || businessScenario === 'special');
  const taxRateOptions = buildTaxRateOptions(rule, context);
  const sourceDetails = (rule.sourceDetails && rule.sourceDetails.length)
    ? rule.sourceDetails
    : (rule.sourceIds || []).map((id) => OFFICIAL_TAX_POLICY_SOURCES[id]).filter(Boolean);

  return {
    version: rule.version || TAX_POLICY_VERSION,
    ruleId: rule.id,
    businessScenario,
    sellerTaxpayerType,
    taxMethod,
    defaultTaxRate: normalizeTaxRate(rule.defaultTaxRate),
    allowedTaxRates: taxRateOptions.map((option) => option.taxRate),
    taxRateOptions,
    taxRateLocked: true,
    lockLevel: requiresIssuerConfirmation ? 'issuer_confirm' : 'system',
    requiresIssuerConfirmation,
    reviewRequired: Boolean(rule.reviewRequired || requiresIssuerConfirmation),
    verificationStatus: rule.verificationStatus || 'verified',
    conflictMessage: rule.conflictMessage || '',
    reason: rule.reason || '按本地政策知识库锁定税率',
    source: Array.from(new Set([
      ...sourceDetails.map((source) => source.title || source.url),
      ...[SOURCES.vatLaw, ...(rule.sources || [])].map(sourceKeyword)
    ].filter(Boolean))),
    sourceIds: sourceDetails.map((source) => source.id),
    sourceDetails
  };
}

function applyTaxPolicyToItems(items = [], policy) {
  return (Array.isArray(items) ? items : []).map((item) => applyTaxTreatmentToItem({
    ...item,
    taxRate: policy.allowedTaxRates.includes(normalizeTaxRate(item.taxRate))
      ? normalizeTaxRate(item.taxRate)
      : policy.defaultTaxRate,
    taxRateLocked: true,
    taxPolicyVersion: policy.version,
    taxPolicySource: policy.source,
    taxRateLockLevel: policy.lockLevel
  }, {
    policy,
    businessScenario: policy.businessScenario,
    taxMethod: policy.taxMethod,
    sellerTaxpayerType: policy.sellerTaxpayerType
  }));
}

module.exports = {
  DEFAULT_TAX_POLICY_RULES,
  SOURCES,
  OFFICIAL_TAX_POLICY_SOURCES,
  TAX_POLICY_VERSION,
  applyTaxPolicyToItems,
  isWithinSmallScaleOnePercent,
  normalizeTaxMethod,
  normalizeTaxpayerType,
  normalizeTaxPolicyRules,
  resolveTaxPolicy
};
