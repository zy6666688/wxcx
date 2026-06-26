const {
  DEFAULT_TAX_MAPPINGS,
  normalizeTaxMappings
} = require('../../utils/tax-mapping-config');
const {
  DEFAULT_TAX_POLICY_RULES,
  normalizeTaxPolicyRules
} = require('../../utils/tax-policy-rules');
const { readStore, updateStore } = require('./store');

const DEFAULT_TAX_MAPPING_KEY = 'default';
const DEFAULT_TAX_POLICY_KEY = 'default';

function normalizeTaxMappingEnvelope(input = {}) {
  const source = Array.isArray(input)
    ? { mappings: input }
    : input && typeof input === 'object'
      ? input
      : {};
  return {
    mappings: normalizeTaxMappings(source.mappings || DEFAULT_TAX_MAPPINGS),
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
    if (!rule.defaultTaxRate) errors.push(`${label} 缺少默认税率`);
    if (!rule.reason) errors.push(`${label} 缺少政策说明`);
    if (!rule.sources.length || rule.sources.some((source) => !/^https?:\/\//i.test(source))) {
      errors.push(`${label} 缺少官方来源链接`);
    }
  });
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
  return ensureTaxPolicyRules(store).rules;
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
  return ensureTaxPolicyRules(store);
}

async function updateIssuerTaxPolicies(input = {}, identity = {}) {
  return updateStore((store) => {
    const normalized = normalizeTaxPolicyEnvelope({
      rules: input.rules || input.items || input,
      updatedAt: new Date().toISOString(),
      updatedBy: input.operator || identity.userId || identity.accountId || 'issuer'
    });
    validateTaxPolicyRules(normalized.rules);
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
