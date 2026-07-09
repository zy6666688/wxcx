const {
  buildInvoiceSchema,
  readInvoiceSchemaValue
} = require('../../utils/invoice-schema');

function text(value) {
  return String(value || '').trim();
}

function addField(fields, input) {
  const value = text(input.value);
  if (!value && !input.required) return;
  fields.push({
    fieldKey: input.fieldKey,
    label: input.label,
    value,
    required: Boolean(input.required),
    invoiceScenario: input.invoiceScenario || 'base',
    source: input.source || 'automation-payload',
    validationRule: input.validationRule || 'nonEmpty',
    fillTarget: input.fillTarget || {
      label: input.label,
      placeholder: input.label,
      ocrAnchor: input.label
    }
  });
}

function valueForRpaField(payload, field) {
  const fieldKey = field.rpaTarget && field.rpaTarget.fieldKey;
  const buyer = payload.buyer || {};
  if (fieldKey === 'buyer.addressPhone') return [buyer.address, buyer.phone].filter(Boolean).join(' ');
  if (fieldKey === 'buyer.bankAccount') return [buyer.bankName, buyer.bankAccount].filter(Boolean).join(' ');
  if (fieldKey && fieldKey.startsWith('scenario.')) {
    const key = fieldKey.replace(/^scenario\./, '');
    return (payload.scenarioFields || {})[key] || (payload.transport || {})[key] || readInvoiceSchemaValue(payload, field.fieldPath);
  }
  if (fieldKey && fieldKey.startsWith('special.')) {
    return (payload.special || {})[fieldKey.replace(/^special\./, '')] || readInvoiceSchemaValue(payload, field.fieldPath);
  }
  const itemMatch = String(fieldKey || '').match(/^items\.(\d+)\.(.+)$/);
  if (itemMatch) {
    const item = (payload.items || [])[Number(itemMatch[1])] || {};
    if (itemMatch[2] === 'unitPrice') return item.unitPrice || item.enteredUnitPrice;
    return item[itemMatch[2]];
  }
  return readInvoiceSchemaValue(payload, field.fieldPath);
}

function compileAutomationFields(payload = {}) {
  const fields = [];
  const seen = new Set();
  const schema = buildInvoiceSchema({
    invoiceType: payload.invoiceType,
    businessScenario: payload.businessScenario
  });
  schema.fields.forEach((field) => {
    const target = field.rpaTarget || {};
    if (!target.fieldKey || seen.has(target.fieldKey)) return;
    seen.add(target.fieldKey);
    addField(fields, {
      fieldKey: target.fieldKey,
      label: target.label || field.label,
      value: valueForRpaField(payload, field),
      required: field.requiredLevel === 'blocking',
      invoiceScenario: payload.businessScenario || 'base',
      source: field.owner || 'schema',
      validationRule: target.fieldKey === 'totals.amountWithTax' ? 'money' : 'nonEmpty',
      fillTarget: {
        label: target.label || field.label,
        placeholder: target.label || field.label,
        ocrAnchor: target.label || field.label
      }
    });
  });
  (payload.items || []).slice(1).forEach((item, offset) => {
    const index = offset + 1;
    const prefix = `items.${index}`;
    addField(fields, { fieldKey: `${prefix}.name`, label: `项目${index + 1}名称`, value: item.name, required: true, source: 'item' });
    addField(fields, { fieldKey: `${prefix}.unit`, label: `项目${index + 1}单位`, value: item.unit, source: 'item' });
    addField(fields, { fieldKey: `${prefix}.quantity`, label: `项目${index + 1}数量`, value: item.quantity, required: true, source: 'item' });
    addField(fields, { fieldKey: `${prefix}.unitPrice`, label: `项目${index + 1}单价`, value: item.unitPrice || item.enteredUnitPrice, required: true, source: 'item' });
    addField(fields, { fieldKey: `${prefix}.taxRate`, label: `项目${index + 1}税率`, value: item.taxRate, required: true, source: 'item' });
  });
  if (payload.sourceChannel === 'red_letter') {
    addField(fields, {
      fieldKey: 'blueInvoice.number',
      label: '蓝字发票号码',
      value: payload.special && payload.special.originalInvoiceNumber,
      required: true,
      source: 'red-letter'
    });
    addField(fields, {
      fieldKey: 'redLetter.reason',
      label: '红冲原因',
      value: payload.special && payload.special.reason,
      required: true,
      source: 'red-letter'
    });
  }

  return fields;
}

module.exports = {
  compileAutomationFields,
  valueForRpaField
};
