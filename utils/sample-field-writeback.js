'use strict';

const {
  isInvoiceSchemaFieldPath,
  isTemplateOnlyFieldPath
} = require('./invoice-schema');

function legacySampleFieldPath(field, index) {
  if (!field) return '';
  if (field.startsWith('item.')) return `items.${Number(index || 0)}.${field.split('.')[1]}`;
  if (field.startsWith('scenario.')) return `form.scenarioFields.${field.split('.')[1]}`;
  if (field === 'companyName' || field === 'taxNumber' || field === 'remark') return `form.${field}`;
  return '';
}

function sampleFieldAllowed(path, templateFields = [], schemaFieldPaths = []) {
  const inTemplate = (templateFields || []).some((item) => item.fieldPath === path);
  if (!inTemplate) return false;
  if (!(schemaFieldPaths || []).length) return true;
  return isInvoiceSchemaFieldPath(schemaFieldPaths, path) || isTemplateOnlyFieldPath(path);
}

function buildSampleFieldPatch(input = {}) {
  const {
    data = {},
    field = '',
    fieldPath = '',
    index = 0,
    value = '',
    getScenarioFieldsWithValues,
    buildTaxStandardInfo,
    patchTransportFromScenarioField
  } = input;
  const path = fieldPath || legacySampleFieldPath(field, index);
  if (!path) return { path: '', patch: null };
  if (fieldPath && !sampleFieldAllowed(
    path,
    (((data.preview || {}).sampleTemplate || {}).fields || []),
    data.schemaFieldPaths || []
  )) {
    return { path, patch: null };
  }
  const patch = {};
  const parts = path.split('.');
  if (parts[0] === 'items') {
    patch[`items[${Number(parts[1])}].${parts[2]}`] = value;
  } else if (path.startsWith('form.special.')) {
    patch[`form.special.${parts[2]}`] = value;
  } else if (path.startsWith('form.scenarioFields.')) {
    const scenarioField = parts[2];
    const scenarioFields = {
      ...((data.form || {}).scenarioFields || {}),
      [scenarioField]: value
    };
    patch[`form.scenarioFields.${scenarioField}`] = value;
    if (typeof getScenarioFieldsWithValues === 'function') {
      patch.currentScenarioFields = getScenarioFieldsWithValues((data.form || {}).businessScenario, scenarioFields);
    }
    if (typeof buildTaxStandardInfo === 'function') {
      patch.taxStandardInfo = buildTaxStandardInfo(data.taxStandards, (data.form || {}).businessScenario, scenarioFields);
    }
    if (typeof patchTransportFromScenarioField === 'function') {
      patch.transport = patchTransportFromScenarioField(data.transport, scenarioField, value);
    }
  } else if (parts[0] === 'transport') {
    patch[`transport.${parts[1]}`] = value;
  } else if (path === 'form.drawer') {
    patch['sellerProfile.drawer'] = value;
  } else if (parts[0] === 'form' && Object.prototype.hasOwnProperty.call(data.form || {}, parts[1])) {
    patch[`form.${parts[1]}`] = value;
  }
  return { path, patch: Object.keys(patch).length ? patch : null };
}

module.exports = {
  buildSampleFieldPatch,
  legacySampleFieldPath,
  sampleFieldAllowed
};
