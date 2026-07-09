'use strict';

const assert = require('node:assert/strict');
const { compileAutomationFields } = require('../src/automation-field-compiler');
const { buildInvoiceSchema } = require('../../utils/invoice-schema');
const { validateInvoiceFields } = require('../../utils/invoice-validator');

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

for (const invoiceType of ['火车票', '航空运输电子客票行程单', '出租车发票']) {
  const capture = buildInvoiceSchema({ invoiceType, businessScenario: 'normal' });
  assert.equal(field(capture, 'form.companyName'), undefined);
  assert.equal(field(capture, 'seller.companyName'), undefined);
  assert.equal(field(capture, 'items.0.name'), undefined);
  assert.equal(field(capture, 'items.0.taxRate'), undefined);
  assert.ok(capture.fields.filter((item) => item.requiredLevel === 'blocking').every((item) => item.sampleTemplate));
}

const roll = buildInvoiceSchema({ invoiceType: '增值税普通发票（卷式）' });
assert.equal(field(roll, 'items.0.unit'), undefined);
assert.equal(field(roll, 'items.0.taxRate'), undefined);
assert.ok(field(roll, 'items.0.name'));
assert.ok(field(roll, 'items.0.taxAmount'));
assert.ok(field(roll, 'totals.amountWithTax'));

const digitalVehicle = buildInvoiceSchema({ invoiceType: '数电票（机动车）' });
for (const fieldPath of [
  'items.0.name', 'items.0.specification', 'items.0.unit', 'items.0.quantity', 'items.0.amount'
]) {
  assert.ok(field(digitalVehicle, fieldPath), fieldPath);
}
for (const invoiceType of ['机动车销售统一发票']) {
  const vehicle = buildInvoiceSchema({ invoiceType });
  assert.equal(field(vehicle, 'items.0.name'), undefined);
  assert.equal(field(vehicle, 'items.0.unit'), undefined);
  assert.equal(field(vehicle, 'items.0.quantity'), undefined);
  assert.ok(field(vehicle, 'items.0.taxRate'));
  assert.ok(field(vehicle, 'totals.amountWithTax'));
  assert.ok(field(vehicle, 'form.special.engineNumber'));
}
const usedVehicle = buildInvoiceSchema({ invoiceType: '二手车销售统一发票' });
assert.equal(field(usedVehicle, 'items.0.name'), undefined);
assert.equal(field(usedVehicle, 'items.0.taxRate'), undefined);
assert.equal(field(usedVehicle, 'items.0.taxAmount'), undefined);
assert.ok(field(usedVehicle, 'totals.amountWithTax'));
assert.equal(field(usedVehicle, 'form.special.usedVehicleTradeMode').requiredLevel, 'blocking');
assert.equal(field(usedVehicle, 'form.special.usedVehicleTradeMode').sampleVisibility, 'variant_selector');
assert.equal(field(usedVehicle, 'form.special.engineNumber'), undefined);

const toll = buildInvoiceSchema({ invoiceType: '数电票（通行费）' });
assert.equal(field(toll, 'form.special.tollTaxTreatment').requiredLevel, 'blocking');
assert.equal(field(toll, 'form.special.tollTaxTreatment').sampleVisibility, 'variant_selector');
assert.equal(field(toll, 'form.special.tollTaxTreatment').sampleTemplate, null);
assert.equal(field(toll, 'form.special.passDateStart').requiredLevel, 'blocking');
assert.equal(field(toll, 'form.special.passDateEnd').requiredLevel, 'blocking');
assert.equal(field(toll, 'form.special.tollEntry').sampleVisibility, 'workflow_only');
assert.equal(field(toll, 'form.special.tollExit').sampleVisibility, 'workflow_only');
assert.equal(field(toll, 'transport.vehicleType').requiredLevel, 'blocking');
assert.equal(field(toll, 'transport.vehicleNumber').requiredLevel, 'blocking');
assert.ok(field(toll, 'items.0.taxRate'));
assert.equal(field(toll, 'items.0.unit'), undefined);
assert.equal(field(toll, 'items.0.quantity'), undefined);
assert.equal(field(toll, 'items.0.unitPrice'), undefined);

const cargo = buildInvoiceSchema({ invoiceType: '数电票（普通）', businessScenario: 'cargo_transport' });
for (const key of ['noVehicleCarrierFlag', 'actualCarrierName', 'waybillNo']) {
  const mapped = field(cargo, `form.scenarioFields.${key}`);
  assert.equal(mapped.sampleVisibility, 'remark');
  assert.equal(mapped.sampleTemplate.embeddedIn, 'form.remark');
}
const lease = buildInvoiceSchema({ invoiceType: '数电票（普通）', businessScenario: 'real_estate_lease' });
for (const key of ['advanceRentAmount', 'depositAmount']) {
  const mapped = field(lease, `form.scenarioFields.${key}`);
  assert.equal(mapped.sampleVisibility, 'remark');
  assert.equal(mapped.sampleTemplate.embeddedIn, 'form.remark');
}
const agricultural = buildInvoiceSchema({
  invoiceType: '数电票（普通）',
  businessScenario: 'agricultural_purchase'
});
assert.equal(agricultural.partyRoleMode, 'reverse_purchase');
assert.equal(field(agricultural, 'seller.companyName').sampleTemplate.embeddedIn, 'form.companyName');
assert.equal(
  field(agricultural, 'form.scenarioFields.agriculturalSellerName').sampleTemplate.embeddedIn,
  'seller.companyName'
);
for (const key of [
  'agriculturalSellerPhone',
  'agriculturalSelfProducedFlag',
  'agriculturalInvoiceRegistrationFlag',
  'agriculturalLocalIssueFlag',
  'agriculturalSummaryIssueFlag'
]) {
  const workflowField = field(agricultural, `form.scenarioFields.${key}`);
  assert.equal(workflowField.sampleVisibility, 'workflow_only');
  assert.equal(workflowField.sampleTemplate, null);
}

assert.equal(field(buildInvoiceSchema({ invoiceType: '火车票' }), 'form.special.fare').requiredLevel, 'blocking');
assert.equal(field(buildInvoiceSchema({ invoiceType: '航空运输电子客票行程单' }), 'form.special.fare').requiredLevel, 'blocking');
const captureValidation = validateInvoiceFields({
  invoiceType: '火车票',
  special: {
    passengerName: '张三',
    trainNumber: 'G1234',
    departureStation: '苏州',
    arrivalStation: '上海',
    departureTime: '2026-07-15 09:00',
    fare: '100.00'
  }
}, [], {});
assert.deepEqual(captureValidation.blocking, []);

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
