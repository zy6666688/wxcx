const assert = require('node:assert/strict');
const {
  buildSampleFieldPatch
} = require('../../utils/sample-field-writeback');

const baseData = {
  form: {
    businessScenario: 'cargo_transport',
    companyName: '原购买方',
    scenarioFields: {}
  },
  transport: {},
  taxStandards: {},
  preview: {
    sampleTemplate: {
      fields: [
        { fieldPath: 'items.0.unitPrice' },
        { fieldPath: 'items.1.unitPrice' },
        { fieldPath: 'form.special.passengerName' },
        { fieldPath: 'form.scenarioFields.transportVehicleNumber' },
        { fieldPath: 'transport.vehicleNumber' }
      ]
    }
  },
  schemaFieldPaths: [
    'items.0.unitPrice',
    'form.special.passengerName',
    'form.scenarioFields.transportVehicleNumber',
    'transport.vehicleNumber',
    'form.drawer'
  ]
};

function patchFor(input) {
  return buildSampleFieldPatch({
    data: baseData,
    ...input,
    getScenarioFieldsWithValues: (_scenario, values) => values,
    buildTaxStandardInfo: (_standards, _scenario, values) => ({ values }),
    patchTransportFromScenarioField: (transport, field, value) => ({ ...transport, [field]: value })
  }).patch;
}

assert.deepEqual(patchFor({ fieldPath: 'items.0.unitPrice', value: '100' }), {
  'items[0].unitPrice': '100'
});
assert.deepEqual(patchFor({ fieldPath: 'items.1.unitPrice', value: '88' }), {
  'items[1].unitPrice': '88'
});
assert.deepEqual(patchFor({ fieldPath: 'form.special.passengerName', value: '张三' }), {
  'form.special.passengerName': '张三'
});
assert.deepEqual(patchFor({ fieldPath: 'transport.vehicleNumber', value: '苏E12345' }), {
  'transport.vehicleNumber': '苏E12345'
});
assert.equal(patchFor({ fieldPath: 'form.notAllowed', value: 'x' }), null);
assert.equal(patchFor({ fieldPath: 'items.9.notInSchema', value: 'x' }), null);

const scenarioPatch = patchFor({
  fieldPath: 'form.scenarioFields.transportVehicleNumber',
  value: '苏E12345'
});
assert.equal(scenarioPatch['form.scenarioFields.transportVehicleNumber'], '苏E12345');
assert.equal(scenarioPatch.currentScenarioFields.transportVehicleNumber, '苏E12345');
assert.equal(scenarioPatch.taxStandardInfo.values.transportVehicleNumber, '苏E12345');
assert.equal(scenarioPatch.transport.transportVehicleNumber, '苏E12345');

console.log('sample field writeback test passed');
