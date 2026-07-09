const invoiceRequestService = require('../../services/invoice-request-service');
const sellerProfileService = require('../../services/seller-profile-service');
const { displayCustomerName, displaySourceChannel } = require('../../utils/display-format');

function statusText(status) {
  return ({
    pending: '待处理',
    claimed: '开票员已认领',
    reviewing: '会计复核中',
    ready_to_issue: '审核通过',
    issuing: '开票处理中',
    issued: '已开具',
    rejected: '已退回',
    cancelled: '申请已作废',
    issue_failed: '开票失败',
    needs_customer_info: '需补资料'
  })[status] || '状态更新';
}

function decorate(item) {
  const buyer = item.buyer || {};
  const warn = ['issue_failed', 'rejected', 'needs_customer_info'].includes(item.status);
  const done = ['issued', 'cancelled'].includes(item.status);
  return {
    id: item.id,
    title: statusText(item.status),
    body: `${displayCustomerName(buyer.companyName)} · ${displaySourceChannel(item.sourceChannel)} · ${item.requestNo || '开票申请'}`,
    detail: item.issueFailureReason || item.rejectionReason || item.manualActionRequired || item.nextActionDetail || '',
    time: String(item.updatedAt || item.createdAt || '').slice(0, 16).replace('T', ' '),
    type: warn ? 'alert' : (done ? 'result' : 'progress'),
    typeText: warn ? '异常' : (done ? '结果' : '进度')
  };
}

function decorateChange(item) {
  const rejected = item.status === 'rejected';
  const approved = item.status === 'approved';
  return {
    id: item.id,
    title: ({ pending: '企业身份变更待审核', approved: '企业身份变更已通过', rejected: '企业身份变更已退回' })[item.status] || '企业身份变更',
    body: item.reason || '销售方资料变更',
    detail: item.rejectReason || '',
    time: String(item.updatedAt || item.createdAt || '').slice(0, 16).replace('T', ' '),
    type: rejected ? 'alert' : (approved ? 'result' : 'progress'),
    typeText: rejected ? '异常' : (approved ? '结果' : '进度')
  };
}

Page({
  data: {
    loading: false,
    activeType: 'all',
    allNotices: [],
    notices: [],
    noticeStats: [
      { label: '未读', value: 0 },
      { label: '异常', value: 0 },
      { label: '结果', value: 0 }
    ],
    filters: [
      { key: 'all', label: '全部' },
      { key: 'alert', label: '异常' },
      { key: 'result', label: '结果' },
      { key: 'system', label: '系统' }
    ]
  },

  onShow() {
    this.loadNotices();
  },

  async loadNotices() {
    if (this.data.loading) return;
    this.setData({ loading: true });
    try {
      const [result, changes] = await Promise.all([
        invoiceRequestService.listInvoiceRequests(),
        sellerProfileService.listChangeRequests().catch(() => ({ requests: [] }))
      ]);
      this.setData({
        allNotices: [
          ...(changes.requests || []).map(decorateChange),
          ...(result.requests || []).slice(0, 30).map(decorate)
        ]
      }, () => this.filterNotices());
    } catch (error) {
      wx.showToast({ title: error.message || '通知加载失败', icon: 'none' });
    } finally {
      this.setData({ loading: false });
    }
  },

  changeType(event) {
    this.setData({ activeType: event.currentTarget.dataset.key || 'all' }, () => this.filterNotices());
  },

  filterNotices() {
    const activeType = this.data.activeType;
    const allNotices = this.data.allNotices || [];
    this.setData({
      notices: allNotices.filter((item) => activeType === 'all' || item.type === activeType),
      noticeStats: [
        { label: '未读', value: allNotices.length },
        { label: '异常', value: allNotices.filter((item) => item.type === 'alert').length },
        { label: '结果', value: allNotices.filter((item) => item.type === 'result').length }
      ]
    });
  },

  openNotice(event) {
    const item = this.data.notices.find((row) => row.id === event.currentTarget.dataset.id);
    if (!item) return;
    wx.showModal({
      title: item.title,
      content: `${item.body}${item.detail ? `\n${item.detail}` : ''}`,
      showCancel: false
    });
  }
});
