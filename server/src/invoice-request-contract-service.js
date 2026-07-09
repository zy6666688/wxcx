'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { buildInvoiceSchema } = require('../../utils/invoice-schema');
const { getSampleTemplate } = require('../../utils/invoice-sample-template-config');
const { resolveSampleTemplateRef } = require('./sample-template-service');
const {
  assertSampleTemplateAvailable,
  buildSampleSnapshot,
  hashSampleSnapshot
} = require('./invoice-request-factory-runtime');
const { updateBusinessState } = require('./repositories/business-repository');
const {
  SCHEMA_CONTRACT_VERSION,
  buildInvoiceCapability,
  inferEntryMode,
  stableHash
} = require('./invoice-capability-service');
const { isSampleOnlyBuild } = require('./runtime-artifact-contract');
const sampleOnlyBuild = isSampleOnlyBuild();
const executionPermitService = sampleOnlyBuild ? null : require('./execution-permit-service');
const applyCapabilityValidationStateInStore = sampleOnlyBuild
  ? (_store, capability) => capability
  : require('./automation-capability-registry-service').applyCapabilityValidationStateInStore;
const { isSampleOnly } = require('./product-mode');

const SAMPLE_CONTRACT_VERSION = 'invoice-sample-2026-07-v1';
const SAMPLE_ASSET_ROOT = path.resolve(__dirname, '..', 'public');

function sampleFields(request = {}) {
  return {
    productMode: request.productMode || '',
    taxClassificationCatalog: request.taxClassificationCatalog || {},
    invoiceType: request.invoiceType || '',
    invoiceMedium: request.invoiceMedium || '',
    invoiceKind: request.invoiceKind || '',
    businessScenario: request.businessScenario || 'normal',
    partyRoleMode: request.partyRoleMode || '',
    scenarioFields: request.scenarioFields || {},
    businessData: request.businessData || {},
    regionKey: request.regionKey || '',
    priceMode: request.priceMode || '',
    includeTax: request.includeTax !== false,
    buyer: request.buyer || {},
    seller: request.seller || {},
    sellerVerification: request.sellerVerification || {},
    sellerSourceId: request.sellerSourceId || '',
    sellerSourceHash: request.sellerSourceHash || '',
    items: request.items || [],
    totals: {
      amountWithoutTax: request.totalWithoutTax || '',
      taxAmount: request.totalTax || '',
      amountWithTax: request.totalAmount || '',
      uppercaseAmount: request.totalUppercase || ''
    },
    remark: request.remark || '',
    special: request.special || {},
    transport: request.transport || {}
  };
}

function resolveSampleAssetPath(imagePath = '') {
  const relativePath = String(imagePath || '').trim().replace(/^[/\\]+/, '');
  if (!relativePath) return null;
  const filePath = path.resolve(SAMPLE_ASSET_ROOT, relativePath);
  const rootPrefix = `${SAMPLE_ASSET_ROOT}${path.sep}`.toLowerCase();
  return filePath.toLowerCase().startsWith(rootPrefix) ? filePath : null;
}

function sampleImageContract(imagePath = '') {
  const filePath = resolveSampleAssetPath(imagePath);
  const exists = Boolean(filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile());
  return {
    imageSha256: exists
      ? crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
      : '',
    imageMissingKey: exists ? '' : `missing:${String(imagePath || '')}`
  };
}

function compactTemplate(template = {}) {
  return {
    key: template.key || '',
    variantKey: template.variantKey || '',
    regionKey: template.regionKey || '',
    available: template.available !== false,
    selectionRequired: template.selectionRequired === true,
    unavailableReason: template.unavailableReason || '',
    partyRoleMode: template.partyRoleMode || 'standard_sale',
    usedVehicleTradeMode: template.usedVehicleTradeMode || '',
    fixedValues: { ...(template.fixedValues || {}) },
    valueSources: { ...(template.valueSources || {}) },
    projectionRules: (template.projectionRules || []).map((rule) => ({
      ...rule,
      acceptedCurrentValues: [...(rule.acceptedCurrentValues || [])]
    })),
    projectionIssues: (template.projectionIssues || []).map((issue) => ({ ...issue })),
    imagePath: template.imagePath || '',
    ...sampleImageContract(template.imagePath),
    backgroundStatus: template.backgroundStatus || 'unverified',
    backgroundReasons: [...(template.backgroundReasons || [])],
    coordinateUnit: template.coordinateUnit || 'mm',
    page: { ...(template.page || {}) },
    fieldAliases: Object.fromEntries(Object.entries(template.fieldAliases || {}).sort(([left], [right]) => (
      left.localeCompare(right)
    ))),
    remarkMetadata: template.remarkMetadata ? {
      scenarioLabel: template.remarkMetadata.scenarioLabel || '',
      fields: (template.remarkMetadata.fields || []).map((field) => ({ ...field }))
    } : null,
    fields: (template.fields || []).map((field) => ({
      fieldPath: field.fieldPath,
      label: field.label || '',
      coordinateUnit: field.coordinateUnit || template.coordinateUnit || 'mm',
      coordinateSource: field.coordinateSource || '',
      coordinateReviewStatus: field.coordinateReviewStatus || '',
      x: field.x,
      y: field.y,
      w: field.w,
      h: field.h,
      layoutPercent: { ...(field.layoutPercent || {}) },
      align: field.align || '',
      inputType: field.inputType || 'text',
      editable: field.editable === true
    }))
  };
}

function redCapabilityInput(store, request) {
  const special = request.special || {};
  const original = special.originalInvoiceRequestId
    ? (store.invoiceRequests || []).find((item) => item.id === special.originalInvoiceRequestId)
    : null;
  const lifecycle = special.lifecycleActionId
    ? (store.invoiceLifecycleActions || []).find((item) => item.id === special.lifecycleActionId)
    : null;
  return {
    actionType: 'red',
    redLetterMode: special.mode || (lifecycle && lifecycle.mode) || 'full',
    originalIssuedBySystem: Boolean(original && original.status === 'issued'),
    counterpartyConfirmationRequired: Boolean(lifecycle && lifecycle.requiresCounterpartyConfirmation)
  };
}

function freezeInvoiceRequestSnapshot(store, request, options = {}) {
  const entryMode = inferEntryMode(request, options.entryMode || request.entryMode);
  const schema = buildInvoiceSchema({
    invoiceType: request.invoiceType,
    businessScenario: request.businessScenario
  });
  const sellerProfile = request.seller || ((store.sellerProfiles || {})[request.tenantId]) || {};
  const actionInput = entryMode === 'red_letter' ? redCapabilityInput(store, request) : { actionType: 'blue' };
  const previousState = request.sampleContractState || {};
  const capability = applyCapabilityValidationStateInStore(store, buildInvoiceCapability(schema, {
    ...actionInput,
    entryMode,
    amount: request.totalAmount,
    tenantDailyUsedCents: sampleOnlyBuild ? 0 : (store.executionPermits || [])
      .filter((permit) => permit.tenantId === request.tenantId
        && permit.invoiceRequestId !== request.id
        && permit.dayKey === executionPermitService.shanghaiDayKey()
        && permit.countsTowardAutoLimit === true
        && !['released', 'invalidated'].includes(permit.status))
      .reduce((total, permit) => total + Number(permit.amountCents || 0), 0),
    previousCapabilityKey: previousState.capabilityKey || ''
  }, sellerProfile));
  const template = assertSampleTemplateAvailable(request);
  request.partyRoleMode = template.partyRoleMode || schema.partyRoleMode || 'standard_sale';
  const sampleTemplateRef = resolveSampleTemplateRef(request);
  const templateContract = compactTemplate(template);
  const templateHash = stableHash(templateContract);
  const schemaHash = capability.binding.schemaHash;
  const ruleVersion = capability.binding.rulesVersion;
  const ruleHash = stableHash({
    ruleVersion,
    taxPolicyVersion: request.taxPolicyVersion || '',
    taxPolicyRuleId: request.taxPolicyRuleId || ''
  });
  const fieldHash = stableHash(sampleFields(request));
  const fieldChanged = Boolean(previousState.fieldHash && previousState.fieldHash !== fieldHash);
  const capabilityChanged = Boolean(
    previousState.capabilityKey && previousState.capabilityKey !== capability.capabilityKey
  );
  const templateChanged = Boolean(
    previousState.templateContractSha256
    && (previousState.templateContractSha256 !== sampleTemplateRef.contractSha256
      || previousState.evidenceBundleSha256 !== (sampleTemplateRef.evidenceBundleSha256 || ''))
  );
  const invalidated = fieldChanged || capabilityChanged || templateChanged;
  const previousRevision = Number(previousState.revision || 0);
  let revision = Math.max(
    1,
    Number(request.sampleRevision || 0),
    Number((request.sampleSnapshot || {}).revision || (request.sampleSnapshot || {}).version || 0),
    previousRevision
  );
  if (invalidated && revision <= previousRevision) revision += 1;
  const now = new Date().toISOString();
  const frozenAt = invalidated || !previousState.frozenAt ? now : previousState.frozenAt;
  const legacySnapshot = buildSampleSnapshot({ ...request, sampleRevision: revision });

  request.entryMode = entryMode;
  request.sampleRevision = revision;
  const sampleSnapshot = {
    ...legacySnapshot,
    version: revision,
    revision,
    contractVersion: SAMPLE_CONTRACT_VERSION,
    templateVersion: templateHash,
    schemaVersion: SCHEMA_CONTRACT_VERSION,
    ruleVersion,
    fieldHash,
    capabilityKey: capability.capabilityKey,
    templateKey: sampleTemplateRef.templateKey,
    variantKey: sampleTemplateRef.variantKey,
    regionKey: request.regionKey || sampleTemplateRef.regionKey || '',
    contractSha256: sampleTemplateRef.contractSha256,
    evidenceBundleSha256: sampleTemplateRef.evidenceBundleSha256 || '',
    partyRoleMode: template.partyRoleMode || legacySnapshot.partyRoleMode || 'standard_sale',
    sampleTemplateRef,
    templateContract,
    template: {
      key: template.key,
      variantKey: sampleTemplateRef.variantKey,
      contractSha256: sampleTemplateRef.contractSha256,
      evidenceBundleSha256: sampleTemplateRef.evidenceBundleSha256 || '',
      version: templateHash,
      hash: templateHash
    },
    schema: { version: SCHEMA_CONTRACT_VERSION, hash: schemaHash },
    rule: { version: ruleVersion, hash: ruleHash },
    frozenAt
  };
  sampleSnapshot.snapshotHash = hashSampleSnapshot(sampleSnapshot);
  request.sampleSnapshot = sampleSnapshot;
  request.sampleContractState = {
    revision,
    fieldHash,
    snapshotHash: sampleSnapshot.snapshotHash,
    capabilityKey: capability.capabilityKey,
    templateVersion: templateHash,
    templateVariantKey: sampleTemplateRef.variantKey,
    templateContractSha256: sampleTemplateRef.contractSha256,
    evidenceBundleSha256: sampleTemplateRef.evidenceBundleSha256 || '',
    schemaVersion: SCHEMA_CONTRACT_VERSION,
    ruleVersion,
    frozenAt
  };
  if (request.billingReservationId === undefined) request.billingReservationId = '';
  if (invalidated) {
    if (!sampleOnlyBuild) executionPermitService.invalidateStaleReservedPermitsInStore(store, request);
    request.billingReservationId = '';
    request.executionPrecheckRequired = true;
    request.contractInvalidation = {
      reasonCodes: [
        ...(fieldChanged ? ['SAMPLE_FIELDS_CHANGED'] : []),
        ...(capabilityChanged ? ['CAPABILITY_VERSION_CHANGED'] : []),
        ...(templateChanged ? ['SAMPLE_TEMPLATE_CHANGED'] : [])
      ],
      invalidatedAt: now
    };
  } else if (request.executionPrecheckRequired === undefined) {
    request.executionPrecheckRequired = capability.precheckRequired;
  }
  const sellerPending = request.sellerVerification?.status === 'pending';
  const sampleOnly = isSampleOnly() || request.productMode === 'sample_only';
  request.executionDecision = {
    ...capability,
    ...(sellerPending ? {
      mode: 'unavailable',
      realIssueAvailable: false,
      reason: 'SELLER_PROFILE_UNVERIFIED',
      reasonCodes: Array.from(new Set([
        ...(capability.reasonCodes || []),
        'SELLER_PROFILE_UNVERIFIED'
      ]))
    } : sampleOnly ? {
      mode: 'capture_only',
      realIssueAvailable: false,
      reason: 'PRODUCT_SAMPLE_ONLY',
      reasonCodes: Array.from(new Set([
        ...(capability.reasonCodes || []),
        'PRODUCT_SAMPLE_ONLY'
      ]))
    } : {}),
    decidedAt: now,
    sampleRevision: revision,
    sampleSnapshotHash: sampleSnapshot.snapshotHash
  };
  return { request, capability, fieldChanged, capabilityChanged, templateChanged, invalidated };
}

async function applyInvoiceRequestContract(identity, requestId, options = {}) {
  return updateBusinessState((store) => {
    const request = (store.invoiceRequests || []).find((item) => (
      item.id === requestId
      && item.tenantId === identity.tenantId
      && (!options.requireAccount || item.accountId === identity.accountId)
    ));
    if (!request) {
      throw Object.assign(new Error('开票申请不存在'), { statusCode: 404, code: 'INVOICE_REQUEST_NOT_FOUND' });
    }
    const result = freezeInvoiceRequestSnapshot(store, request, options);
    request.updatedAt = request.updatedAt || new Date().toISOString();
    return result;
  }, {
    directScope: {
      client: options.repositoryClient,
      tenantId: identity.tenantId,
      requestId,
      readCollections: [
        'invoiceRequests', 'invoiceLifecycleActions', 'executionPermits', 'sellerProfiles'
      ],
      writeCollections: ['invoiceRequests']
    }
  });
}

module.exports = {
  SAMPLE_CONTRACT_VERSION,
  applyInvoiceRequestContract,
  freezeInvoiceRequestSnapshot,
  sampleFields
};
