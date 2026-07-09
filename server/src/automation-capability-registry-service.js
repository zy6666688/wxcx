'use strict';

const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { assertRealIssuanceAllowed } = require('./product-mode');

const CAPABILITY_STATES = ['not_configured', 'precheck', 'verified', 'auto_open', 'paused'];
const TRANSITIONS = {
  not_configured: ['precheck', 'paused'],
  precheck: ['verified', 'paused'],
  verified: ['auto_open', 'precheck', 'paused'],
  auto_open: ['precheck', 'paused'],
  paused: ['precheck']
};
const BINDING_FIELDS = [
  'catalogVersion',
  'schemaContractVersion',
  'schemaHash',
  'regionKey',
  'sellerQualificationKey',
  'invoiceType',
  'businessScenario',
  'actionType',
  'rulesVersion',
  'pageFlowVersion',
  'agentVersion',
  'entryMode',
  'amountBand',
  'tenantDailyBand',
  'redLetterMode',
  'originalIssuedBySystem',
  'counterpartyConfirmationRequired'
];

function cleanText(value, limit = 1000) {
  return String(value || '').trim().slice(0, limit);
}

function sanitizeBinding(binding = {}) {
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return {};
  return Object.fromEntries(BINDING_FIELDS
    .filter((field) => binding[field] !== undefined)
    .map((field) => [field, typeof binding[field] === 'boolean'
      ? binding[field]
      : cleanText(binding[field], 500)]));
}

function publicRecord(record = {}) {
  return {
    capabilityKey: record.capabilityKey,
    status: record.status,
    binding: sanitizeBinding(record.binding),
    evidenceReference: record.evidenceReference || '',
    evidenceHash: record.evidenceHash || '',
    approvedBy: record.approvedBy || '',
    approvedAt: record.approvedAt || '',
    pausedReason: record.pausedReason || '',
    updatedAt: record.updatedAt || ''
  };
}

function applyCapabilityValidationStateInStore(store, capability, options = {}) {
  const potentialMode = capability.mode;
  const record = (store.automationCapabilities || []).find((item) => (
    item.capabilityKey === capability.capabilityKey
  ));
  const validationState = record && CAPABILITY_STATES.includes(record.status)
    ? record.status
    : (potentialMode === 'auto' ? 'precheck' : 'not_configured');
  const automaticExecutionAvailable = potentialMode === 'auto' && validationState === 'auto_open';
  const enforce = options.enforce === undefined
    ? ['production', 'staging'].includes(config.nodeEnv)
    : options.enforce === true;
  const reasonCodes = [...(capability.reasonCodes || [])];
  if (potentialMode === 'auto' && !automaticExecutionAvailable) {
    reasonCodes.push(validationState === 'paused' ? 'CAPABILITY_PAUSED' : 'CAPABILITY_EVIDENCE_REQUIRED');
  }
  return {
    ...capability,
    potentialMode,
    mode: enforce && potentialMode === 'auto' && !automaticExecutionAvailable ? 'manual' : potentialMode,
    validationState,
    automaticExecutionAvailable,
    validationEvidence: record ? publicRecord(record) : null,
    reasonCodes: Array.from(new Set(reasonCodes))
  };
}

async function listAutomationCapabilities() {
  const store = await readBusinessState();
  const records = new Map((store.automationCapabilities || []).map((record) => [record.capabilityKey, record]));
  const counts = new Map();
  const observedBindings = new Map();
  (store.invoiceRequests || []).forEach((request) => {
    const decision = request && request.executionDecision;
    const capabilityKey = cleanText(decision && decision.capabilityKey, 128);
    if (!/^[a-f0-9]{64}$/i.test(capabilityKey)) return;
    counts.set(capabilityKey, (counts.get(capabilityKey) || 0) + 1);
    if (!observedBindings.has(capabilityKey)) observedBindings.set(capabilityKey, sanitizeBinding(decision.binding));
  });
  const capabilityKeys = Array.from(new Set([...records.keys(), ...counts.keys()]));
  return {
    states: CAPABILITY_STATES,
    transitions: TRANSITIONS,
    capabilities: capabilityKeys.map((capabilityKey) => {
      const record = records.get(capabilityKey);
      const storedBinding = sanitizeBinding(record && record.binding);
      return {
        capabilityKey,
        binding: Object.keys(storedBinding).length ? storedBinding : (observedBindings.get(capabilityKey) || {}),
        status: record && CAPABILITY_STATES.includes(record.status) ? record.status : 'not_configured',
        count: counts.get(capabilityKey) || 0
      };
    })
  };
}

async function updateAutomationCapabilityState(identity, input = {}) {
  assertRealIssuanceAllowed();
  if (!identity || identity.allTenants !== true) {
    throw Object.assign(new Error('只有平台发布负责人可以变更全国自动化能力证据状态'), {
      statusCode: 403,
      code: 'CAPABILITY_RELEASE_FORBIDDEN'
    });
  }
  const capabilityKey = cleanText(input.capabilityKey, 128);
  const status = cleanText(input.status, 40);
  if (!/^[a-f0-9]{64}$/i.test(capabilityKey) || !CAPABILITY_STATES.includes(status)) {
    throw Object.assign(new Error('capabilityKey 或能力状态无效'), { statusCode: 400, code: 'CAPABILITY_STATE_INVALID' });
  }
  return updateBusinessState((store) => {
    store.automationCapabilities = Array.isArray(store.automationCapabilities) ? store.automationCapabilities : [];
    let record = store.automationCapabilities.find((item) => item.capabilityKey === capabilityKey);
    const currentStatus = record && record.status || 'not_configured';
    if (!(TRANSITIONS[currentStatus] || []).includes(status) && currentStatus !== status) {
      throw Object.assign(new Error(`能力状态不能从 ${currentStatus} 变更为 ${status}`), {
        statusCode: 409,
        code: 'CAPABILITY_STATE_TRANSITION_INVALID'
      });
    }
    const evidenceReference = cleanText(input.evidenceReference, 1000);
    const evidenceHash = cleanText(input.evidenceHash, 128);
    const approvedBy = cleanText(input.approvedBy || identity.displayName || identity.accountId, 120);
    if (['verified', 'auto_open'].includes(status)
      && (!evidenceReference || !/^[a-f0-9]{64}$/i.test(evidenceHash) || !approvedBy)) {
      throw Object.assign(new Error('已验证或自动开放必须关联证据地址、SHA-256 和批准人'), {
        statusCode: 409,
        code: 'CAPABILITY_EVIDENCE_REQUIRED'
      });
    }
    if (status === 'auto_open' && currentStatus !== 'verified') {
      throw Object.assign(new Error('能力必须先完成已验证状态，才能自动开放'), {
        statusCode: 409,
        code: 'CAPABILITY_VERIFICATION_REQUIRED'
      });
    }
    const now = new Date().toISOString();
    if (!record) {
      record = { capabilityKey, createdAt: now };
      store.automationCapabilities.unshift(record);
    }
    Object.assign(record, {
      status,
      binding: input.binding && typeof input.binding === 'object' ? sanitizeBinding(input.binding) : sanitizeBinding(record.binding),
      evidenceReference: evidenceReference || record.evidenceReference || '',
      evidenceHash: evidenceHash || record.evidenceHash || '',
      approvedBy: ['verified', 'auto_open'].includes(status) ? approvedBy : (record.approvedBy || ''),
      approvedAt: status === 'auto_open' ? now : (record.approvedAt || ''),
      pausedReason: status === 'paused' ? cleanText(input.reason, 1000) : '',
      updatedBy: cleanText(identity.accountId, 120),
      updatedAt: now
    });
    return { capability: publicRecord(record) };
  });
}

module.exports = {
  CAPABILITY_STATES,
  applyCapabilityValidationStateInStore,
  listAutomationCapabilities,
  updateAutomationCapabilityState
};
