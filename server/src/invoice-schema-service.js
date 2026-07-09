'use strict';

const { buildInvoiceSchema } = require('../../utils/invoice-schema');
const { readBusinessState } = require('./repositories/business-repository');
const {
  CAPABILITY_CATALOG_VERSION,
  buildInvoiceCapability,
  getProductCapabilityCatalog
} = require('./invoice-capability-service');
const { isSampleOnlyBuild } = require('./runtime-artifact-contract');
const sampleOnlyBuild = isSampleOnlyBuild();
const executionPermitService = sampleOnlyBuild ? null : require('./execution-permit-service');
const applyCapabilityValidationStateInStore = sampleOnlyBuild
  ? (_store, capability) => capability
  : require('./automation-capability-registry-service').applyCapabilityValidationStateInStore;
const { resolveSampleTemplateRef } = require('./sample-template-service');
const { getSampleTemplate } = require('../../utils/invoice-sample-template-config');
const { normalizeTollTaxTreatment } = require('./invoice-request-factory-runtime');
const { resolveSellerContextInStore } = require('./seller-profile-runtime');

async function getInvoiceSchema(input = {}, identity = {}) {
  const schema = buildInvoiceSchema({
    invoiceType: input.invoiceType,
    businessScenario: input.businessScenario
  });
  const store = await readBusinessState();
  const tenantId = String(identity.tenantId || input.tenantId || '');
  const sellerProfile = tenantId ? (resolveSellerContextInStore(store, tenantId).seller || {}) : {};
  const tollTaxTreatment = normalizeTollTaxTreatment({
    businessData: input.businessData || { tollTaxTreatment: input.tollTaxTreatment }
  }, schema.invoiceType, { required: false });
  const templateInput = {
    ...schema,
    seller: sellerProfile,
    businessData: tollTaxTreatment ? { tollTaxTreatment } : {}
  };
  const templateSelection = getSampleTemplate(templateInput);
  const sampleTemplateRef = {
    ...resolveSampleTemplateRef(templateInput),
    regionKey: templateSelection.regionKey || '',
    available: templateSelection.available !== false,
    selectionRequired: templateSelection.selectionRequired === true,
    unavailableReason: templateSelection.unavailableReason || ''
  };
  schema.sampleTemplateRef = sampleTemplateRef;
  schema.variantSelection = schema.invoiceType === '数电票（通行费）' ? {
    fieldPath: 'businessData.tollTaxTreatment',
    required: true,
    value: tollTaxTreatment,
    options: [
      { value: 'taxed', label: '征税' },
      { value: 'non_taxed', label: '不征税' }
    ]
  } : null;
  const capabilityInput = {
    ...input,
    tenantDailyUsedCents: sampleOnlyBuild ? 0 : (store.executionPermits || [])
      .filter((permit) => permit.tenantId === tenantId
        && permit.dayKey === executionPermitService.shanghaiDayKey()
        && permit.countsTowardAutoLimit === true
        && !['released', 'invalidated'].includes(permit.status))
      .reduce((total, permit) => total + Number(permit.amountCents || 0), 0)
  };
  return {
    schema,
    sampleTemplateRef,
    capabilityCatalogVersion: CAPABILITY_CATALOG_VERSION,
    capabilityCatalog: getProductCapabilityCatalog(),
    capability: applyCapabilityValidationStateInStore(
      store,
      buildInvoiceCapability(schema, capabilityInput, sellerProfile)
    )
  };
}

module.exports = {
  getInvoiceSchema
};
