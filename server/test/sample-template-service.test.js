const assert = require('node:assert/strict');
const { collectSampleTemplateStatus } = require('../src/sample-template-service');

const status = collectSampleTemplateStatus();
assert.equal(status.ok, true, JSON.stringify(status.issues));
assert.ok(status.templates.some((template) => template.key === 'rail' && template.assetExists));
assert.ok(status.types.some((type) => type.invoiceType === '火车票' && type.templateKey === 'rail'));
assert.ok(status.types.every((type) => type.unalignedFields.length === 0));

console.log('sample template service test passed');
