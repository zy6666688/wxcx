const invoiceRequestService = require('../../services/invoice-request-service');
const { displayCustomerName } = require('../../utils/display-format');
const productModeService = require('../../services/product-mode-service');

const RED_REASONS = [
  ['开票有误', 'invoice_error'],
  ['销货退回', 'sales_return'],
  ['服务中止', 'service_stop'],
  ['销售折让', 'sales_allowance']
];
const BUYER_CONFIRMATIONS = [
  ['未用途确认/未入账确认', 'not_confirmed'],
  ['已用途确认', 'usage_confirmed'],
  ['已入账确认', 'booked']
];
const RED_REASON_LABELS = Object.fromEntries(RED_REASONS.map(([label, value]) => [value, label]));

function choose(items) {
  return new Promise((resolve) => wx.showActionSheet({
    itemList: items.map(([label]) => label),
    success: ({ tapIndex }) => resolve(items[tapIndex]),
    fail: () => resolve(null)
  }));
}

function askNote() {
  return new Promise((resolve) => wx.showModal({
    title: '补充说明（可选）',
    editable: true,
    placeholderText: '填写退货、折让或开票错误的业务说明',
    success: (result) => resolve(result.confirm ? String(result.content || '').trim() : null),
    fail: () => resolve(null)
  }));
}

function statusText(status) {
  return ({
    pending: '待审核',
    claimed: '已认领',
    reviewing: '审核中',
    ready_to_issue: '待开票',
    issuing: '开具中',
    issue_failed: '开票失败',
    rejected: '已退回',
    issued: '已开具'
  })[status] || status || '未知';
}

function groupOf(item) {
  if (item.sourceChannel === 'red_letter') {
    return item.status === 'issued' ? 'issued' : 'issuing';
  }
  return item.status === 'issued' ? 'available' : '';
}

function decorate(item) {
  const buyer = item.buyer || {};
  return {
    ...item,
    group: groupOf(item),
    buyerName: displayCustomerName(buyer.companyName),
    amountText: item.totalAmount ? `¥${item.totalAmount}` : '-',
    statusText: statusText(item.status),
    invoiceNoText: item.formalInvoiceNumber || item.requestNo || '-',
    createdText: String(item.createdAt || item.updatedAt || '').slice(0, 16).replace('T', ' '),
    redReason: item.special && item.special.redLetter ? RED_REASON_LABELS[item.special.reason] || item.special.reason || '' : ''
  };
}

Page({
  data: {
    tabs: [
      { key: 'available', label: '可冲红蓝字票' },
      { key: 'issuing', label: '红字处理中' },
      { key: 'issued', label: '已完成红冲' }
    ],
    activeTab: 'available',
    loading: false,
    selecting: false,
    keyword: '',
    selectedId: '',
    items: [],
    visibleItems: []
  },

  onShow() {
    if (productModeService.blockFullModePage()) return;
    this.loadItems();
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.navigateTo({ url: '/pages/business/index' }) });
  },

  changeTab(event) {
    this.setData({ activeTab: event.currentTarget.dataset.key, selectedId: '', selecting: false }, () => this.filterItems());
  },

  updateKeyword(event) {
    this.setData({ keyword: event.detail.value });
  },

  async loadItems() {
    if (this.data.loading) return;
    this.setData({ loading: true });
    try {
      const result = await invoiceRequestService.listInvoiceRequests();
      this.setData({ items: (result.requests || []).map(decorate) }, () => this.filterItems());
    } catch (error) {
      wx.showToast({ title: error.message || '负数发票加载失败', icon: 'none' });
    } finally {
      this.setData({ loading: false });
    }
  },

  filterItems() {
    const keyword = String(this.data.keyword || '').trim().toLowerCase();
    const visibleItems = this.data.items.filter((item) => {
      if (item.group !== this.data.activeTab) return false;
      if (!keyword) return true;
      return [item.buyerName, item.invoiceNoText, item.requestNo]
        .some((value) => String(value || '').toLowerCase().includes(keyword));
    });
    this.setData({ visibleItems });
  },

  startSelect() {
    this.setData({ selecting: true, activeTab: 'available' }, () => this.filterItems());
  },

  cancelSelect() {
    this.setData({ selecting: false, selectedId: '' });
  },

  selectItem(event) {
    if (!this.data.selecting) return;
    const id = event.currentTarget.dataset.id;
    this.setData({ selectedId: this.data.selectedId === id ? '' : id });
  },

  async openRedInvoice() {
    const source = this.data.items.find((item) => item.id === this.data.selectedId);
    if (!source) {
      wx.showToast({ title: '请先选择蓝字发票', icon: 'none' });
      return;
    }
    const reason = await choose(RED_REASONS);
    if (!reason) return;
    const buyerStatus = await choose(BUYER_CONFIRMATIONS);
    if (!buyerStatus) return;
    const note = await askNote();
    if (note === null) return;
    try {
      const created = await invoiceRequestService.createRedLetterRequest(source.id, {
        reason: reason[1],
        mode: 'full',
        buyerConfirmationStatus: buyerStatus[1],
        note
      });
      wx.showToast({ title: '负数发票申请已提交', icon: 'success' });
      this.setData({ activeTab: 'issuing', selecting: false, selectedId: '' }, () => this.loadItems());
      if (created.request && created.request.requestNo) {
        const needsConfirmation = created.lifecycleAction && created.lifecycleAction.status === 'confirmation_required';
        setTimeout(() => wx.showModal({
          title: created.request.requestNo,
          content: needsConfirmation ? '购买方已确认用途或入账，请在中控台创建确认单并等待对方确认。' : '已进入中控台复核，当前仍只允许预检。',
          showCancel: false
        }), 300);
      }
    } catch (error) {
      wx.showToast({ title: error.message || '负数发票申请失败', icon: 'none' });
    }
  }
});
