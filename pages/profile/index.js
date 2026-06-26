const sellerProfileService = require('../../services/seller-profile-service');
const request = require('../../services/request');
const { BUSINESS_SCENARIOS } = require('../../utils/business-scenario-config');

const DEFAULT_PREFERENCES = {
  wechatGroupName: ''
};
const SCENARIO_KEYS = ['normal', 'construction', 'cargo_transport', 'real_estate_lease', 'tax_service'];

const TAXPAYER_TYPE_LABELS = {
  general: '一般纳税人',
  small_scale: '小规模纳税人'
};
const TAX_METHOD_LABELS = {
  general: '一般计税',
  simple: '简易计税'
};
const MEDIUM_LABELS = {
  digital: '数电',
  paper: '纸质'
};
const KIND_LABELS = {
  special: '专票',
  normal: '普票'
};

function normalizePreferences(input = {}) {
  return {
    ...DEFAULT_PREFERENCES,
    ...input
  };
}

function queryString(params = {}) {
  return Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(value || '')}`)
    .join('&');
}

function getPreferences() {
  return request({ path: '/v1/tenant/preferences', method: 'GET' });
}

function saveTenantPreferences(input = {}) {
  return request({
    path: '/v1/tenant/preferences',
    method: 'PUT',
    data: input
  });
}

function searchInvoiceItems(options = {}) {
  return request({
    path: `/v1/invoice-items/search?${queryString({
      q: options.q,
      businessScenario: options.businessScenario
    })}`,
    method: 'GET'
  });
}

function text(value, fallback = '后台未维护') {
  return String(value || '').trim() || fallback;
}

function label(map, value, fallback) {
  return map[value] || fallback || text(value);
}

function scenarioLabel(key) {
  return BUSINESS_SCENARIOS[key] ? BUSINESS_SCENARIOS[key].label : key;
}

function scenarioQuery(key) {
  return BUSINESS_SCENARIOS[key] ? BUSINESS_SCENARIOS[key].defaultItemName : '';
}

function isProfileReady(profile) {
  return Boolean(profile && profile.companyName && profile.taxNumber);
}

function buildRows(profile = {}, account = {}) {
  return {
    identityRows: [
      { label: '企业全称', value: text(profile.companyName) },
      { label: '统一社会信用代码', value: text(profile.taxNumber) },
      { label: '注册地址', value: text(profile.address) },
      { label: '注册电话', value: text(profile.phone) },
      { label: '开户银行', value: text(profile.bankName) },
      { label: '银行账号', value: text(profile.bankAccount) },
      { label: '租户账号', value: text(account.tenantId || profile.tenantId) }
    ],
    billingRows: [
      { label: '收款人', value: text(profile.payee) },
      { label: '复核人', value: text(profile.reviewer) },
      { label: '开票人', value: text(profile.drawer) }
    ],
    taxBasisRows: [
      { label: '纳税人身份', value: label(TAXPAYER_TYPE_LABELS, profile.taxpayerType, '一般纳税人') },
      { label: '默认计税方法', value: label(TAX_METHOD_LABELS, profile.taxMethod, '一般计税') },
      { label: '主营行业', value: text(profile.industry) },
      { label: '纳税地区', value: text(profile.taxRegion || profile.address) }
    ],
    defaultRows: [
      { label: '默认票据介质', value: label(MEDIUM_LABELS, profile.defaultInvoiceMedium, '数电') },
      { label: '默认专普票', value: label(KIND_LABELS, profile.defaultInvoiceKind, '普票') },
      { label: '默认业务场景', value: scenarioLabel(profile.defaultBusinessScenario || 'normal') }
    ]
  };
}

Page({
  data: {
    loading: false,
    saving: false,
    previewLoading: false,
    profileReady: false,
    account: {},
    sellerProfile: null,
    preferences: normalizePreferences(),
    identityRows: [],
    billingRows: [],
    taxBasisRows: [],
    defaultRows: [],
    taxPreviewRows: []
  },

  onLoad() {
    this.loadProfile();
  },

  async loadProfile() {
    this.setData({ loading: true });
    try {
      const [preferencesResult, sellerProfile] = await Promise.all([
        getPreferences(),
        sellerProfileService.getProfile().catch(() => null)
      ]);
      const account = preferencesResult.account || {};
      const rows = buildRows(sellerProfile || {}, account);
      this.setData({
        ...rows,
        preferences: normalizePreferences(preferencesResult.preferences),
        account,
        sellerProfile,
        profileReady: isProfileReady(sellerProfile),
        taxPreviewRows: []
      });
      this.loadTaxPreview();
    } catch (error) {
      wx.showModal({ title: '企业开票身份证加载失败', content: error.message, showCancel: false });
    } finally {
      this.setData({ loading: false });
    }
  },

  async loadTaxPreview() {
    if (!this.data.profileReady) {
      this.setData({
        taxPreviewRows: SCENARIO_KEYS.map((key) => ({
          key,
          label: scenarioLabel(key),
          rate: '-',
          basis: '后台维护企业身份后展示',
          reason: '缺少销售方企业全称或统一社会信用代码'
        }))
      });
      return;
    }

    this.setData({ previewLoading: true });
    const rows = await Promise.all(SCENARIO_KEYS.map(async (key) => {
      try {
        const result = await searchInvoiceItems({
          q: scenarioQuery(key),
          businessScenario: key
        });
        const match = (result.results || [])[0] || {};
        const policy = match.taxPolicy || {};
        return {
          key,
          label: scenarioLabel(key),
          rate: policy.defaultTaxRate || match.defaultTaxRate || '-',
          basis: `${label(TAXPAYER_TYPE_LABELS, policy.sellerTaxpayerType, '一般纳税人')} / ${label(TAX_METHOD_LABELS, policy.taxMethod, '一般计税')}`,
          reason: policy.reason
            ? `${policy.reason}${policy.requiresIssuerConfirmation ? '，需会计确认适用条件' : ''}`
            : (match.riskNote || '系统按当前政策库锁定税率')
        };
      } catch (error) {
        return {
          key,
          label: scenarioLabel(key),
          rate: '-',
          basis: '政策库暂不可用',
          reason: error.message || '请稍后刷新'
        };
      }
    }));
    this.setData({ taxPreviewRows: rows, previewLoading: false });
  },

  updateGroupName(event) {
    this.setData({ 'preferences.wechatGroupName': event.detail.value });
  },

  async saveGroupName() {
    if (this.data.saving) return;
    this.setData({ saving: true });
    try {
      const result = await saveTenantPreferences({
        ...this.data.preferences,
        wechatGroupName: this.data.preferences.wechatGroupName
      });
      this.setData({ preferences: normalizePreferences(result.preferences) });
      wx.showToast({ title: '已保存', icon: 'success' });
    } catch (error) {
      wx.showModal({ title: '保存失败', content: error.message, showCancel: false });
    } finally {
      this.setData({ saving: false });
    }
  },

  backHome() {
    wx.navigateBack({
      fail: () => wx.reLaunch({ url: '/pages/invoice/index' })
    });
  }
});
