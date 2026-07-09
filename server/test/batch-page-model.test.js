const assert = require('node:assert/strict');
const {
  decorateBatch,
  decorateImportReport
} = require('../../pages/batch/batch-page-model');
const fs = require('node:fs');
const path = require('node:path');

assert.equal(decorateBatch(null), null);

const report = decorateImportReport({
  fileName: '批量导入.xlsx',
  totalRows: 3,
  errorRows: [{ rowNumber: 2, errors: ['税号缺失', '金额错误'] }],
  warningRows: [{ rowNumber: 3, warnings: ['未知列已保留'] }],
  unknownColumns: ['自定义备注'],
  columnMappings: [
    { source: '客户名称', status: 'mapped' },
    { source: '扩展字段', status: 'unknown' }
  ]
});

assert.equal(report.hasReport, true);
assert.equal(report.errorCount, 1);
assert.equal(report.warningCount, 1);
assert.equal(report.unknownCount, 1);
assert.equal(report.errorRows[0].messageText, '税号缺失；金额错误');
assert.equal(report.warningRows[0].messageText, '未知列已保留');
assert.equal(report.unknownColumnText, '自定义备注');
assert.deepEqual(report.mappedColumns, [{ source: '客户名称', status: 'mapped' }]);

const batch = decorateBatch({
  taskCount: 3,
  readyCount: 1,
  invalidCount: 1,
  warningCount: 2,
  totalAmount: '300.00',
  quote: { billingMode: 'subscription_quota' },
  importReport: {
    unknownColumns: ['扩展1', '扩展2']
  },
  tasks: [
    {
      id: 't1',
      status: 'ready',
      buyerTaxNumber: '91320594MA21AAAAAA',
      taxRateLocked: true,
      warnings: ['疑似重复客户', '税率需复核', '其他提示'],
      errors: []
    },
    {
      id: 't2',
      status: 'invalid',
      buyerName: '苏州测试企业有限公司',
      warnings: ['备注不一致'],
      errors: ['商品名称缺失'],
      items: [{ taxRateLocked: true }]
    },
    {
      id: 't3',
      status: 'warning',
      buyerName: '苏州测试企业有限公司',
      warnings: [],
      errors: []
    }
  ]
});

assert.equal(batch.tasks[0].riskGroups.blocking.length, 0);
assert.equal(batch.tasks[0].bossRiskCount, 1);
assert.equal(batch.tasks[0].accountantRiskCount, 1);
assert.equal(batch.tasks[0].systemRiskCount, 1);
assert.equal(batch.tasks[1].riskGroups.blocking[0], '商品名称缺失');
assert.equal(batch.tasks[1].bossRiskCount, 1);
assert.equal(batch.finalReview.taskCount, 3);
assert.equal(batch.finalReview.readyCount, 1);
assert.equal(batch.finalReview.invalidCount, 1);
assert.equal(batch.finalReview.warningCount, 2);
assert.equal(batch.finalReview.totalAmount, '300.00');
assert.equal(batch.finalReview.billingMode, 'subscription_quota');
assert.equal(batch.finalReview.lockedTaxRateCount, 2);
assert.equal(batch.finalReview.duplicateCount, 1);
assert.equal(batch.finalReview.unknownColumnCount, 2);
assert.equal(batch.finalReview.customerCount, 2);

const batchWxml = fs.readFileSync(path.join(__dirname, '../../pages/batch/index.wxml'), 'utf8');
const batchSubmit = fs.readFileSync(path.join(__dirname, '../../pages/batch/submit-controller.js'), 'utf8');
assert.doesNotMatch(batchWxml, /收费标准|服务费|真实扣款|批次号：\{\{batch\.id\}\}/);
assert.doesNotMatch(batchSubmit, /确认支付并提交|去支付|创建支付订单|重新发起支付|服务费：|requestWechatPayment|waitUntilPaid|真实扣款/);
assert.match(batchWxml, /提交批量样票申请/);
assert.match(batchSubmit, /进入中控台受理/);

console.log('batch page model test passed');
