const { displayCustomerName } = require('../../utils/display-format');

function includesAny(text, keywords) {
  return keywords.some((keyword) => String(text || '').includes(keyword));
}

function buildTaskRiskGroups(task = {}) {
  const warnings = Array.isArray(task.warnings) ? task.warnings : [];
  return {
    blocking: Array.isArray(task.errors) ? task.errors : [],
    boss: warnings.filter((message) => includesAny(message, ['重复', '未知', '备注', '不支持', '不一致'])),
    accountant: warnings.filter((message) => includesAny(message, ['税率', '政策', '税收分类', '会计科目', '专票', '特殊', '业务信息'])),
    system: warnings.filter((message) => !includesAny(message, ['重复', '未知', '备注', '不支持', '不一致', '税率', '政策', '税收分类', '会计科目', '专票', '特殊', '业务信息']))
  };
}

function decorateTask(task = {}) {
  const riskGroups = buildTaskRiskGroups(task);
  return {
    ...task,
    displayBuyerName: displayCustomerName(task.buyerName),
    riskGroups,
    bossRiskCount: riskGroups.boss.length,
    accountantRiskCount: riskGroups.accountant.length,
    systemRiskCount: riskGroups.system.length
  };
}

function decorateImportReport(report = {}) {
  const errorRows = (Array.isArray(report.errorRows) ? report.errorRows : []).map((row) => ({
    ...row,
    messageText: (row.errors || []).join('；')
  }));
  const warningRows = (Array.isArray(report.warningRows) ? report.warningRows : []).map((row) => ({
    ...row,
    messageText: (row.warnings || []).join('；')
  }));
  const unknownColumns = Array.isArray(report.unknownColumns) ? report.unknownColumns : [];
  const columnMappings = Array.isArray(report.columnMappings) ? report.columnMappings : [];
  return {
    ...report,
    hasReport: Boolean(report.fileName || report.totalRows || errorRows.length || warningRows.length || unknownColumns.length),
    errorRows,
    warningRows,
    unknownColumns,
    columnMappings,
    mappedColumns: columnMappings.filter((item) => item.status === 'mapped'),
    unknownColumnText: unknownColumns.join('、') || '无',
    errorCount: errorRows.length,
    warningCount: warningRows.length,
    unknownCount: unknownColumns.length
  };
}

function buildFinalReview(batch = {}) {
  const tasks = Array.isArray(batch.tasks) ? batch.tasks : [];
  const lockedTaxRateCount = tasks.filter((task) => (
    task.taxRateLocked || (task.items || []).some((item) => item.taxRateLocked)
  )).length;
  const duplicateCount = tasks.filter((task) => (
    (task.warnings || []).some((message) => String(message || '').includes('重复'))
  )).length;
  const unknownColumnCount = batch.importReport && Array.isArray(batch.importReport.unknownColumns)
    ? batch.importReport.unknownColumns.length
    : 0;
  const customerCount = new Set(tasks.map((task) => task.buyerTaxNumber || task.buyerName).filter(Boolean)).size;
  return {
    taskCount: batch.taskCount || tasks.length || 0,
    readyCount: batch.readyCount || 0,
    invalidCount: batch.invalidCount || 0,
    warningCount: batch.warningCount || 0,
    totalAmount: batch.totalAmount || '0.00',
    billingMode: batch.quote && batch.quote.billingMode || 'subscription_quota',
    lockedTaxRateCount,
    duplicateCount,
    unknownColumnCount,
    customerCount
  };
}

function decorateBatch(batch) {
  if (!batch) return null;
  const tasks = (batch.tasks || []).map(decorateTask);
  return {
    ...batch,
    tasks,
    importReport: decorateImportReport(batch.importReport || {}),
    finalReview: buildFinalReview({ ...batch, tasks })
  };
}

module.exports = {
  buildFinalReview,
  buildTaskRiskGroups,
  decorateBatch,
  decorateImportReport,
  decorateTask
};
