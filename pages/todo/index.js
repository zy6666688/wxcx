const invoiceRequestService = require('../../services/invoice-request-service');
const sellerProfileService = require('../../services/seller-profile-service');
const { displayCustomerName, displaySourceChannel } = require('../../utils/display-format');
const productModeService = require('../../services/product-mode-service');

function statusText(status) {
  if (productModeService.isSampleOnly()) return ({
    draft: '样票草稿',
    pending: '待核对',
    claimed: '已受理',
    reviewing: '核对中',
    ready_to_issue: '样票已确认',
    rejected: '已退回',
    cancelled: '已作废',
    needs_customer_info: '需补资料'
  })[status] || '样票记录';
  return ({
    pending: '待处理',
    claimed: '已认领',
    reviewing: '审核中',
    ready_to_issue: '待开票',
    issuing: '开票中',
    issue_failed: '开票失败',
    rejected: '已退回',
    cancelled: '已作废',
    issued: '已开具',
    needs_customer_info: '需补资料'
  })[status] || status || '未知';
}

function taskGroup(status) {
  return ['issued', 'rejected', 'cancelled'].includes(status) ? 'done' : 'pending';
}

function decorate(request) {
  const buyer = request.buyer || {};
  const blocked = ['issue_failed', 'rejected', 'needs_customer_info'].includes(request.status);
  return {
    id: request.id,
    requestNo: request.requestNo,
    company: displayCustomerName(buyer.companyName),
    type: request.sourceChannel === 'red_letter' ? '红冲申请' : displaySourceChannel(request.sourceChannel),
    reason: request.issueFailureReason || request.rejectionReason || request.manualActionRequired || request.nextActionDetail || '等待处理',
    time: String(request.updatedAt || request.createdAt || '').slice(0, 16).replace('T', ' '),
    status: statusText(request.status),
    rawStatus: request.status,
    group: taskGroup(request.status),
    tone: blocked ? 'warn' : (request.status === 'issued' ? 'ok' : 'todo')
  };
}

function decorateChange(item) {
  return {
    id: item.id,
    requestNo: '企业身份变更',
    company: '销售方资料',
    type: '身份变更申请',
    reason: item.status === 'rejected' ? (item.rejectReason || '已退回') : (item.reason || '等待中控审核'),
    time: String(item.updatedAt || item.createdAt || '').slice(0, 16).replace('T', ' '),
    status: ({ pending: '待审核', approved: '已通过', rejected: '已退回' })[item.status] || item.status,
    rawStatus: item.status === 'rejected' ? 'rejected' : item.status,
    group: item.status === 'pending' ? 'pending' : 'done',
    tone: item.status === 'rejected' ? 'warn' : (item.status === 'approved' ? 'ok' : 'todo')
  };
}

Page({
  data: {
    sampleOnly: productModeService.isSampleOnly(),
    activeTab: 'pending',
    loading: false,
    allTasks: [],
    tasks: [],
    stats: [
      { label: '待处理', value: 0 },
      { label: '需补资料', value: 0 },
      { label: productModeService.isSampleOnly() ? '样票异常' : '开票失败', value: 0 }
    ]
  },

  onShow() {
    this.loadTasks();
  },

  changeTab(event) {
    const activeTab = event.currentTarget.dataset.key;
    this.setData({ activeTab }, () => this.filterTasks());
  },

  async loadTasks() {
    if (this.data.loading) return;
    this.setData({ loading: true });
    try {
      const [result, changes] = await Promise.all([
        invoiceRequestService.listInvoiceRequests(),
        sellerProfileService.listChangeRequests().catch(() => ({ requests: [] }))
      ]);
      this.setData({
        allTasks: [
          ...(changes.requests || []).map(decorateChange),
          ...(result.requests || []).map(decorate)
        ]
      }, () => this.filterTasks());
    } catch (error) {
      wx.showToast({ title: error.message || '待办加载失败', icon: 'none' });
    } finally {
      this.setData({ loading: false });
    }
  },

  filterTasks() {
    const allTasks = this.data.allTasks || [];
    const activeTab = this.data.activeTab;
    const tasks = allTasks.filter((item) => {
      if (activeTab === 'all') return true;
      if (activeTab === 'returned') return item.rawStatus === 'rejected';
      if (activeTab === 'failed') return item.rawStatus === 'issue_failed';
      return item.group === 'pending';
    });
    this.setData({
      tasks,
      stats: [
        { label: '待处理', value: allTasks.filter((item) => item.group === 'pending').length },
        { label: '需补资料', value: allTasks.filter((item) => item.rawStatus === 'needs_customer_info').length },
        { label: this.data.sampleOnly ? '样票异常' : '开票失败', value: allTasks.filter((item) => item.rawStatus === 'issue_failed').length }
      ]
    });
  },

  openTask(event) {
    const id = event.currentTarget.dataset.id;
    const task = this.data.allTasks.find((item) => item.id === id);
    if (!task) return;
    wx.showModal({
      title: task.requestNo || '开票待办',
      content: `${task.company}\n${task.status} · ${task.type}\n${task.reason}`,
      showCancel: false
    });
  }
});
