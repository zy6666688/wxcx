const batchService = require('../../services/batch-service');

function importReportSummary(report = {}) {
  const errorCount = Array.isArray(report.errorRows) ? report.errorRows.length : 0;
  const warningCount = Array.isArray(report.warningRows) ? report.warningRows.length : 0;
  const unknownCount = Array.isArray(report.unknownColumns) ? report.unknownColumns.length : 0;
  return [
    `业务行：${report.totalRows || 0}`,
    `创建票数：${report.createdInvoiceCount || 0}`,
    `错误行：${errorCount}`,
    `警告行：${warningCount}`,
    `保留未知列：${unknownCount}`
  ].join('\n');
}

const batchImportMethods = {
  async createDemoBatch() {
    if (this.data.loading) return;
    this.setData({ loading: true });
    wx.showLoading({ title: '生成批次' });
    try {
      const result = await batchService.createDemoBatch();
      this.setBatch(result.batch);
      this.loadBatches();
    } catch (error) {
      wx.showModal({ title: '创建失败', content: error.message, showCancel: false });
    } finally {
      this.setData({ loading: false });
      wx.hideLoading();
    }
  },

  showImportInfo() {
    wx.showActionSheet({
      itemList: ['选择 Excel/CSV/TSV 文件', '生成演示批次'],
      success: ({ tapIndex }) => {
        if (tapIndex === 0) this.chooseImportFile();
        if (tapIndex === 1) this.createDemoBatch();
      },
      fail: () => {}
    });
  },

  chooseImportFile() {
    if (!wx.chooseMessageFile) {
      wx.showModal({
        title: '当前微信版本不支持文件选择',
        content: '请升级微信开发者工具或先使用演示批次验证流程。',
        confirmText: '生成示例',
        success: ({ confirm }) => {
          if (confirm) this.createDemoBatch();
        }
      });
      return;
    }
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['xlsx', 'xls', 'csv', 'tsv'],
      success: ({ tempFiles }) => {
        const file = tempFiles && tempFiles[0];
        if (file) this.importSelectedBatchFile(file);
      }
    });
  },

  async importSelectedBatchFile(file) {
    if (this.data.loading) return;
    this.setData({ loading: true });
    wx.showLoading({ title: '导入批次' });
    try {
      const result = await batchService.importBatchFile(file);
      this.setBatch(result.batch);
      this.loadBatches();
      wx.hideLoading();
      wx.showModal({
        title: '导入完成',
        content: importReportSummary(result.importReport),
        showCancel: false
      });
    } catch (error) {
      wx.showModal({ title: '导入失败', content: error.message, showCancel: false });
    } finally {
      this.setData({ loading: false });
      wx.hideLoading();
    }
  }
};

module.exports = {
  batchImportMethods,
  importReportSummary
};
