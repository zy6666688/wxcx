'use strict';

const assert = require('node:assert/strict');
const { compileAutomationFields } = require('../src/automation-field-compiler');
const { buildInvoiceSchema } = require('../../utils/invoice-schema');

function field(schema, fieldPath) {
  return schema.fields.find((item) => item.fieldPath === fieldPath);
}

const digitalSpecial = buildInvoiceSchema({
  invoiceType: '数电票（专用）',
  businessScenario: 'normal'
});
assert.equal(field(digitalSpecial, 'form.bankAccount').requiredLevel, 'warning');
assert.equal(field(digitalSpecial, 'form.address').requiredLevel, 'warning');

const paperSpecial = buildInvoiceSchema({
  invoiceType: '增值税专用发票',
  businessScenario: 'normal'
});
assert.equal(field(paperSpecial, 'form.bankAccount').requiredLevel, 'blocking');
assert.equal(field(paperSpecial, 'form.address').requiredLevel, 'blocking');

const transport = buildInvoiceSchema({
  invoiceType: '数电票（普通）',
  businessScenario: 'cargo_transport'
});
assert.ok(field(transport, 'form.scenarioFields.transportVehicleType'));
assert.equal(field(transport, 'form.scenarioFields.transportVehicleNumber').rpaTarget.fieldKey, 'scenario.transportVehicleNumber');
assert.ok(field(transport, 'items.0.name').sampleTemplate);
assert.ok(field(transport, 'items.0.specification'));
assert.ok(field(transport, 'items.0.amount'));
assert.ok(field(transport, 'items.0.taxAmount'));
assert.ok(field(transport, 'transport.vehicleNumber'));

const automationFields = compileAutomationFields({
  invoiceType: '数电票（普通）',
  businessScenario: 'cargo_transport',
  buyer: {
    companyName: '测试购买方有限公司',
    taxNumber: '91320594MA21ABCD12'
  },
  seller: {
    companyName: '测试销售方有限公司',
    taxNumber: '91320594MA21ABCD34'
  },
  items: [{
    name: '*运输服务*运费',
    unit: '次',
    quantity: '1',
    unitPrice: '100.00',
    taxRate: '9%'
  }],
  totals: { amountWithTax: '109.00' },
  scenarioFields: {
    transportVehicleType: '货车',
    transportVehicleNumber: '苏E12345',
    departurePlace: '苏州',
    arrivalPlace: '上海',
    cargoName: '玻璃'
  }
});
assert.ok(automationFields.some((item) => item.fieldKey === 'buyer.companyName'));
assert.ok(automationFields.some((item) => item.fieldKey === 'scenario.transportVehicleNumber' && item.value === '苏E12345'));
assert.ok(automationFields.every((item) => item.fillTarget && item.fillTarget.label));

console.log('invoice schema test passed');
