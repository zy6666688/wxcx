const companyService = require('../../services/company-service');

function getSearchSourceLabel(source) {
  const labels = {
    history: '历史企业资料库',
    cache: '查询缓存',
    qcc: '企查查',
    fallback: '本地兜底企业库',
    demo: '企业资料库',
    'qcc-demo': '企业查询服务'
  };
  return labels[source] || '企业查询服务';
}

const companySearchMethods = {
  onCompanyInput(event) {
    const keyword = event.detail.value;
    this.companySearchRequestId = (this.companySearchRequestId || 0) + 1;
    if (this.data.form.headerType === 'personal') {
      this.setData({
        'form.companyName': keyword,
        searchLoading: false,
        searchVisible: false,
        searchResults: []
      }, () => this.refreshQuickGuide());
      return;
    }

    const patch = {
      'form.companyName': keyword,
      searchVisible: false,
      searchLoading: false,
      searchResults: [],
      searchError: '',
      searchSource: '',
      searchSourceLabel: '',
      companyMatchStatus: ''
    };
    if (this.data.selectedCompanyId) {
      patch['form.taxNumber'] = '';
      patch['form.address'] = '';
      patch['form.phone'] = '';
      patch['form.bankName'] = '';
      patch['form.bankAccount'] = '';
      patch.selectedCompanyId = '';
    }
    this.setData(patch, () => this.refreshQuickGuide());
  },

  openCompanySearch() {
    if (this.data.searchLoading) return;
    const keyword = this.data.form.companyName.trim();
    if (keyword.length < 2) {
      wx.showToast({ title: '请先输入至少两个字', icon: 'none' });
      return;
    }
    this.setData({
      searchVisible: true,
      searchResults: [],
      searchError: ''
    });
    this.runCompanySearch(keyword);
  },

  async runCompanySearch(keyword) {
    if (this.data.searchLoading) return;
    const requestKeyword = keyword.trim();
    const requestId = (this.companySearchRequestId || 0) + 1;
    this.companySearchRequestId = requestId;
    this.setData({ searchLoading: true, searchError: '' });

    try {
      const result = await companyService.searchCompanies(requestKeyword);
      if (this.companySearchRequestId !== requestId) return;
      const results = result.results || [];
      this.setData({
        searchResults: results,
        searchLoading: false,
        searchVisible: true,
        searchError: results.length
          ? ''
          : '未找到匹配企业，请输入更完整的企业名称或统一社会信用代码',
        searchSource: result.source,
        searchSourceLabel: result.fallbackReasonMessage || getSearchSourceLabel(result.source),
        quota: result.quota
      });
    } catch (error) {
      if (this.companySearchRequestId !== requestId) return;
      this.setData({
        searchResults: [],
        searchLoading: false,
        searchError: error.message || '查询失败，请稍后重试'
      });
    }
  },

  selectCompany(event) {
    const index = Number(event.currentTarget.dataset.index);
    const company = this.data.searchResults[index];
    if (!company) return;

    this.fillCompany(company, false, this.data.searchSource);
  },

  fillCompany(company, automatic, source) {
    this.setData({
      'form.companyName': company.name,
      'form.taxNumber': company.taxNumber,
      'form.address': company.address,
      'form.phone': company.phone,
      'form.bankName': company.bankName,
      'form.bankAccount': company.bankAccount,
      selectedCompanyId: company.id || company.taxNumber,
      companyMatchStatus: `已选择：${company.name}`,
      searchSourceLabel: getSearchSourceLabel(source || company.source),
      searchVisible: false,
      searchResults: []
    }, () => {
      this.updateFieldStatus();
      this.refreshQuickGuide();
    });
    wx.showToast({
      title: '购买方信息已填写',
      icon: 'success'
    });
  },

  getSearchSourceLabel,

  closeSearch() {
    this.setData({ searchVisible: false });
  },

  preventClose() {}
};

module.exports = {
  companySearchMethods,
  getSearchSourceLabel
};
