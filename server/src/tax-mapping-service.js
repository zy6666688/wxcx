const {
  DEFAULT_TAX_MAPPINGS,
  normalizeTaxMappings
} = require('../../utils/tax-mapping-config');
const {
  DEFAULT_TAX_POLICY_RULES,
  normalizeTaxPolicyRules
} = require('../../utils/tax-policy-rules');
const { isSupportedTaxRate } = require('../../utils/tax-rate');
const {
  REQUIRED_TAX_POLICY_BASELINE_RULE_ID,
  validateRequiredTaxPolicyBaseline
} = require('./compliance-service');
const { readStore, updateStore } = require('./store');

const DEFAULT_TAX_MAPPING_KEY = 'default';
const DEFAULT_TAX_POLICY_KEY = 'default';

function normalizeTaxMappingEnvelope(input = {}) {
  const source = Array.isArray(input)
    ? { mappings: input }
    : input && typeof input === 'object'
      ? input
      : {};
  const configured = normalizeTaxMappings(source.mappings || DEFAULT_TAX_MAPPINGS);
  const configuredIds = new Set(configured.map((mapping) => mapping.id));
  return {
    mappings: normalizeTaxMappings(configured.concat(DEFAULT_TAX_MAPPINGS.filter((mapping) => !configuredIds.has(mapping.id)))),
    updatedAt: String(source.updatedAt || '').trim(),
    updatedBy: String(source.updatedBy || '').trim()
  };
}

function ensureTaxMappings(store) {
  store.taxMappings = store.taxMappings && typeof store.taxMappings === 'object'
    ? { ...store.taxMappings }
    : {};
  store.taxMappings[DEFAULT_TAX_MAPPING_KEY] = normalizeTaxMappingEnvelope(
    store.taxMappings[DEFAULT_TAX_MAPPING_KEY] || {
      mappings: DEFAULT_TAX_MAPPINGS
    }
  );
  return store.taxMappings[DEFAULT_TAX_MAPPING_KEY];
}

function getTaxMappingsFromStore(store) {
  return ensureTaxMappings(store).mappings;
}

function normalizeTaxPolicyEnvelope(input = {}) {
  const source = Array.isArray(input)
    ? { rules: input }
    : input && typeof input === 'object'
      ? input
      : {};
  return {
    rules: normalizeTaxPolicyRules(source.rules || DEFAULT_TAX_POLICY_RULES),
    updatedAt: String(source.updatedAt || '').trim(),
    updatedBy: String(source.updatedBy || '').trim()
  };
}

function validateTaxPolicyRules(rules = []) {
  const errors = [];
  rules.forEach((rule, index) => {
    const label = rule.id || `第 ${index + 1} 条规则`;
    if (rule.enabled === false) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rule.effectiveStart) || !/^\d{4}-\d{2}-\d{2}$/.test(rule.effectiveEnd)) {
      errors.push(`${label} 缺少有效期`);
    }
    if (rule.effectiveStart > rule.effectiveEnd) errors.push(`${label} 有效期结束早于开始`);
    if (!rule.defaultTaxRate) errors.push(`${label} 缺少默认税率`);
    if (rule.defaultTaxRate && !isSupportedTaxRate(rule.defaultTaxRate)) errors.push(`${label} 默认税率不在官方口径允许档位`);
    (rule.allowedTaxRates || []).forEach((rate) => {
      if (!isSupportedTaxRate(rate)) errors.push(`${label} 允许税率 ${rate} 不在官方口径允许档位`);
    });
    if (!rule.reason) errors.push(`${label} 缺少政策说明`);
    if (!rule.sourceDetails.length) {
      errors.push(`${label} 缺少官方来源`);
    }
    rule.sourceDetails.forEach((source) => {
      const missing = ['id', 'title', 'issuer', 'url', 'effectiveStart', 'effectiveEnd', 'verifiedAt']
        .filter((key) => !String(source[key] || '').trim());
      if (missing.length) errors.push(`${label} 官方来源缺少 ${missing.join('、')}`);
      if (!/^https:\/\/([a-z0-9-]+\.)?chinatax\.gov\.cn\//i.test(source.url)) {
        errors.push(`${label} 官方来源必须来自税务局公开站点`);
      }
      if (source.effectiveStart > source.effectiveEnd) errors.push(`${label} 官方来源有效期结束早于开始`);
    });
    if (!rule.sources.length || rule.sources.some((source) => !/^https:\/\/([a-z0-9-]+\.)?chinatax\.gov\.cn\//i.test(source))) {
      errors.push(`${label} 缺少税务局官方来源链接`);
    }
  });
  const baseline = validateRequiredTaxPolicyBaseline({ taxPolicyRules: rules }, { requireConflict: false });
  errors.push(...baseline.errors);
  if (errors.length) {
    throw Object.assign(new Error(errors.join('；')), {
      statusCode: 400,
      code: 'TAX_POLICY_RULE_INVALID'
    });
  }
}

function ensureTaxPolicyRules(store) {
  store.taxPolicyRules = store.taxPolicyRules && typeof store.taxPolicyRules === 'object'
    ? { ...store.taxPolicyRules }
    : {};
  store.taxPolicyRules[DEFAULT_TAX_POLICY_KEY] = normalizeTaxPolicyEnvelope(
    store.taxPolicyRules[DEFAULT_TAX_POLICY_KEY] || {
      rules: DEFAULT_TAX_POLICY_RULES
    }
  );
  return store.taxPolicyRules[DEFAULT_TAX_POLICY_KEY];
}

function getTaxPolicyRulesFromStore(store) {
  const rules = ensureTaxPolicyRules(store).rules;
  validateTaxPolicyRules(rules);
  return rules;
}

async function getIssuerTaxMappings() {
  const store = await readStore();
  return ensureTaxMappings(store);
}

async function updateIssuerTaxMappings(input = {}, identity = {}) {
  return updateStore((store) => {
    const normalized = normalizeTaxMappingEnvelope({
      mappings: input.mappings || input.items || input,
      updatedAt: new Date().toISOString(),
      updatedBy: input.operator || identity.userId || identity.accountId || 'issuer'
    });
    if (!store.taxMappings || typeof store.taxMappings !== 'object') {
      store.taxMappings = {};
    }
    store.taxMappings[DEFAULT_TAX_MAPPING_KEY] = normalized;
    return normalized;
  });
}

async function getIssuerTaxPolicies() {
  const store = await readStore();
  const envelope = ensureTaxPolicyRules(store);
  validateTaxPolicyRules(envelope.rules);
  return envelope;
}

async function updateIssuerTaxPolicies(input = {}, identity = {}) {
  return updateStore((store) => {
    const currentRules = ensureTaxPolicyRules(store).rules;
    const currentBaselineStatus = currentRules.find((rule) => rule.id === REQUIRED_TAX_POLICY_BASELINE_RULE_ID)?.verificationStatus;
    const normalized = normalizeTaxPolicyEnvelope({
      rules: input.rules || input.items || input,
      updatedAt: new Date().toISOString(),
      updatedBy: input.operator || identity.userId || identity.accountId || 'issuer'
    });
    validateTaxPolicyRules(normalized.rules);
    const nextBaselineStatus = normalized.rules.find((rule) => rule.id === REQUIRED_TAX_POLICY_BASELINE_RULE_ID)?.verificationStatus;
    if (nextBaselineStatus !== currentBaselineStatus) {
      throw Object.assign(new Error('税务政策基线状态只能通过签字激活流程变更'), {
        statusCode: 409,
        code: 'TAX_POLICY_BASELINE_STATUS_MANAGED'
      });
    }
    if (!store.taxPolicyRules || typeof store.taxPolicyRules !== 'object') {
      store.taxPolicyRules = {};
    }
    store.taxPolicyRules[DEFAULT_TAX_POLICY_KEY] = normalized;
    return normalized;
  });
}

module.exports = {
  DEFAULT_TAX_MAPPING_KEY,
  DEFAULT_TAX_POLICY_KEY,
  ensureTaxMappings,
  ensureTaxPolicyRules,
  getIssuerTaxMappings,
  getIssuerTaxPolicies,
  getTaxMappingsFromStore,
  getTaxPolicyRulesFromStore,
  updateIssuerTaxPolicies,
  updateIssuerTaxMappings
};
