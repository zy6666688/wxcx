const assert = require('node:assert/strict');
const {
  applyScenarioDefaultsToItems,
  buildQuickGuide,
  createItem,
  getAttachmentHint,
  patchTransportFromScenarioField
} = require('../../pages/invoice/invoice-page-model');
const {
  buildBusinessScenarioPatch,
  buildInvoiceTypePatch,
  buildScenarioFieldPatch
} = require('../../pages/invoice/invoice-form-orchestrator');

const item = createItem('9%', ['6%', '9%']);
assert.equal(item.taxRate, '9%');
assert.equal(item.taxRateIndex, 1);

const leaseItems = applyScenarioDefaultsToItems([createItem('9%', ['9%'])], 'real_estate_lease', {
  areaUnit: '平方米',
  area: '120'
});
assert.equal(leaseItems[0].unit, '平方米');
assert.equal(leaseItems[0].quantity, '120');

assert.deepEqual(patchTransportFromScenarioField({}, 'transportVehicleNumber', '苏E12345'), {
  vehicleNumber: '苏E12345'
});
assert.ok(getAttachmentHint('cargo_transport').includes('运单'));

const typePatch = buildInvoiceTypePatch({ items: [createItem('6%', ['6%'])] }, '数电票（专用）', {
  resetSpecial: true,
  closeSelector: true
}).patch;
assert.equal(typePatch['form.invoiceType'], '数电票（专用）');
assert.equal(typePatch.typeSelectorVisible, false);
assert.deepEqual(typePatch['form.special'], {});

const scenarioPatch = buildBusinessScenarioPatch({
  form: { scenarioFields: {} },
  items: [createItem('9%', ['9%'])],
  taxStandards: {}
}, 'cargo_transport');
assert.equal(scenarioPatch['form.businessScenario'], 'cargo_transport');
assert.ok(Array.isArray(scenarioPatch.currentScenarioFields));

const fieldPatch = buildScenarioFieldPatch({
  form: { businessScenario: 'cargo_transport', scenarioFields: {} },
  transport: {},
  items: [createItem('9%', ['9%'])],
  taxStandards: {}
}, 'transportVehicleNumber', '苏E12345');
assert.equal(fieldPatch['form.scenarioFields.transportVehicleNumber'], '苏E12345');
assert.equal(fieldPatch.transport.vehicleNumber, '苏E12345');

const guide = buildQuickGuide({
  selectedCompanyId: '',
  form: {},
  items: [{ name: '咨询服务', quantity: '1', unitPrice: '100' }]
});
assert.equal(guide.active, 'buyer');

console.log('invoice page model test passed');
