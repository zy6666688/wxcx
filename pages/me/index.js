const sellerProfileService = require('../../services/seller-profile-service');
const invoiceRequestService = require('../../services/invoice-request-service');
const paymentService = require('../../services/payment-service');
const productModeService = require('../../services/product-mode-service');

Page({
  data: {
    institutionAccount: '趣创开票',
    taxNumber: '',
    sellerProfileReady: false,
    sampleOnly: true,
    sampleDraftQuota: { limit: 100, used: 0, remaining: 100, resetAt: '' },
    requestCount: 0,
    issuedCount: 0,
    pendingCount: 0,
    riskCount: 0,
    profileStatusText: '主体资料待核验',
    plansAvailable: false,
    plansUnavailableReason: '正式价格额度表尚未导入，支付功能已关闭',
    plans: [],
    subscription: null,
    payingPlanId: ''
  },

  onShow() {
    this.loadAccount();
  },

  async loadAccount() {
    const sampleOnly = productModeService.isSampleOnly();
    const profile = await sellerProfileService.getProfile();
    let requests = { requests: [] };
    let plans = { available: false, plans: [] };
    let subscription = null;
    try {
      if (sampleOnly) {
        [requests, subscription] = await Promise.all([
          invoiceRequestService.listInvoiceRequestsRemote(),
          paymentService.getSubscription()
        ]);
      } else {
        [requests, plans, subscription] = await Promise.all([
          invoiceRequestService.listInvoiceRequestsRemote(),
          paymentService.getPlans(),
          paymentService.getSubscription()
        ]);
      }
    } catch (_) {
      requests = requests || { requests: [] };
    }
    this.setData({
      institutionAccount: profile.companyName || '趣创开票',
      taxNumber: profile.taxNumber || '',
      sellerProfileReady: profile.sellerProfileReady === true,
      sampleOnly,
      profileStatusText: profile.sellerProfileReady === true ? '已就绪' : '需补齐',
      requestCount: (requests.requests || []).length,
      issuedCount: sampleOnly
        ? (requests.requests || []).filter((item) => item.sampleSnapshot).length
        : (requests.requests || []).filter((item) => item.status === 'issued').length,
      pendingCount: (requests.requests || []).filter((item) => ['pending', 'claimed', 'reviewing', 'ready_to_issue'].includes(item.status)).length,
      riskCount: (requests.requests || []).filter((item) => ['needs_customer_info', 'rejected', 'issue_failed', 'cancelled'].includes(item.status)).length,
      plansAvailable: !sampleOnly && plans.available === true,
      plansUnavailableReason: sampleOnly ? '免费样票版不提供套餐购买' : (plans.reason || '正式价格额度表尚未导入，支付功能已关闭'),
      plans: plans.plans || [],
      subscription: subscription && subscription.subscription || null,
      sampleDraftQuota: subscription && (
        subscription.sampleDraftQuota
        || (subscription.subscription && subscription.subscription.sampleDraftQuota)
      ) || this.data.sampleDraftQuota
    });
  },

  async buyPlan(event) {
    const planId = event.currentTarget.dataset.planId;
    if (!planId || this.data.payingPlanId) return;
    this.setData({ payingPlanId: planId });
    wx.showLoading({ title: '创建套餐订单' });
    try {
      const result = await paymentService.createSubscriptionOrder(planId);
      if (result.paymentParams) {
        await paymentService.requestWechatPayment(result.paymentParams);
      } else if (result.order && result.order.mode === 'demo') {
        await paymentService.simulatePayment(result.order.id);
      }
      await paymentService.waitUntilPaid(result.order.id);
      wx.showToast({ title: '套餐已生效', icon: 'success' });
      await this.loadAccount();
    } catch (error) {
      if (!error.cancelled) wx.showModal({ title: '套餐购买未完成', content: error.message, showCancel: false });
    } finally {
      wx.hideLoading();
      this.setData({ payingPlanId: '' });
    }
  },

  openManual() {
    wx.navigateTo({ url: '/pages/invoice/index?mode=manual' });
  },

  openRecords() {
    wx.navigateTo({ url: '/pages/record/index' });
  },

  openCompanySettings() {
    wx.navigateTo({ url: '/pages/company-settings/index' });
  },

  openBusiness() {
    wx.navigateTo({ url: '/pages/business/index' });
  },

  openInventory() {
    if (productModeService.blockFullModePage()) return;
    wx.navigateTo({ url: '/pages/inventory/index' });
  },

  openRedLetter() {
    if (productModeService.blockFullModePage()) return;
    wx.navigateTo({ url: '/pages/red-letter/index' });
  },

  openTaxReporting() {
    if (productModeService.blockFullModePage()) return;
    wx.navigateTo({ url: '/pages/tax-reporting/index' });
  }
});
