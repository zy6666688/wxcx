'use strict';

const assert = require('node:assert/strict');
const {
  buildScenarioCoverage,
  defaultComplianceCatalog,
  evaluateCompliance,
  validateComplianceCatalog
} = require('../../utils/compliance-rules');
const { validateRequiredTaxPolicyBaseline } = require('../src/compliance-service');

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
    name: '*生产生活服务*咨询服务费',
    amount: '1060.00',
    taxClassificationCode: '3040603990000000000',
    taxClassificationName: '生产生活服务',
    accountSubjectCode: '600101'
  }],
  taxPolicyVersion: 'cn-vat-2026-02',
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

const conflictedLeasePolicy = evaluateCompliance({
  ...baseInvoice,
  invoiceType: '数电票（普通）',
  sellerTaxpayerType: 'small_scale',
  taxMethod: 'simple',
  businessScenario: 'real_estate_lease',
  scenarioFields: { leaseType: '商铺' },
  items: [{ ...baseInvoice.items[0], name: '*经营租赁*不动产租赁服务', taxRate: '5%' }]
});
const conflictedLeaseCheck = conflictedLeasePolicy.checks.find((check) => check.ruleId === 'tax-policy-consistency');
assert.equal(conflictedLeaseCheck.status, 'review_required');
assert.equal(conflictedLeaseCheck.policy.verificationStatus, 'conflict');
assert.equal(conflictedLeaseCheck.policy.expectedTaxRate, '3%');
assert.ok(conflictedLeaseCheck.fieldPaths.includes('items.0.taxRate'));
assert.ok(conflictedLeaseCheck.fieldPaths.includes('taxPolicyVerificationStatus'));

const exemptTreatment = evaluateCompliance({
  ...baseInvoice,
  invoiceType: '鏁扮數绁紙鏅€氾級',
  items: [{
    ...baseInvoice.items[0],
    taxRate: '0%',
    taxTreatmentCode: 'exempt',
    taxTreatmentLabel: '免税',
    taxTreatmentReviewRequired: true
  }]
});
assert.ok(exemptTreatment.accountantReviewCount >= 1);
assert.ok(exemptTreatment.checks.some((check) => (
  check.ruleId === 'tax-treatment-accountant-review'
  && check.status === 'review_required'
  && check.fieldPaths.includes('items.0.taxTreatmentCode')
)));
assert.equal(exemptTreatment.canProceedToAutomation, true);
assert.equal(exemptTreatment.canProceedToRealSubmit, false);

const zeroPercentNormal = evaluateCompliance({
  ...baseInvoice,
  invoiceType: '鏁扮數绁紙鏅€氾級',
  items: [{
    ...baseInvoice.items[0],
    taxRate: '0%',
    taxTreatmentCode: 'normal',
    taxTreatmentReviewRequired: false
  }]
});
assert.ok(zeroPercentNormal.checks.some((check) => (
  check.ruleId === 'tax-treatment-accountant-review'
  && check.status === 'passed'
)));

const highRiskText = evaluateCompliance({
  ...baseInvoice,
  invoiceType: '鏁扮數绁紙鏅€氾級',
  businessScenario: 'real_estate_lease',
  items: [{
    ...baseInvoice.items[0],
    name: '*经营租赁*不动产租赁服务'
  }]
});
assert.ok(highRiskText.checks.some((check) => (
  check.ruleId === 'tax-treatment-accountant-review'
  && check.status === 'review_required'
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
assert.equal(validateRequiredTaxPolicyBaseline(catalog).ok, true);
const prematureVerifiedCatalog = structuredClone(catalog);
prematureVerifiedCatalog.taxPolicyRules.find((rule) => rule.id === 'small-scale-real-estate-lease-2026').verificationStatus = 'verified';
assert.ok(validateRequiredTaxPolicyBaseline(prematureVerifiedCatalog).errors.some((message) => message.includes('签字前必须保持 conflict')));
assert.ok(catalog.taxPolicyRules.some((rule) => rule.sources.some((source) => source.includes('c5247434'))));
assert.ok(catalog.taxPolicyRules.every((rule) => Array.isArray(rule.sourceDetails) && rule.sourceDetails.length));
assert.ok(catalog.taxPolicyRules.every((rule) => typeof rule.reviewRequired === 'boolean'));
assert.ok(catalog.taxPolicyRules.every((rule) => rule.sourceDetails.every((source) => (
  source.id && source.title && source.issuer && source.url && source.effectiveStart && source.effectiveEnd && source.verifiedAt
))));
assert.ok(Object.values(catalog.sources).some((source) => source.url.includes('c5247431')));
assert.ok(Object.values(catalog.sources).some((source) => source.url.includes('t20260625_434980')));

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
