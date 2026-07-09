const invoiceMenuService = require('../../services/invoice-menu-service');
const invoiceItemService = require('../../services/invoice-item-service');
const { BUSINESS_SCENARIOS } = require('../../utils/business-scenario-config');

function flattenCategories(categories = []) {
  return categories.flatMap((category) => (category.items || []).map((item) => ({
    ...item,
    categoryName: item.categoryName || category.name || '未分类',
    categoryKey: category.key || category.id
  })));
}

function normalizeRate(value) {
  return String(value || '').trim() || '-';
}

function itemCode(item = {}) {
  return item.taxClassificationCode
    || item.taxCode
    || item.accountSubjectCode
    || '编码待确认';
}

function listText(value) {
  return Array.isArray(value) ? value.join('、') : String(value || '');
}

function splitList(value) {
  return String(value || '').split(/[,，、\s]+/).map((item) => item.trim()).filter(Boolean);
}

function currentTaxItemName(value) {
  return String(value || '')
    .replace(/^\*现代服务\*/, '*生产生活服务*')
    .replace(/^\*信息技术服务\*/, '*生产生活服务*');
}

function compactItem(item = {}) {
  const needs = [];
  if (item.requires && item.requires.transport) needs.push('运输信息');
  if (item.requires && item.requires.buyerBank) needs.push('购方开户行');
  if (item.requires && item.requires.attachment) needs.push('附件');
  return {
    ...item,
    displayName: item.title || item.itemName || '未命名项目',
    displayItemName: item.itemName || item.title || '-',
    displayCode: itemCode(item),
    displayRate: normalizeRate(item.defaultTaxRate || item.taxRate),
    displayUnit: item.unit || '项',
    displayScenario: BUSINESS_SCENARIOS[item.businessScenario]
      ? BUSINESS_SCENARIOS[item.businessScenario].label
      : (item.businessScenario || '正常'),
    displayNeeds: needs.length ? needs.join('、') : '无额外资料',
    enabledText: item.enabled === false ? '停用' : '启用',
    editable: item.source === 'custom' || item.editable === true
  };
}

function emptyDraft(categoryId = 'custom') {
  return {
    id: '',
    categoryId,
    categoryName: categoryId === 'custom' ? '自定义' : '',
    title: '',
    subtitle: '',
    invoiceType: '增值税电子普通发票',
    itemName: '',
    specification: '',
    unit: '项',
    defaultQuantity: '1',
    amountMode: 'custom',
    defaultUnitPrice: '',
    defaultTaxRate: '6%',
    businessScenario: 'normal',
    taxClassificationCode: '',
    taxClassificationName: '',
    accountSubjectCode: '',
    accountSubjectName: '',
    taxTreatmentCode: '',
    taxTreatmentLabel: '',
    taxTreatmentReason: '',
    tagsText: '',
    aliasesText: '',
    examplesText: '',
    description: '',
    requires: {
      attachment: false,
      buyerBank: false,
      transport: false
    },
    enabled: true,
    sortOrder: ''
  };
}

function draftFromItem(item = {}, copy = false) {
  return {
    ...emptyDraft(item.categoryId || item.categoryKey || 'custom'),
    ...item,
    id: copy ? '' : (item.editable ? item.id : ''),
    categoryId: item.categoryId || item.categoryKey || 'custom',
    categoryName: item.categoryName || (item.categoryId === 'custom' ? '自定义' : ''),
    tagsText: listText(item.tags),
    aliasesText: listText(item.aliases),
    examplesText: listText(item.examples),
    requires: {
      attachment: Boolean(item.requires && item.requires.attachment),
      buyerBank: Boolean(item.requires && item.requires.buyerBank),
      transport: Boolean(item.requires && item.requires.transport)
    },
    enabled: item.enabled !== false
  };
}

function draftPayload(draft = {}) {
  return {
    ...draft,
    tags: splitList(draft.tagsText),
    aliases: splitList(draft.aliasesText),
    examples: splitList(draft.examplesText)
  };
}

Page({
  data: {
    loading: false,
    saving: false,
    error: '',
    keyword: '',
    selectedCategory: '',
    categories: [],
    allItems: [],
    visibleItems: [],
    editorVisible: false,
    advancedVisible: false,
    editorTitle: '导入项目',
    draft: emptyDraft(),
    matchLoading: false,
    matchTip: '',
    stats: [
      { label: '项目', value: 0 },
      { label: '自定义', value: 0 },
      { label: '税率', value: 0 }
    ],
    amountModeOptions: ['custom', 'fixed']
  },

  onShow() {
    this.loadMenu();
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/daily/index' }) });
  },

  async loadMenu() {
    if (this.data.loading) return;
    this.setData({ loading: true, error: '' });
    try {
      const result = await invoiceMenuService.getInvoiceMenu();
      this.useMenu(result.categories || []);
    } catch (error) {
      this.useMenu([]);
      this.setData({ error: error.message || '商品项目库加载失败，请稍后重试' });
    } finally {
      this.setData({ loading: false });
    }
  },

  useMenu(categories) {
    const normalizedCategories = (categories || []).filter((category) => (category.items || []).length);
    const allItems = flattenCategories(normalizedCategories).map(compactItem);
    const selectedCategory = normalizedCategories.some((category) => (category.key || category.id) === this.data.selectedCategory)
      ? this.data.selectedCategory
      : (normalizedCategories[0] ? (normalizedCategories[0].key || normalizedCategories[0].id) : '');
    this.setData({
      categories: normalizedCategories,
      allItems,
      selectedCategory,
      stats: [
        { label: '项目', value: allItems.length },
        { label: '自定义', value: allItems.filter((item) => item.editable).length },
        { label: '税率', value: new Set(allItems.map((item) => item.displayRate).filter((item) => item !== '-')).size }
      ]
    }, () => this.filterItems());
  },

  selectCategory(event) {
    this.setData({ selectedCategory: event.currentTarget.dataset.key || '' }, () => this.filterItems());
  },

  updateKeyword(event) {
    this.setData({ keyword: event.detail.value || '' }, () => this.filterItems());
  },

  filterItems() {
    const keyword = String(this.data.keyword || '').trim().toLowerCase();
    const selected = this.data.selectedCategory;
    const visibleItems = this.data.allItems.filter((item) => {
      const matchCategory = !selected || item.categoryKey === selected || item.categoryId === selected;
      const matchKeyword = !keyword || [
        item.displayName,
        item.displayItemName,
        item.displayCode,
        item.accountSubjectName,
        item.subtitle,
        (item.tags || []).join(',')
      ].some((value) => String(value || '').toLowerCase().includes(keyword));
      return matchCategory && matchKeyword;
    });
    this.setData({ visibleItems });
  },

  openProjectEditor(event) {
    const index = Number(event.currentTarget.dataset.index);
    const item = this.data.visibleItems[index];
    if (!item) return;
    this.setData({
      editorVisible: true,
      advancedVisible: false,
      editorTitle: item.editable ? '编辑项目' : '复制为自定义项目',
      draft: draftFromItem(item, !item.editable)
    });
  },

  openImportProject() {
    this.setData({
      editorVisible: true,
      advancedVisible: false,
      editorTitle: '导入项目',
      draft: emptyDraft(this.data.selectedCategory || 'custom')
    });
  },

  closeEditor() {
    this.setData({ editorVisible: false, advancedVisible: false, saving: false });
  },

  toggleAdvanced() {
    this.setData({ advancedVisible: !this.data.advancedVisible });
  },

  updateDraft(event) {
    const field = event.currentTarget.dataset.field;
    if (!field) return;
    const value = field === 'itemName' ? currentTaxItemName(event.detail.value) : event.detail.value;
    this.setData({ [`draft.${field}`]: value, matchTip: '' });
  },

  updateDraftSwitch(event) {
    const field = event.currentTarget.dataset.field;
    if (!field) return;
    this.setData({ [`draft.${field}`]: Boolean(event.detail.value) });
  },

  async saveDraft() {
    const draft = this.data.draft;
    if (!String(draft.title || draft.itemName || '').trim()) {
      wx.showToast({ title: '请填写项目名称', icon: 'none' });
      return;
    }
    this.setData({ saving: true });
    try {
      await invoiceMenuService.saveClientItem(draftPayload(draft));
      wx.showToast({ title: '已保存', icon: 'success' });
      this.setData({ editorVisible: false });
      this.loadMenu();
    } catch (error) {
      wx.showModal({ title: '保存失败', content: error.message, showCancel: false });
    } finally {
      this.setData({ saving: false });
    }
  },

  async autoFillDraft() {
    const draft = this.data.draft || {};
    const query = String(draft.itemName || draft.title || '').trim();
    if (!query || query.length < 2 || this.data.matchLoading) return;
    this.setData({ matchLoading: true, matchTip: '正在按最新税收分类和会计科目匹配...' });
    try {
      const result = await invoiceItemService.searchInvoiceItems({
        q: query,
        businessScenario: draft.businessScenario
      });
      const suggestion = (result.results || [])[0];
      if (!suggestion) {
        this.setData({ matchTip: '未匹配到项目库，请手动填写后由会计复核' });
        return;
      }
      this.setData({
        'draft.itemName': currentTaxItemName(suggestion.itemName || draft.itemName || draft.title),
        'draft.defaultTaxRate': suggestion.defaultTaxRate || draft.defaultTaxRate,
        'draft.businessScenario': suggestion.businessScenario || draft.businessScenario,
        'draft.taxClassificationCode': suggestion.taxClassificationCode || draft.taxClassificationCode,
        'draft.taxClassificationName': suggestion.taxClassificationName || draft.taxClassificationName,
        'draft.accountSubjectCode': suggestion.accountSubjectCode || draft.accountSubjectCode,
        'draft.accountSubjectName': suggestion.accountSubjectName || draft.accountSubjectName,
        matchTip: `已自动填入：${suggestion.taxClassificationName || suggestion.taxClassificationCode || '税收分类'} / ${suggestion.accountSubjectName || suggestion.accountSubjectCode || '会计科目'}`
      });
    } catch (error) {
      this.setData({ matchTip: error.message || '自动匹配失败，请手动填写' });
    } finally {
      this.setData({ matchLoading: false });
    }
  },

  deleteDraft() {
    const id = this.data.draft.id;
    if (!id) return;
    wx.showModal({
      title: '删除项目',
      content: '删除后不会影响全局项目库和历史开票记录。',
      confirmText: '删除',
      success: async (res) => {
        if (!res.confirm) return;
        try {
          await invoiceMenuService.deleteClientItem(id);
          wx.showToast({ title: '已删除', icon: 'success' });
          this.setData({ editorVisible: false });
          this.loadMenu();
        } catch (error) {
          wx.showModal({ title: '删除失败', content: error.message, showCancel: false });
        }
      }
    });
  },

  chooseImportFile() {
    if (!wx.chooseMessageFile) {
      wx.showModal({
        title: '当前微信版本不支持文件选择',
        content: '请升级微信开发者工具后选择 XLSX/CSV/TSV 项目文件。',
        showCancel: false
      });
      return;
    }
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['xlsx', 'xls', 'csv', 'tsv'],
      success: ({ tempFiles }) => {
        const file = tempFiles && tempFiles[0];
        if (file) this.importProjectFile(file);
      }
    });
  },

  async importProjectFile(file) {
    if (this.data.loading) return;
    this.setData({ loading: true });
    wx.showLoading({ title: '导入项目' });
    try {
      const result = await invoiceMenuService.importClientItems(file);
      const report = result.importReport || {};
      wx.hideLoading();
      wx.showModal({
        title: '导入完成',
        content: [
          `业务行：${report.totalRows || 0}`,
          `已保存：${report.savedCount || 0}`,
          `错误行：${(report.errorRows || []).length}`,
          `未知列：${(report.unknownColumns || []).join('、') || '无'}`
        ].join('\n'),
        showCancel: false
      });
      this.loadMenu();
    } catch (error) {
      wx.showModal({ title: '导入失败', content: error.message, showCancel: false });
    } finally {
      this.setData({ loading: false });
      wx.hideLoading();
    }
  }
});
