const assert = require('node:assert/strict');
const {
  buildSubmissionChecks,
  groupSubmissionChecks,
  summarizeSubmissionChecks
} = require('../../utils/invoice-submission-safety');

function find(checks, key) {
  return checks.find((item) => item.key === key);
}

function run() {
  const checks = buildSubmissionChecks({
    form: {
      invoiceType: '数电票（普通）',
      headerType: 'company',
      companyName: '蓝鲸财税有限公司',
      taxNumber: '913200000000000000'
    },
    sellerProfile: {
      companyName: '测试销售方',
      taxNumber: '913200000000000001'
    },
    items: [{
      name: '*现代服务*咨询服务费',
      unit: '项',
      quantity: '1',
      unitPrice: '100.00',
      taxRate: '6%'
    }],
    attachments: [],
    selectedCompanyId: '913200000000000000',
    searchSourceLabel: '企业查询',
    totalAmount: '106.00',
    quality: {
      errors: [],
      warnings: ['第 1 条明细未匹配税收分类编码或会计科目，请开票员确认']
    }
  });

  assert.equal(find(checks, 'buyer_identity').group, 'system_hint');
  assert.equal(find(checks, 'materials').group, 'boss_fact');
  assert.equal(find(checks, 'materials').ackRequired, true);
  assert.equal(find(checks, 'boss_fact_confirmation').group, 'boss_fact');
  assert.equal(find(checks, 'boss_fact_confirmation').ackRequired, true);
  assert.equal(find(checks, 'sample_quality_warning_1').group, 'accountant_review');
  assert.equal(find(checks, 'sample_quality_warning_1').owner, 'accountant');

  const summary = summarizeSubmissionChecks(checks);
  assert.equal(summary.blockingCount, 0);
  assert.equal(summary.customerAckRequiredCount, 2);
  assert.equal(summary.accountantReviewCount, 1);
  assert.equal(summary.canSubmit, true);
  assert.equal(summary.canProceedToRealSubmit, false);

  const groups = groupSubmissionChecks(checks);
  assert.equal(groups.find((item) => item.key === 'required').count, 0);
  assert.equal(groups.find((item) => item.key === 'boss_fact').count, 2);
  assert.equal(groups.find((item) => item.key === 'accountant_review').count, 1);
}

run();
console.log('invoice responsibility test passed');
