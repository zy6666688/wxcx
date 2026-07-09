const invoiceRequestService = require('../../services/invoice-request-service');
const { displayCustomerName, displaySourceChannel } = require('../../utils/display-format');
const productModeService = require('../../services/product-mode-service');

function statusText(status, sampleOnly) {
  if (sampleOnly) return ({
    draft: '样票草稿',
    pending: '样票已保存',
    claimed: '样票审核中',
    reviewing: '样票审核中',
    ready_to_issue: '样票已确认',
    rejected: '已退回',
    cancelled: '已作废',
    needs_customer_info: '待补资料'
  })[status] || '样票记录';
  return ({
    pending: '待审核',
    claimed: '已认领',
    reviewing: '审核中',
    ready_to_issue: '待开票',
    issue_failed: '开票失败',
    rejected: '已驳回',
    cancelled: '已作废',
    issued: '已开具',
    needs_customer_info: '待补资料'
  })[status] || status || '未知';
}

function requestGroup(item, sampleOnly) {
  if (sampleOnly) return item.status === 'rejected' || item.status === 'needs_customer_info' ? 'rejected' : 'submitted';
  if (item.status === 'issued') return 'issued';
  if (item.status === 'rejected' || item.status === 'needs_customer_info') return 'rejected';
  return 'submitted';
}

function decorate(item) {
  const sampleOnly = item.productMode === 'sample_only' || productModeService.isSampleOnly();
  return {
    ...item,
    group: requestGroup(item, sampleOnly),
    statusText: statusText(item.status, sampleOnly),
    buyerName: displayCustomerName(item.buyer && item.buyer.companyName),
    sourceText: displaySourceChannel(item.sourceChannel),
    amountText: item.totalAmount !== undefined && item.totalAmount !== null ? `¥${item.totalAmount}` : '-',
    createdText: String(item.createdAt || item.updatedAt || '').slice(0, 16).replace('T', ' ')
  };
}

function buildSummary(requests, sampleOnly = productModeService.isSampleOnly()) {
  const customers = new Set();
  requests.forEach((item) => {
    if (item.buyerName) customers.add(item.buyerName);
  });
  return [
    { label: '客户/抬头', value: customers.size || requests.length },
    { label: '待处理', value: requests.filter((item) => item.group === 'submitted').length },
    { label: '待补资料', value: requests.filter((item) => item.status === 'needs_customer_info' || item.status === 'rejected').length },
    { label: sampleOnly ? '样票总数' : '已开具', value: sampleOnly ? requests.length : requests.filter((item) => item.status === 'issued').length }
  ];
}

Page({
  data: {
    sampleOnly: productModeService.isSampleOnly(),
    tabs: [
      { key: 'submitted', label: productModeService.isSampleOnly() ? '样票记录' : '开票订单' },
      { key: 'rejected', label: '补退回' },
      { key: 'issued', label: '发票查询' }
    ].filter((item) => !productModeService.isSampleOnly() || item.key !== 'issued'),
    activeTab: 'submitted',
    loading: false,
    requests: [],
    visibleRequests: [],
    summaryCards: buildSummary([])
  },

  onShow() {
    this.loadRequests();
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.navigateTo({ url: '/pages/business/index' }) });
  },

  changeTab(event) {
    this.setData({ activeTab: event.currentTarget.dataset.key }, () => this.filterRequests());
  },

  openBatchUpload() {
    wx.navigateTo({ url: '/pages/batch/index' });
  },

  async loadRequests() {
    if (this.data.loading) return;
    this.setData({ loading: true });
    try {
      const result = await invoiceRequestService.listInvoiceRequests();
      const requests = (result.requests || []).map(decorate);
      this.setData({ requests, summaryCards: buildSummary(requests, this.data.sampleOnly) }, () => this.filterRequests());
    } catch (error) {
      wx.showToast({ title: error.message || '记录加载失败', icon: 'none' });
    } finally {
      this.setData({ loading: false });
    }
  },

  filterRequests() {
    const visibleRequests = this.data.requests.filter((item) => item.group === this.data.activeTab);
    this.setData({ visibleRequests });
  },

  openRequest(event) {
    const id = event.currentTarget.dataset.id;
    const item = this.data.requests.find((entry) => entry.id === id);
    if (!item) return;
    wx.showModal({
      title: item.requestNo || '开票记录',
      content: `${item.buyerName}\n${item.statusText} · ${item.sourceText} · ${item.amountText}\n${item.issueFailureReason || item.rejectionReason || item.manualActionRequired || '可到开票页查看详情和补资料。'}`,
      showCancel: false
    });
  }
});
