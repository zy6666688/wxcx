const invoiceMenuService = require('../../services/invoice-menu-service');
const {
  getInvoiceMemory,
  searchAccountSubjects,
  searchInvoiceItems: searchInvoiceItemsApi
} = require('./invoice-entry-api');
const { MAPPING_FIELDS } = require('../../utils/tax-mapping-config');
const {
  buildItemMenuSource: buildItemMenuSourceModel,
  buildQuickMenuItemPatch,
  buildSuggestionPatch
} = require('./invoice-item-helper');
const {
  hasSubjectMapping
} = require('./invoice-page-model');

const TAX_CATALOG_PAGE_SIZE = 50;
const ITEM_SEARCH_DEBOUNCE_MS = 250;

const itemMemoryMethods = {
  selectMenuCategory(event) {
    const key = event.currentTarget.dataset.key;
    this.setData({ selectedMenuCategory: key });
  },

  updateItemSearchQuery(event) {
    this.setData({
      itemSearchQuery: event.detail.value,
      itemSearchError: '',
      itemSearchOffset: 0,
      itemSearchHasMore: false
    }, () => {
      clearTimeout(this.itemSearchTimer);
      this.itemSearchTimer = setTimeout(() => {
        this.itemSearchTimer = null;
        if (this.data.taxCodePanelVisible) this.searchInvoiceItems();
      }, ITEM_SEARCH_DEBOUNCE_MS);
    });
  },

  async searchInvoiceItems(event) {
    clearTimeout(this.itemSearchTimer);
    this.itemSearchTimer = null;
    const requestId = Number(this.itemSearchRequestId || 0) + 1;
    this.itemSearchRequestId = requestId;
    const q = String(this.data.itemSearchQuery || '').trim();
    const append = Boolean(event && event.currentTarget && event.currentTarget.dataset.append);
    const offset = append ? (this.data.itemSearchResults || []).length : 0;
    this.setData({ itemSearchLoading: true, itemSearchError: '' });
    try {
      const result = await searchInvoiceItemsApi({
        q,
        source: 'tax_catalog',
        offset,
        limit: TAX_CATALOG_PAGE_SIZE
      });
      if (requestId !== this.itemSearchRequestId) return;
      const pageResults = result.results || [];
      const results = append
        ? (this.data.itemSearchResults || []).concat(pageResults)
        : pageResults;
      this.setData({
        itemSearchResults: results,
        itemSearchOffset: results.length,
        itemSearchTotal: Number(result.total || 0),
        itemSearchHasMore: Boolean(result.hasMore),
        itemSearchCatalogVersion: result.catalogVersion || '',
        itemSearchError: results.length ? '' : '未找到匹配的税收分类编码'
      });
    } catch (error) {
      if (requestId === this.itemSearchRequestId) {
        this.setData({ itemSearchError: error.message || '税收分类目录加载失败' });
      }
    } finally {
      if (requestId === this.itemSearchRequestId) {
        this.setData({ itemSearchLoading: false });
      }
    }
  },

  searchProjectItem() {
    const q = String((this.data.items[0] && this.data.items[0].name) || this.data.itemSearchQuery || '').trim();
    this.setData({
      taxCodePanelVisible: true,
      itemSearchQuery: q,
      itemSearchResults: [],
      itemSearchOffset: 0,
      itemSearchTotal: 0,
      itemSearchHasMore: false
    }, () => this.searchInvoiceItems());
  },

  closeTaxCodePanel() {
    clearTimeout(this.itemSearchTimer);
    this.itemSearchTimer = null;
    this.itemSearchRequestId = Number(this.itemSearchRequestId || 0) + 1;
    this.setData({ taxCodePanelVisible: false, itemSearchLoading: false });
  },

  showAllTaxCatalog() {
    this.setData({
      itemSearchQuery: '',
      itemSearchResults: [],
      itemSearchOffset: 0,
      itemSearchTotal: 0,
      itemSearchHasMore: false,
      itemSearchError: ''
    }, () => this.searchInvoiceItems());
  },

  loadMoreTaxCatalog() {
    if (this.data.itemSearchLoading || !this.data.itemSearchHasMore) return;
    this.searchInvoiceItems({ currentTarget: { dataset: { append: true } } });
  },

  useInvoiceItemSuggestion(event) {
    const index = Number(event.currentTarget.dataset.index);
    const suggestion = this.data.itemSearchResults[index];
    if (!suggestion) return;
    this.applyInvoiceItemSuggestion(suggestion, ['history', 'template'].includes(suggestion.source) ? 'history_memory' : 'item_search');
  },

  updateSubjectSearchQuery(event) {
    const index = Number(event.currentTarget.dataset.index);
    this.setData({
      subjectSearchIndex: index,
      subjectSearchQuery: event.detail.value,
      subjectSearchError: ''
    });
  },

  async searchSubjectMappings(event) {
    const index = Number(event.currentTarget.dataset.index);
    const q = String(this.data.subjectSearchIndex === index ? this.data.subjectSearchQuery : '').trim();
    if (!q) {
      wx.showToast({ title: '请输入项目服务', icon: 'none' });
      return;
    }
    this.setData({
      subjectSearchIndex: index,
      subjectSearchLoading: true,
      subjectSearchError: ''
    });
    try {
      const result = await searchAccountSubjects({ q });
      const results = (result.results || []).filter(hasSubjectMapping);
      this.setData({
        subjectSearchResults: results,
        subjectSearchError: results.length ? '' : '未匹配到项目服务'
      });
    } catch (error) {
      this.setData({ subjectSearchError: error.message || '项目服务搜索失败' });
    } finally {
      this.setData({ subjectSearchLoading: false });
    }
  },

  useSubjectSuggestion(event) {
    const itemIndex = Number(event.currentTarget.dataset.itemIndex);
    const subjectIndex = Number(event.currentTarget.dataset.subjectIndex);
    const suggestion = this.data.subjectSearchResults[subjectIndex];
    const current = (this.data.items || [])[itemIndex];
    if (!suggestion || !current) return;

    const patch = {
      [`items[${itemIndex}].mappingSource`]: suggestion.mappingSource || suggestion.source || 'subject_search',
      [`items[${itemIndex}].mappingConfidence`]: Number(suggestion.mappingConfidence || suggestion.confidence || 0),
      subjectSearchIndex: -1,
      subjectSearchQuery: '',
      subjectSearchResults: [],
      subjectSearchError: ''
    };
    MAPPING_FIELDS.forEach((field) => {
      if (suggestion[field]) patch[`items[${itemIndex}].${field}`] = suggestion[field];
    });
    this.setData(patch, () => this.updateFieldStatus());
  },

  useMemoryItem(event) {
    const index = Number(event.currentTarget.dataset.index);
    const item = this.data.invoiceMemory && this.data.invoiceMemory.commonItems
      ? this.data.invoiceMemory.commonItems[index]
      : null;
    if (!item) return;
    this.applyInvoiceItemSuggestion({
      ...item,
      title: item.title || item.itemName,
      defaultQuantity: item.quantity || item.defaultQuantity || '1',
      defaultUnitPrice: item.unitPrice || item.defaultUnitPrice || '',
      defaultTaxRate: item.taxRate || item.defaultTaxRate
    }, 'history_memory');
  },

  useLastMemory() {
    const memory = this.data.invoiceMemory || {};
    const buyer = (memory.commonBuyers || [])[0];
    const item = (memory.commonItems || [])[0];
    if (buyer) this.useMemoryBuyer({ currentTarget: { dataset: { index: 0 } } });
    if (item) this.useMemoryItem({ currentTarget: { dataset: { index: 0 } } });
    if (!buyer && !item) wx.showToast({ title: '暂无可复用历史', icon: 'none' });
  },

  useMemoryBuyer(event) {
    const index = Number(event.currentTarget.dataset.index);
    const buyer = this.data.invoiceMemory && this.data.invoiceMemory.commonBuyers
      ? this.data.invoiceMemory.commonBuyers[index]
      : null;
    if (!buyer) return;
    this.setData({
      'form.companyName': buyer.companyName || '',
      'form.taxNumber': buyer.taxNumber || '',
      'form.address': buyer.address || '',
      'form.phone': buyer.phone || '',
      'form.bankName': buyer.bankName || '',
      'form.bankAccount': buyer.bankAccount || '',
      selectedCompanyId: buyer.taxNumber || buyer.companyName || '',
      companyMatchStatus: '已使用历史购买方',
      searchSourceLabel: '历史记录'
    }, () => this.refreshQuickGuide());
  },

  applyInvoiceItemSuggestion(suggestion, sourceChannel) {
    this.setData(buildSuggestionPatch(this.data, suggestion, sourceChannel), () => this.applyTaxPolicyToForm());
  },

  async loadInvoiceMemory() {
    if (!this.data.backendConnected || this.data.memoryLoading) return;
    this.setData({ memoryLoading: true, memoryError: '' });
    try {
      const result = await getInvoiceMemory({
        entryCode: this.data.form.entryCode,
        customerId: this.data.form.customerId
      });
      const memory = result.memory || null;
      this.setData({ invoiceMemory: memory }, () => this.maybeAutoApplyMemory(memory));
    } catch (error) {
      this.setData({ memoryError: error.message || '历史记录加载失败' });
    } finally {
      this.setData({ memoryLoading: false });
    }
  },

  maybeAutoApplyMemory(memory) {
    const items = this.data.items || [];
    const hasOnlyEmptyItem = items.length === 1 && !items[0].name && !items[0].unitPrice;
    const hasCustomerScope = Boolean(this.data.form.entryCode || this.data.form.customerId);
    const item = memory && memory.commonItems && memory.commonItems[0];
    if (this.data.memoryAutoApplied || !hasCustomerScope || !hasOnlyEmptyItem || !item) return;
    this.setData({ memoryAutoApplied: true });
    this.applyInvoiceItemSuggestion({
      ...item,
      title: item.title || item.itemName,
      defaultQuantity: item.quantity || item.defaultQuantity || '1',
      defaultUnitPrice: item.unitPrice || item.defaultUnitPrice || '',
      defaultTaxRate: item.taxRate || item.defaultTaxRate
    }, 'history_memory');
  },

  buildItemMenuSource(category, menuItem) {
    return buildItemMenuSourceModel(category, menuItem, this.data.form.invoiceType);
  },

  selectQuickMenuItem(event) {
    const categoryKey = event.currentTarget.dataset.category;
    const itemKey = event.currentTarget.dataset.key;
    const category = this.data.quickMenuCategories.find((entry) => entry.key === categoryKey || entry.id === categoryKey);
    const menuItem = category && category.items.find((entry) => entry.key === itemKey || entry.id === itemKey);
    if (!menuItem) return;
    const patch = buildQuickMenuItemPatch(this.data, category, menuItem, itemKey);
    this.setData(patch, () => {
      this.applyTaxPolicyToForm();
      wx.showToast({ title: menuItem.title === '自定义项目' ? '已添加自定义项' : '已加入开票清单', icon: 'success' });
    });
  },

  toggleCart() {
    this.setData({ cartCollapsed: !this.data.cartCollapsed });
  },

  async loadInvoiceMenu() {
    this.setData({ quickMenuLoading: true });
    try {
      const result = await invoiceMenuService.getInvoiceMenu();
      const categories = Array.isArray(result.categories) ? result.categories : [];
      this.setData({
        quickMenuCategories: categories,
        selectedMenuCategory: categories[0] ? (categories[0].key || categories[0].id) : '',
        quickMenuFallbackUsed: false
      });
    } catch (error) {
      this.setData({
        quickMenuCategories: [],
        selectedMenuCategory: '',
        quickMenuFallbackUsed: false,
        itemSearchError: error.message || '商品项目库加载失败，请稍后重试'
      });
      throw error;
    } finally {
      this.setData({ quickMenuLoading: false });
    }
  }
};

module.exports = {
  itemMemoryMethods
};
