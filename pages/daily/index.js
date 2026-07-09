const invoiceRequestService = require('../../services/invoice-request-service');
const sellerProfileService = require('../../services/seller-profile-service');
const invoiceMenuService = require('../../services/invoice-menu-service');
const inventoryService = require('../../services/invoice-inventory-service');
const taxReportingService = require('../../services/tax-reporting-service');
const productModeService = require('../../services/product-mode-service');
const onboardingService = require('../../services/onboarding-service');

const WORKBENCH_MODULES = [
  { key: 'terminal', title: '企业资料', desc: '销方资料、开票员、码牌', meta: '待加载', tone: 'teal', icon: '配', url: '/pages/company-settings/index?mode=settings' },
  { key: 'manage', title: '购方管理', desc: '购方资料、名称和税号查询', meta: '0 单', tone: 'indigo', icon: '客', url: '/pages/record/index' },
  { key: 'goods', title: '商品管理', desc: '项目库和税率规则', meta: '0 项', tone: 'green', icon: '品', url: '/pages/business/index' },
  { key: 'inventory', title: '发票库存', desc: '库存、申领、分发、作废', meta: '0 条', tone: 'amber', icon: '库', url: '/pages/inventory/index' },
  { key: 'reporting', title: '抄报管理', desc: '清卡、税控盘、汇总', meta: '0 条', tone: 'blue', icon: '报', url: '/pages/tax-reporting/index' },
  { key: 'red', title: '红字申请', desc: '从原蓝票发起生命周期冲红', meta: '0 张可冲', tone: 'red', icon: '红', url: '/pages/red-letter/index' }
];

function runningStatus(status) {
  return !['issued', 'rejected', 'cancelled'].includes(status);
}

function latestTime(items = []) {
  const value = items
    .map((item) => item.updatedAt || item.createdAt || item.operatedAt || item.reportedAt)
    .filter(Boolean)
    .sort()
    .pop();
  return value ? String(value).slice(5, 16).replace('T', ' ') : '暂无';
}

async function safeLoad(loader, fallback) {
  try {
    return await loader();
  } catch (_) {
    return fallback;
  }
}

Page({
  data: {
    brandName: '趣创开票',
    companyName: '销售方资料未配置',
    taxNumber: '',
    taxpayerTypeText: '纳税人类型未配置',
    runningCount: 0,
    doneCount: 0,
    profileReady: false,
    sampleOnly: true,
    profileStatusText: '销方资料待加载',
    onboardingStatus: 'agreements_required',
    onboardingStatusText: '请先查看并接受协议',
    quickActions: [
      { key: 'manual', title: '手工填开', desc: '填单出样票', badge: '待补资料', url: '/pages/invoice/index?mode=manual' },
      { key: 'scan', title: '扫码开票', desc: '客户填抬头', badge: '通用码', url: '/pages/scan/index' },
      { key: 'batch', title: '批量导入', desc: '批量样票', badge: '0 批', url: '/pages/batch/index?mode=import' }
    ],
    modules: WORKBENCH_MODULES
  },

  onShow() {
    this.loadWorkbench();
  },

  async loadWorkbench() {
    const sampleOnly = productModeService.isSampleOnly();
    const [profile, requests, inventory, reporting, menu, onboardingResult] = await Promise.all([
      safeLoad(() => sellerProfileService.getProfile(), {}),
      safeLoad(() => invoiceRequestService.listInvoiceRequests(), { requests: [] }),
      sampleOnly ? Promise.resolve({ operations: [] }) : safeLoad(() => inventoryService.listInventory(), { operations: [] }),
      sampleOnly ? Promise.resolve({ records: [] }) : safeLoad(() => taxReportingService.listTaxReporting(), { records: [] }),
      safeLoad(() => invoiceMenuService.getInvoiceMenu(), { categories: [] }),
      sampleOnly
        ? safeLoad(() => onboardingService.getOnboarding(), {
          onboarding: { status: 'agreements_required', allowedActions: {} }
        })
        : Promise.resolve({ onboarding: { status: 'sample_enabled', allowedActions: {
          createManualSample: true, createScanSample: true, createBatchSample: true
        } } })
    ]);
    const onboarding = onboardingResult.onboarding || {};
    const allowedActions = onboarding.allowedActions || {};
    const verified = profile.sellerVerification?.status === 'approved' || profile.sellerProfileReady === true;
    const list = requests.requests || [];
    const running = list.filter((item) => runningStatus(item.status));
    const issued = list.filter((item) => item.status === 'issued');
    const inventoryOps = inventory.operations || [];
    const reportingRecords = reporting.records || [];
    const menuItems = (menu.categories || []).reduce((total, category) => total + ((category.items || []).length), 0);
    this.setData({
      companyName: profile.companyName || '销售方资料未配置',
      taxNumber: profile.taxNumber || '',
      taxpayerTypeText: profile.taxpayerType === 'general' ? '一般纳税人' : profile.taxpayerType === 'small_scale' ? '小规模纳税人' : '纳税人类型未配置',
      profileReady: verified,
      profileStatusText: ({
        agreements_required: '待签协议',
        profile_required: '待提交主体',
        subject_pending: '主体审核中',
        subject_rejected: '主体已驳回',
        sample_enabled: '主体已核验',
        suspended: '服务已暂停'
      })[onboarding.status] || '状态待核验',
      onboardingStatus: onboarding.status || 'agreements_required',
      onboardingStatusText: ({
        agreements_required: '请先阅读并接受当前服务协议和隐私政策',
        profile_required: '请提交销售方主体资料和证明材料',
        subject_pending: '可保存手工单张未核验样票，扫码和批量暂未开放',
        subject_rejected: '请按审核意见修正主体资料后重新提交',
        sample_enabled: '主体已核验，样票入口已按权限开放',
        suspended: '当前仅可查看已有资料和样票'
      })[onboarding.status] || '请检查企业资料状态',
      runningCount: running.length,
      sampleOnly,
      doneCount: sampleOnly ? list.length : issued.length,
      quickActions: this.data.quickActions
        .filter((item) => !sampleOnly || ({
          manual: allowedActions.createManualSample,
          scan: allowedActions.createScanSample,
          batch: allowedActions.createBatchSample
        })[item.key])
        .map((item) => ({
          ...item,
          badge: ({
            manual: verified ? '已核验' : '未核验',
            scan: '通用码',
            batch: `${list.filter((requestItem) => requestItem.sourceChannel === 'batch').length} 单`
          })[item.key] || item.badge
        })),
      modules: WORKBENCH_MODULES
        .filter((item) => !sampleOnly || !['inventory', 'reporting', 'red'].includes(item.key))
        .filter((item) => {
          if (!sampleOnly || onboarding.status === 'sample_enabled') return true;
          if (['agreements_required', 'profile_required'].includes(onboarding.status)) return item.key === 'terminal';
          return ['terminal', 'manage'].includes(item.key);
        })
        .map((item) => ({
        ...item,
        meta: ({
          terminal: verified ? `已核验 · ${latestTime([profile])}` : '需处理开户资料',
          manage: sampleOnly ? `${list.length} 张样票` : `${list.length} 单 · ${issued.length} 已开`,
          goods: `${menuItems} 项 · ${menu.categories ? menu.categories.length : 0} 类`,
          inventory: `${inventoryOps.length} 条 · ${latestTime(inventoryOps)}`,
          reporting: `${reportingRecords.length} 条 · ${latestTime(reportingRecords)}`,
          red: `${issued.length} 张可冲`
        })[item.key] || item.meta
      }))
    });
  },

  openModule(event) {
    const url = event.currentTarget.dataset.url;
    if (url) wx.navigateTo({ url });
  },
});
