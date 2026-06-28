'use strict';

const assert = require('assert');
const { getAllTypes } = require('../../utils/invoice-types-config');
const {
  getSampleTemplate,
  listSampleTemplateIssues
} = require('../../utils/invoice-sample-template-config');

function run() {
  assert.deepEqual(listSampleTemplateIssues(), []);
  getAllTypes().forEach((type) => {
    const template = getSampleTemplate({
      invoiceType: type.key,
      layoutTemplate: type.group,
      buyer: { companyName: '测试购买方', taxNumber: '913200000000000000' },
      items: [
        { name: '服务费A', unitPrice: '100.00' },
        { name: '服务费B', unitPrice: '88.00' }
      ],
      special: {},
      transport: {},
      scenarioFields: {}
    });
    assert.ok(template.imageUrl.includes('/assets/'), type.key);
    assert.ok(template.fields.length > 0, type.key);
  });
  const roll = getSampleTemplate({
    invoiceType: '增值税普通发票（卷式）',
    buyer: {},
    items: [
      { name: '服务费A', unitPrice: '100.00' },
      { name: '服务费B', unitPrice: '88.00' }
    ],
    special: {},
    transport: {},
    scenarioFields: {}
  });
  assert.ok(roll.fields.some((field) => field.fieldPath === 'items.1.unitPrice'));
  assert.equal(roll.fields.filter((field) => field.fieldPath.endsWith('.taxAmount')).length, 1);
}

run();
console.log('invoice sample template test passed');
