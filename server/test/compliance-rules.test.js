'use strict';

const assert = require('node:assert/strict');
const {
  buildScenarioCoverage,
  defaultComplianceCatalog,
  evaluateCompliance,
  validateComplianceCatalog
} = require('../../utils/compliance-rules');

const baseInvoice = {
  buyer: {
    companyName: '苏州测试购买方有限公司',
    taxNumber: '91320594MA21ABCD12'
  },
  seller: {
    companyName: '苏州测试销售方有限公司',
    taxNumber: '91320594MA21ABCD34'
  },
  items: [{
    name: '*现代服务*咨询服务费',
    amount: '1060.00',
    taxClassificationCode: '3040603990000000000',
    accountSubjectCode: '600101'
  }],
  taxPolicyVersion: 'cn-vat-2026-01',
  taxPolicySource: '中华人民共和国增值税法'
};

const digitalSpecial = evaluateCompliance({
  ...baseInvoice,
  invoiceType: '数电票（专用）'
});
assert.equal(digitalSpecial.blockingCount, 0);
assert.ok(digitalSpecial.warningCount >= 1);
assert.equal(digitalSpecial.canProceedToAutomation, true);

const paperSpecial = evaluateCompliance({
  ...baseInvoice,
  invoiceType: '增值税专用发票'
});
assert.equal(paperSpecial.blockingCount, 1);
assert.equal(paperSpecial.canProceedToAutomation, false);

const transport = evaluateCompliance({
  ...baseInvoice,
  invoiceType: '数电票（普通）',
  businessScenario: 'cargo_transport',
  businessTag: 'cargo_transport',
  scenarioFields: {
    transportVehicleType: '货车'
  }
});
assert.ok(transport.accountantReviewCount >= 1);
assert.ok(transport.checks.some((check) => check.ruleId === 'scenario-cargo_transport'));

const taxRateMismatch = evaluateCompliance({
  ...baseInvoice,
  invoiceType: '数电票（普通）',
  businessScenario: 'normal',
  items: [{
    ...baseInvoice.items[0],
    taxRate: '13%'
  }]
});
assert.ok(taxRateMismatch.accountantReviewCount >= 1);
assert.ok(taxRateMismatch.checks.some((check) => (
  check.ruleId === 'tax-policy-consistency'
  && check.status === 'review_required'
  && check.fieldPaths.includes('items.0.taxRate')
)));

const coverage = buildScenarioCoverage();
assert.equal(coverage.find((item) => item.key === 'construction').coverageState, 'ready');
assert.equal(coverage.find((item) => item.key === 'cargo_transport').coverageState, 'ready');
assert.equal(coverage.find((item) => item.key === 'real_estate_lease').coverageState, 'ready');
assert.equal(coverage.find((item) => item.key === 'vehicle').coverageState, 'ready');
assert.equal(coverage.find((item) => item.key === 'refined_oil').coverageState, 'manual_required');
assert.equal(coverage.find((item) => item.key === 'passenger_transport').coverageState, 'manual_required');
assert.equal(coverage.find((item) => item.key === 'toll').coverageState, 'manual_required');

const catalog = defaultComplianceCatalog();
const valid = validateComplianceCatalog(catalog);
assert.equal(valid.ok, true);
assert.ok(catalog.taxPolicyRules.some((rule) => rule.sources.some((source) => source.includes('c5247434'))));

const invalid = validateComplianceCatalog({
  ...catalog,
  rules: [{
    id: 'bad-rule',
    severity: 'blocking',
    effectiveStart: '2026-12-31',
    effectiveEnd: '2026-01-01',
    fieldKeys: ['notAField'],
    sourceIds: ['missing-source']
  }]
});
assert.equal(invalid.ok, false);
assert.ok(invalid.errors.some((message) => message.includes('未知来源')));
assert.ok(invalid.errors.some((message) => message.includes('有效期结束')));
assert.ok(invalid.errors.some((message) => message.includes('未知字段')));

console.log('compliance rules test passed');
