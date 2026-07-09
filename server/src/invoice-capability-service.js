'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { getAllTypeNames } = require('../../utils/invoice-types-config');
const {
  BUSINESS_SCENARIOS,
  normalizeBusinessScenario
} = require('../../utils/business-scenario-config');
const { COMPLIANCE_RULE_VERSION } = require('../../utils/compliance-rules');
const { TAX_POLICY_VERSION } = require('../../utils/tax-policy-rules');
const { profileReadiness } = require('./seller-profile-runtime');

const CAPABILITY_CATALOG_VERSION = 'invoice-capability-2026-07-v1';
const SCHEMA_CONTRACT_VERSION = 'invoice-schema-2026-07-v1';
const AGENT_CONTRACT_VERSION = 'invoice-agent-2026-07-v1';
const VALIDATED_REGION = 'jiangsu-suzhou';
const BLUE_AUTO_LIMIT_CENTS = 1000000;
const RED_AUTO_LIMIT_CENTS = 500000;
const TENANT_DAILY_AUTO_LIMIT_CENTS = 10000000;
const ENTRY_MODES = new Set(['manual', 'scan_order', 'scan_general', 'batch', 'red_letter']);
const PRODUCT_TYPES = new Set(getAllTypeNames());
const CAPTURE_ONLY_TYPES = new Set(['火车票', '航空运输电子客票行程单', '出租车发票']);
const QUALIFICATION_TYPES = new Set([
  '数电票（通行费）',
  '数电票（机动车）',
  '机动车销售统一发票',
  '二手车销售统一发票'
]);

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.keys(value).sort().reduce((result, key) => {
    result[key] = stableValue(value[key]);
    return result;
  }, {});
}

function stableHash(value) {
  return crypto.createHash('sha256')
    .update(JSON.stringify(stableValue(value)))
    .digest('hex');
}

function normalizeBoolean(value) {
  if (value === true || value === false) return value;
  return ['1', 'true', 'yes', 'y', '是'].includes(String(value || '').trim().toLowerCase());
}

function normalizeRegion(value) {
  const text = String(value || '').trim();
  const compact = text.toLowerCase().replace(/[\s_/]+/g, '-');
  if (compact === VALIDATED_REGION || compact === 'jiangsu-suzhou-city') return VALIDATED_REGION;
  if (/苏州/.test(text) && (/江苏/.test(text) || /^苏州市?$/.test(text))) return VALIDATED_REGION;
  return compact || 'unconfigured';
}

function normalizeEntryMode(value, fallback = 'manual') {
  const mode = String(value || fallback).trim();
  if (ENTRY_MODES.has(mode)) return mode;
  const aliases = {
    batch_import: 'batch',
    mini_program_code: 'scan_general',
    order_code: 'scan_order',
    quick_menu: 'manual',
    red: 'red_letter'
  };
  if (aliases[mode]) return aliases[mode];
  const error = new Error('entryMode 必须是 manual、scan_order、scan_general、batch 或 red_letter');
  error.statusCode = 400;
  error.code = 'INVOICE_ENTRY_MODE_INVALID';
  throw error;
}

function inferEntryMode(request = {}, explicitMode = '') {
  if (explicitMode) return normalizeEntryMode(explicitMode);
  if (request.source === 'batch' || request.sourceChannel === 'batch') return 'batch';
  if (request.source === 'red_letter' || request.sourceChannel === 'red_letter') return 'red_letter';
  if (request.sourceChannel === 'mini_program_code' || request.entryCode) return 'scan_general';
  return 'manual';
}

function moneyToCents(value) {
  const number = Number(String(value == null ? '' : value).replace(/,/g, ''));
  return Number.isFinite(number) ? Math.round(Math.abs(number) * 100) : 0;
}

function shanghaiDateKey(value = new Date()) {
  const date = new Date(value);
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(safeDate);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function tenantDailyAutoUsageCents(requests = [], tenantId = '', excludeRequestId = '') {
  const today = shanghaiDateKey();
  return requests.reduce((total, request) => {
    if (request.id === excludeRequestId
      || request.tenantId !== tenantId
      || ['cancelled', 'rejected', 'draft'].includes(request.status)
      || !request.executionDecision
      || request.executionDecision.mode !== 'auto') return total;
    const decidedAt = request.executionDecision.decidedAt || request.updatedAt || request.createdAt;
    return shanghaiDateKey(decidedAt) === today ? total + moneyToCents(request.totalAmount) : total;
  }, 0);
}

function readFlowVersion(actionType) {
  const fileName = actionType === 'red'
    ? 'jiangsu-suzhou-red-letter.flow.json'
    : 'jiangsu-suzhou.flow.json';
  try {
    const flowPath = path.join(__dirname, '..', 'automation', 'regions', fileName);
    return String(JSON.parse(fs.readFileSync(flowPath, 'utf8')).version || 'unversioned');
  } catch (error) {
    return 'not-configured';
  }
}

function sellerQualification(invoiceType, sellerProfile = {}) {
  const readiness = profileReadiness(sellerProfile);
  const explicitTypes = Array.isArray(sellerProfile.qualifiedInvoiceTypes)
    ? sellerProfile.qualifiedInvoiceTypes.map(String)
    : [];
  const explicitQualifications = Array.isArray(sellerProfile.invoiceQualifications)
    ? sellerProfile.invoiceQualifications.map(String)
    : [];
  const explicitlyDenied = explicitTypes.length > 0 && !explicitTypes.includes(invoiceType);
  const qualificationMissing = QUALIFICATION_TYPES.has(invoiceType)
    && !explicitTypes.includes(invoiceType)
    && !explicitQualifications.includes(invoiceType);
  const reasonCodes = [];
  if (!readiness.sellerProfileReady) reasonCodes.push('SELLER_PROFILE_INCOMPLETE');
  if (explicitlyDenied || qualificationMissing) reasonCodes.push('SELLER_QUALIFICATION_REQUIRED');
  const binding = {
    taxpayerType: sellerProfile.taxpayerType || '',
    taxMethod: sellerProfile.taxMethod || '',
    taxRegion: normalizeRegion(sellerProfile.taxRegion || sellerProfile.address),
    industry: sellerProfile.industry || '',
    profileUpdatedAt: sellerProfile.updatedAt || '',
    invoiceType,
    explicitTypes,
    explicitQualifications
  };
  return {
    qualified: reasonCodes.length === 0,
    ready: readiness.sellerProfileReady,
    blockingFields: readiness.blockingFields,
    taxpayerType: sellerProfile.taxpayerType || '',
    taxMethod: sellerProfile.taxMethod || '',
    regionKey: binding.taxRegion,
    qualificationKey: stableHash(binding),
    reasonCodes
  };
}

function autoDecision(input) {
  const reasonCodes = [];
  const amountCents = moneyToCents(input.amount);
  const tenantDailyUsedCents = Number(input.tenantDailyUsedCents || 0);
  const baseMatch = input.invoiceType === '数电票（普通）'
    && input.businessScenario === 'normal';
  if (input.entryMode === 'scan_general') reasonCodes.push('GENERAL_ENTRY_MANUAL_ONLY');
  if (input.entryMode === 'batch') reasonCodes.push('BATCH_MANUAL_ONLY');
  if (!baseMatch) reasonCodes.push('AUTO_WHITELIST_MISS');
  if (!amountCents) reasonCodes.push('AUTO_AMOUNT_REQUIRED');
  if (amountCents && tenantDailyUsedCents + amountCents > TENANT_DAILY_AUTO_LIMIT_CENTS) {
    reasonCodes.push('TENANT_DAILY_AUTO_LIMIT_EXCEEDED');
  }

  if (input.actionType === 'red') {
    if (input.entryMode !== 'red_letter') reasonCodes.push('RED_ENTRY_MODE_REQUIRED');
    if (String(input.redLetterMode || 'full') !== 'full') reasonCodes.push('RED_FULL_ONLY');
    if (!normalizeBoolean(input.originalIssuedBySystem)) reasonCodes.push('RED_ORIGINAL_NOT_SYSTEM_ISSUED');
    if (normalizeBoolean(input.counterpartyConfirmationRequired)) reasonCodes.push('RED_COUNTERPARTY_CONFIRMATION_REQUIRED');
    if (amountCents > RED_AUTO_LIMIT_CENTS) reasonCodes.push('RED_AUTO_LIMIT_EXCEEDED');
    return {
      auto: reasonCodes.length === 0,
      amountCents,
      reasonCodes: reasonCodes.length ? reasonCodes : ['AUTO_WHITELIST_MATCH'],
      limitCents: RED_AUTO_LIMIT_CENTS
    };
  }

  if (!['manual', 'scan_order'].includes(input.entryMode)) reasonCodes.push('BLUE_ENTRY_MODE_NOT_AUTO');
  if (amountCents > BLUE_AUTO_LIMIT_CENTS) reasonCodes.push('BLUE_AUTO_LIMIT_EXCEEDED');
  return {
    auto: reasonCodes.length === 0,
    amountCents,
    reasonCodes: reasonCodes.length ? reasonCodes : ['AUTO_WHITELIST_MATCH'],
    limitCents: BLUE_AUTO_LIMIT_CENTS
  };
}

function compactSchemaForHash(schema = {}) {
  return {
    invoiceType: schema.invoiceType,
    businessScenario: schema.businessScenario,
    invoiceLayoutTemplate: schema.invoiceLayoutTemplate,
    fields: (schema.fields || []).map((field) => ({
      fieldPath: field.fieldPath,
      requiredLevel: field.requiredLevel,
      owner: field.owner,
      sampleVisibility: field.sampleVisibility || 'printed',
      sampleTemplate: field.sampleTemplate ? {
        key: field.sampleTemplate.key,
        x: field.sampleTemplate.x,
        y: field.sampleTemplate.y,
        w: field.sampleTemplate.w,
        h: field.sampleTemplate.h
      } : null,
      rpaFieldKey: field.rpaTarget && field.rpaTarget.fieldKey
    }))
  };
}

function buildInvoiceCapability(schema, input = {}, sellerProfile = {}) {
  const invoiceType = String(schema.invoiceType || input.invoiceType || '').trim();
  const businessScenario = normalizeBusinessScenario(schema.businessScenario || input.businessScenario || 'normal');
  const actionType = String(input.actionType || input.invoiceAction || '').trim() === 'red' ? 'red' : 'blue';
  const entryMode = normalizeEntryMode(input.entryMode || (actionType === 'red' ? 'red_letter' : 'manual'));
  const productVisible = PRODUCT_TYPES.has(invoiceType) && Boolean(BUSINESS_SCENARIOS[businessScenario]);
  const qualification = sellerQualification(invoiceType, sellerProfile);
  const regionKey = qualification.regionKey;
  const schemaHash = stableHash(compactSchemaForHash(schema));
  const rulesVersion = `${TAX_POLICY_VERSION}+${COMPLIANCE_RULE_VERSION}+${CAPABILITY_CATALOG_VERSION}`;
  const pageFlowVersion = readFlowVersion(actionType);
  const amountCents = moneyToCents(input.amount);
  const autoLimitCents = actionType === 'red' ? RED_AUTO_LIMIT_CENTS : BLUE_AUTO_LIMIT_CENTS;
  const tenantDailyUsedCents = Number(input.tenantDailyUsedCents || 0);
  const binding = {
    catalogVersion: CAPABILITY_CATALOG_VERSION,
    schemaContractVersion: SCHEMA_CONTRACT_VERSION,
    schemaHash,
    regionKey,
    sellerQualificationKey: qualification.qualificationKey,
    invoiceType,
    businessScenario,
    actionType,
    rulesVersion,
    pageFlowVersion,
    agentVersion: AGENT_CONTRACT_VERSION,
    entryMode,
    amountBand: !amountCents ? 'missing' : (amountCents <= autoLimitCents ? 'within_auto_limit' : 'over_auto_limit'),
    tenantDailyBand: tenantDailyUsedCents + amountCents <= TENANT_DAILY_AUTO_LIMIT_CENTS
      ? 'within_daily_limit'
      : 'over_daily_limit',
    redLetterMode: actionType === 'red' ? String(input.redLetterMode || 'full') : '',
    originalIssuedBySystem: actionType === 'red' ? normalizeBoolean(input.originalIssuedBySystem) : false,
    counterpartyConfirmationRequired: actionType === 'red'
      ? normalizeBoolean(input.counterpartyConfirmationRequired)
      : false
  };
  const capabilityKey = stableHash(binding);
  const reasonCodes = [];
  let mode = 'manual';

  if (!productVisible) {
    mode = 'unavailable';
    reasonCodes.push('PRODUCT_CAPABILITY_UNKNOWN');
  } else if (CAPTURE_ONLY_TYPES.has(invoiceType)) {
    mode = 'capture_only';
    reasonCodes.push('RECEIPT_CAPTURE_ONLY');
  } else if (!qualification.qualified) {
    mode = 'unavailable';
    reasonCodes.push(...qualification.reasonCodes);
  } else if (regionKey !== VALIDATED_REGION) {
    mode = 'unavailable';
    reasonCodes.push('REGION_NOT_VALIDATED');
  } else {
    const decision = autoDecision({
      ...input,
      invoiceType,
      businessScenario,
      actionType,
      entryMode
    });
    mode = decision.auto ? 'auto' : 'manual';
    reasonCodes.push(...decision.reasonCodes);
  }

  const previousCapabilityKey = String(input.previousCapabilityKey || '').trim();
  const versionChanged = Boolean(previousCapabilityKey && previousCapabilityKey !== capabilityKey);
  if (versionChanged) reasonCodes.push('CAPABILITY_VERSION_CHANGED');
  const requiredFields = (schema.fields || [])
    .filter((field) => field.requiredLevel === 'blocking')
    .map((field) => ({ fieldPath: field.fieldPath, label: field.label, owner: field.owner }));
  const evidence = Array.from(new Set([
    ...((schema.scenario && schema.scenario.requiredEvidence) || []),
    ...(actionType === 'red' ? ['original_invoice', 'red_letter_reason'] : [])
  ])).map((key) => ({ key, required: true }));

  return {
    catalogVersion: CAPABILITY_CATALOG_VERSION,
    capabilityKey,
    productVisible,
    mode,
    realIssueAvailable: ['auto', 'manual'].includes(mode),
    precheckRequired: versionChanged,
    reasonCodes: Array.from(new Set(reasonCodes)),
    requiredFields,
    evidence,
    sellerQualification: qualification,
    binding,
    limits: {
      currency: 'CNY',
      blueAutoMax: '10000.00',
      redAutoMax: '5000.00',
      tenantDailyAutoMax: '100000.00',
      tenantDailyUsed: (tenantDailyUsedCents / 100).toFixed(2)
    }
  };
}

function getProductCapabilityCatalog() {
  return {
    version: CAPABILITY_CATALOG_VERSION,
    modes: ['auto', 'manual', 'unavailable', 'capture_only'],
    validatedRegions: [VALIDATED_REGION],
    invoiceTypes: getAllTypeNames().map((invoiceType) => ({
      key: invoiceType,
      label: invoiceType,
      productVisible: true,
      defaultMode: CAPTURE_ONLY_TYPES.has(invoiceType) ? 'capture_only' : 'manual',
      sellerQualificationRequired: QUALIFICATION_TYPES.has(invoiceType)
    })),
    businessScenarios: Object.values(BUSINESS_SCENARIOS).map((scenario) => ({
      key: scenario.key,
      label: scenario.label,
      productVisible: true
    })),
    initialAutoWhitelist: {
      region: VALIDATED_REGION,
      invoiceType: '数电票（普通）',
      businessScenario: 'normal',
      blueMax: '10000.00',
      redMax: '5000.00',
      tenantDailyMax: '100000.00',
      redMode: 'full',
      currency: 'CNY'
    }
  };
}

module.exports = {
  AGENT_CONTRACT_VERSION,
  CAPABILITY_CATALOG_VERSION,
  ENTRY_MODES,
  SCHEMA_CONTRACT_VERSION,
  VALIDATED_REGION,
  buildInvoiceCapability,
  getProductCapabilityCatalog,
  inferEntryMode,
  moneyToCents,
  normalizeEntryMode,
  normalizeRegion,
  stableHash,
  stableValue,
  tenantDailyAutoUsageCents
};
