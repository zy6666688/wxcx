'use strict';

const assert = require('node:assert/strict');
const {
  buildIssuerComplianceAgentVerdict,
  complianceSnapshotHash
} = require('../src/compliance-service');
const { evaluateCompliance } = require('../../utils/compliance-rules');

const baseRequest = {
  invoiceType: '数电票（普通）',
  buyer: {
    companyName: '苏州测试购买方有限公司',
    taxNumber: '91320594MA21ABCD12'
  },
  seller: {
    companyName: '苏州测试销售方有限公司',
    taxNumber: '91320594MA21ABCD34'
  },
  buyerMeta: { verified: true },
  sellerTaxpayerType: 'general',
  taxMethod: 'general',
  businessScenario: 'normal',
  items: [{
    name: '*现代服务*咨询服务费',
    amount: '1060.00',
    taxRate: '6%',
    taxClassificationCode: '3040603990000000000',
    accountSubjectCode: '600101'
  }],
  totalAmount: '1060.00'
};

const reviewEvaluation = evaluateCompliance(baseRequest);
const reviewVerdict = buildIssuerComplianceAgentVerdict(baseRequest, reviewEvaluation);
assert.equal(reviewVerdict.status, 'accountant_review_required');
assert.equal(reviewVerdict.ruleVersion, 'cn-js-suzhou-invoice-2026-01');
assert.ok(reviewVerdict.sourceIds.includes('js_vat_transition_2026'));

const approvedRequest = {
  ...baseRequest,
  complianceReview: {
    status: 'approved',
    snapshotHash: complianceSnapshotHash(reviewEvaluation)
  }
};
const approvedVerdict = buildIssuerComplianceAgentVerdict(approvedRequest, reviewEvaluation);
assert.equal(approvedVerdict.status, 'passed');

const paperSpecial = {
  ...baseRequest,
  invoiceType: '增值税专用发票'
};
const blockedVerdict = buildIssuerComplianceAgentVerdict(paperSpecial, evaluateCompliance(paperSpecial));
assert.equal(blockedVerdict.status, 'blocked');

const changedVerdict = buildIssuerComplianceAgentVerdict({
  ...approvedRequest,
  totalAmount: '2060.00'
}, reviewEvaluation);
assert.notEqual(changedVerdict.snapshotHash, approvedVerdict.snapshotHash);

console.log('issuer compliance agent test passed');
