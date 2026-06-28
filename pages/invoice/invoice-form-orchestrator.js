'use strict';

const { buildSampleFieldPatch } = require('../../utils/sample-field-writeback');
const { getBusinessTags, getSpecialFieldDefinitions, getTypeConfig } = require('../../utils/invoice-types-config');
const { normalizeTaxRate } = require('../../utils/tax-rate');
const {
  getBusinessScenarioConfig,
  normalizeInvoiceKind,
  normalizeInvoiceMedium
} = require('../../utils/business-scenario-config');
const {
  applyScenarioDefaultsToItems,
  buildTaxStandardInfo,
  getAttachmentHint,
  getAvailableTaxRates,
  getInvoiceModeKey,
  getScenarioFieldsWithValues,
  mergeScenarioFieldsWithDefaults,
  patchTransportFromScenarioField
} = require('./invoice-page-model');

function buildInvoiceSchemaPatch(result = {}) {
  const schema = result.schema || null;
  return {
    invoiceSchema: schema,
    schemaFieldPaths: schema ? (schema.fields || []).map((field) => field.fieldPath) : []
  };
}

function buildSampleEditPatch(options = {}) {
  return buildSampleFieldPatch(options);
}

function buildInvoiceTypePatch(data = {}, invoiceType, options = {}) {
  const config = getTypeConfig(invoiceType);
  if (!config) return { error: '暂不支持该票据类型', patch: null };

  const taxRates = getAvailableTaxRates(invoiceType);
  const defaultTaxRate = normalizeTaxRate(config.defaultTaxRate) || taxRates[0] || '6%';
  const rateIndex = Math.max(taxRates.indexOf(defaultTaxRate), 0);
  const invoiceMedium = options.invoiceMedium
    ? normalizeInvoiceMedium(options.invoiceMedium)
    : normalizeInvoiceMedium('', invoiceType);
  const invoiceKind = options.invoiceKind
    ? normalizeInvoiceKind(options.invoiceKind)
    : normalizeInvoiceKind('', invoiceType);
  const patch = {
    'form.invoiceType': invoiceType,
    'form.invoiceMedium': invoiceMedium,
    'form.invoiceKind': invoiceKind,
    'form.taxRate': defaultTaxRate,
    taxRates,
    currentInvoiceModeKey: getInvoiceModeKey(invoiceMedium, invoiceKind),
    currentSpecialFields: getSpecialFieldDefinitions(invoiceType),
    businessTagOptions: getBusinessTags(invoiceType),
    businessTagLabel: '',
    showTransport: Boolean(config.showTransport),
    items: (data.items || []).map((item) => ({
      ...item,
      taxRate: defaultTaxRate,
      taxRateIndex: rateIndex
    }))
  };
  if (options.closeSelector) patch.typeSelectorVisible = false;
  if (options.resetSpecial) {
    patch['form.special'] = {};
    patch['form.businessTag'] = '';
  }
  return { patch };
}

function buildBusinessScenarioPatch(data = {}, businessScenario) {
  const scenario = getBusinessScenarioConfig(businessScenario);
  const scenarioFields = mergeScenarioFieldsWithDefaults(businessScenario, (data.form || {}).scenarioFields || {});
  return {
    'form.businessScenario': businessScenario,
    'form.businessTag': scenario.businessTag || '',
    'form.scenarioFields': scenarioFields,
    currentScenarioFields: getScenarioFieldsWithValues(businessScenario, scenarioFields),
    taxStandardInfo: buildTaxStandardInfo(data.taxStandards, businessScenario, scenarioFields),
    attachmentHint: getAttachmentHint(businessScenario),
    items: applyScenarioDefaultsToItems(data.items, businessScenario, scenarioFields)
  };
}

function buildScenarioFieldPatch(data = {}, field, value) {
  const businessScenario = (data.form || {}).businessScenario;
  const scenarioFields = {
    ...((data.form || {}).scenarioFields || {}),
    [field]: value
  };
  const patch = {
    [`form.scenarioFields.${field}`]: value,
    currentScenarioFields: getScenarioFieldsWithValues(businessScenario, scenarioFields),
    taxStandardInfo: buildTaxStandardInfo(data.taxStandards, businessScenario, scenarioFields)
  };
  if (field === 'area' || field === 'areaUnit' || /^agricultural(ProductName|Quantity|Unit|UnitPrice)$/.test(field)) {
    patch.items = applyScenarioDefaultsToItems(data.items, businessScenario, scenarioFields);
  }
  if (businessScenario === 'cargo_transport') {
    patch.transport = patchTransportFromScenarioField(data.transport, field, value);
  }
  return patch;
}

function buildFormFieldPatch(field, value) {
  return { [`form.${field}`]: value };
}

function buildSpecialFieldPatch(field, value) {
  return { [`form.special.${field}`]: value };
}

function buildItemFieldPatch(index, field, value) {
  return { [`items[${index}].${field}`]: value };
}

function buildTransportFieldPatch(field, value) {
  return { [`transport.${field}`]: value };
}

module.exports = {
  buildBusinessScenarioPatch,
  buildFormFieldPatch,
  buildInvoiceSchemaPatch,
  buildInvoiceTypePatch,
  buildItemFieldPatch,
  buildSampleEditPatch,
  buildScenarioFieldPatch,
  buildSpecialFieldPatch,
  buildTransportFieldPatch
};
