const sellerProfileService = require('../../services/seller-profile-service');
const productModeService = require('../../services/product-mode-service');
const onboardingService = require('../../services/onboarding-service');
const invoiceRequestService = require('../../services/invoice-request-service');
const { lazyDraftData, lazyDraftMethods } = require('./lazy-draft-controller');
const { messageCenterMethods } = require('./message-controller');
const { attachmentMethods } = require('./attachment-controller');
const { companySearchMethods } = require('./company-search-controller');
const { customerEntryMethods } = require('./customer-entry-controller');
const { ocrMethods } = require('./ocr-controller');
const { requestDetailMethods } = require('./request-detail-controller');
const { itemMemoryMethods } = require('./item-memory-controller');
const { previewSubmitMethods } = require('./preview-submit-controller');
const {
  buildPrefillPatch,
  decodeSourceScene,
  getTenantPreferences,
  searchInvoiceItems
} = require('./invoice-entry-api');
const {
  buildValidationState
} = require('./invoice-submit-helper');
const {
  buildCalculationPatch,
  buildPriceModePatch,
  buildProjectEditorOpenPatch
} = require('./invoice-item-helper');
const {
  buildBusinessScenarioPatch,
  buildFormFieldPatch,
  buildInvoiceSchemaPatch,
  buildInvoiceTypePatch,
  buildItemFieldPatch,
  buildScenarioFieldPatch,
  buildSpecialFieldPatch,
  buildTransportFieldPatch
} = require('./invoice-form-orchestrator');
const {
  getTypeConfig,
  getBusinessTags,
  getSpecialFieldDefinitions
} = require('../../utils/invoice-types-config');
const { normalizeTaxRate } = require('../../utils/tax-rate');
const {
  getBusinessScenarioConfig,
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium,
  resolveInvoiceTypeByMode
} = require('../../utils/business-scenario-config');
const {
  ALL_INVOICE_TYPES,
  BUSINESS_SCENARIO_OPTIONS,
  COMMON_INVOICE_TYPES,
  DEFAULT_TAX_RATES,
  INVOICE_KIND_OPTIONS,
  INVOICE_MEDIUM_OPTIONS,
  INVOICE_MODE_OPTIONS,
  applyScenarioDefaultsToItems,
  buildQuickGuide,
  buildTaxStandardInfo,
  createItem,
  decodeEntrySceneDetails,
  getAttachmentHint,
  getAvailableTaxRates,
  getInvoiceModeKey,
  getScenarioFieldsWithValues,
  getTypeSelectorData,
  normalizePreferences,
  patchTransportFromScenarioField
} = require('./invoice-page-model');

Page({
  data: {
    sampleOnly: productModeService.isSampleOnly(),
    // 票据类型
    invoiceTypes: COMMON_INVOICE_TYPES,
    allInvoiceTypes: ALL_INVOICE_TYPES,
    typeSelectorData: getTypeSelectorData(),
    typeSelectorVisible: false,
    projectEditorVisible: false,
    currentSpecialFields: getSpecialFieldDefinitions('增值税电子普通发票'),
    businessTagOptions: getBusinessTags('增值税电子普通发票'),
    businessTagLabel: '',
    taxRates: DEFAULT_TAX_RATES,
    quickMenuCategories: [],
    selectedMenuCategory: '',
    quickMode: true,
    cartCollapsed: false,
    quickMenuLoading: false,
    quickMenuFallbackUsed: false,
    sourceChannel: 'manual',
    invoiceModeOptions: INVOICE_MODE_OPTIONS,
    invoiceMediumOptions: INVOICE_MEDIUM_OPTIONS,
    invoiceKindOptions: INVOICE_KIND_OPTIONS,
    currentInvoiceModeKey: 'digital_normal',
    businessScenarioOptions: BUSINESS_SCENARIO_OPTIONS,
    currentScenarioFields: getScenarioFieldsWithValues('normal'),
    attachmentHint: getAttachmentHint('normal'),
    itemSearchQuery: '',
    itemSearchResults: [],
    itemSearchLoading: false,
    itemSearchError: '',
    taxCodePanelVisible: false,
    itemSearchOffset: 0,
    itemSearchTotal: 0,
    itemSearchHasMore: false,
    itemSearchCatalogVersion: '',
    showProjectExtraFields: false,
    subjectSearchIndex: -1,
    subjectSearchQuery: '',
    subjectSearchResults: [],
    subjectSearchLoading: false,
    subjectSearchError: '',
    invoiceMemory: null,
    memoryLoading: false,
    memoryError: '',
    memoryAutoApplied: false,
    taxPolicy: null,
    taxPolicySummary: '',
    taxPolicySourceTitle: '',
    taxStandards: null,
    invoiceSchema: null,
    schemaFieldPaths: [],
    taxStandardInfo: buildTaxStandardInfo(null, 'normal'),
    entryCodeInput: '',
    entryProfile: null,
    entryLocked: false,
    entryLoading: false,
    entryMode: 'manual',
    entryToken: '',
    entrySellerLocked: false,
    sellerOrderMode: false,
    orderId: '',
    generalSubmitting: false,
    sourceScene: '',
    scanNoticeTitle: '',
    scanNoticeDesc: '',

    sellerProfile: sellerProfileService.createEmptyProfile(),
    hasSellerProfile: false,
    sellerProfileVerified: false,
    sellerProfilePending: false,
    tenantPreferences: normalizePreferences(),

    form: {
      invoiceType: '数电票（普通）',
      entryCode: '',
      customerId: '',
      invoiceMedium: 'digital',
      invoiceKind: 'normal',
      businessScenario: 'normal',
      scenarioFields: {},
      recipientEmail: '',
      recipientPhone: '',
      sourceScene: '',
      sellerTaxpayerType: 'general',
      taxMethod: 'general',
      taxPolicyVersion: '',
      taxPolicySource: '',
      taxRateLocked: true,
      taxRate: '6%',
      priceMode: 'tax_included',
      headerType: 'company',
      companyName: '',
      taxNumber: '',
      includeTax: true,
      remark: '',
      address: '',
      phone: '',
      bankName: '',
      bankAccount: '',
      businessTag: '',
      special: {}   // 特殊票据类型专属字段（机动车、火车票等）
    },

    items: [createItem('6%')],

    showMore: false,

    transport: {
      vehicleType: '',
      vehicleNumber: '',
      departure: '',
      destination: '',
      cargoName: ''
    },
    showTransport: false,

    searchResults: [],
    searchVisible: false,
    searchLoading: false,
    searchError: '',
    searchSource: '',
    searchSourceLabel: '',
    selectedCompanyId: '',
    companyMatchStatus: '',
    quota: null,

    ocrLoading: false,
    ocrEditorVisible: false,
    ocrDraft: {
      companyName: '',
      taxNumber: '',
      address: ''
    },

    totalAmount: '0.00',
    totalWithoutTax: '0.00',
    totalTax: '0.00',
    discountAdjustment: {
      enabled: false,
      amount: '',
      remarkOnly: false,
      loading: false,
      preview: null,
      error: ''
    },

    previewVisible: false,
    submissionId: '',
    generalSubmissionId: '',
    previewZoomVisible: false,
    previewZoomScrollLeft: 0,
    previewZoomScrollTop: 0,
    previewZoomScale: 1,
    previewZoomStageHeight: 0,
    previewSurface: 'standard',
    sampleEditing: false,
    previewScale: 1,
    previewStageHeight: 0,
    preview: null,
    previewQuality: null,
    preSubmitChecks: [],
    preSubmitGroups: [],
    responsibilitySummary: {},
    preSubmitBlockingCount: 0,
    preSubmitWarningCount: 0,
    preSubmitCustomerAckRequiredCount: 0,
    preSubmitAllPassed: true,
    warningAcknowledged: false,
    lastInvoiceRequest: null,
    editingRequestId: '',
    recentInvoiceRequests: [],
    requestDetailVisible: false,
    requestDetail: null,
    requestDetailFiles: [],
    requestDetailLoading: false,
    downloadingFileId: '',
    attachments: [],
    attachmentUploading: false,
    assistMoreVisible: false,
    voiceRecording: false,
    messages: [],
    unreadMessageCount: 0,
    messageCenterVisible: false,
    ...lazyDraftData,

    qrVisible: false,
    qrLoading: false,
    qrImageUrl: '',
    qrScene: '',
    qrTitle: '扫码进入小程序',
    qrTip: '扫码进入后由微信完成身份识别；业务账号登录仍需后端建立用户绑定。',

    // 票据 OCR 相关
    ocrEnabled: !productModeService.isSampleOnly(),
    invoiceOcrResult: null,
    ocrMissingModalVisible: false,
    missingFields: { blocking: [], warnings: [], canSubmit: false, canSubmitSafely: false },
    fieldStatus: {},
    backendConnected: true,
    backendError: '',
    reconnecting: false,
    quickGuide: buildQuickGuide({
      items: [],
      form: { headerType: 'company', companyName: '', taxNumber: '' },
      selectedCompanyId: ''
    }),
    requestTimeline: [],
    requestDetailTrustText: '',
  },

  async onLoad(options = {}) {
    const entryScene = decodeEntrySceneDetails(options);
    const entryCode = entryScene.entryCode;
    const sellerOrderMode = options.entryMode === 'seller_order';
    const sourceScene = decodeSourceScene(options);
    const legacyGeneralPlate = sourceScene === 'source=invoice';
    const scanNoticeTitle = entryCode ? '客户专属码' : (legacyGeneralPlate ? '旧扫码入口已停用' : '');
    const scanNoticeDesc = entryCode
      ? '已识别客户入口码，购买方资料会自动带入。'
      : (legacyGeneralPlate ? '请联系销售方重新生成带企业范围的通用码。' : '');
    if (entryCode) {
      this.setData({ entryCodeInput: entryCode });
    }
    this.setData({
      sellerOrderMode,
      entryMode: entryScene.entryType || legacyGeneralPlate ? 'scan_pending' : 'manual',
      entrySellerLocked: Boolean(entryScene.entryType || legacyGeneralPlate),
      sourceScene,
      sourceChannel: sourceScene ? 'mini_program_code' : this.data.sourceChannel,
      scanNoticeTitle,
      scanNoticeDesc,
      'form.sourceScene': sourceScene
    });
    await this.loadInitialData();
    if (entryCode && this.data.backendConnected) {
      await this.loadCustomerEntry(entryCode, entryScene.tenantId);
    }
    if (entryScene.entryType && entryScene.tokenCode && this.data.backendConnected) {
      await this.loadInvoiceEntry(entryScene.entryType, entryScene.tokenCode);
    }
    this.applyQueryPrefill(options);
  },

  async onShow() {
    if (this.data.backendConnected) {
      await Promise.all([
        this.loadLatestInvoiceRequest(),
        this.loadMessages(),
        this.loadInvoiceMemory(),
        this.loadTenantPreferences()
      ]);
    }
    this.startMessagePolling();
  },

  onHide() {
    this.stopMessagePolling();
    this.stopRequestDetailPolling();
  },

  onUnload() {
    this.stopMessagePolling();
    this.stopRequestDetailPolling();
  },

  goBack() {
    if (typeof getCurrentPages === 'function' && getCurrentPages().length > 1) {
      wx.navigateBack();
    }
  },

  async loadTenantPreferences() {
    try {
      const result = await getTenantPreferences();
      this.setData({ tenantPreferences: normalizePreferences(result.preferences) });
    } catch (_) {
      // ponytail: profile preferences are cosmetic; keep invoicing usable if this optional read fails.
    }
  },

  refreshQuickGuide() {
    this.setData({ quickGuide: buildQuickGuide(this.data) });
  },

  applyQueryPrefill(options = {}) {
    const patch = buildPrefillPatch(options);
    if (!Object.keys(patch).length) return;
    this.setData(patch, () => {
      this.refreshQuickGuide();
      this.updateFieldStatus();
    });
  },

  handleQuickGuideAction() {
    const active = this.data.quickGuide && this.data.quickGuide.active;
    if (active === 'items') {
      wx.pageScrollTo && wx.pageScrollTo({ scrollTop: 240, duration: 250 });
      return;
    }
    if (active === 'buyer') {
      this.openCompanySearch();
      return;
    }
    this.submitInvoice();
  },

  ...messageCenterMethods,

  ...lazyDraftMethods,

  ...ocrMethods,

  ...requestDetailMethods,

  ...customerEntryMethods,

  ...itemMemoryMethods,

  selectInvoiceMode(event) {
    if (this.data.entrySellerLocked) return;
    const { medium, kind } = event.currentTarget.dataset;
    const invoiceMedium = normalizeInvoiceMedium(medium);
    const invoiceKind = normalizeInvoiceKind(kind);
    const invoiceType = resolveInvoiceTypeByMode(invoiceMedium, invoiceKind);
    this.applyInvoiceType(invoiceType, {
      resetSpecial: true,
      invoiceMedium,
      invoiceKind
    });
  },

  selectInvoiceMedium(event) {
    const invoiceMedium = normalizeInvoiceMedium(event.currentTarget.dataset.key);
    if (invoiceMedium === 'paper' && this.data.form.invoiceMedium !== 'paper') {
      wx.showModal({
        title: '已切换为纸质票',
        content: '纸质票样仅用于录入核对；正式开具仍以税务系统和会计端确认为准。',
        showCancel: false
      });
    }
    this.selectInvoiceMode({
      currentTarget: {
        dataset: {
          medium: invoiceMedium,
          kind: this.data.form.invoiceKind
        }
      }
    });
  },

  selectInvoiceKind(event) {
    this.selectInvoiceMode({
      currentTarget: {
        dataset: {
          medium: this.data.form.invoiceMedium,
          kind: event.currentTarget.dataset.key
        }
      }
    });
  },

  selectBusinessScenario(event) {
    if (this.data.entrySellerLocked) return;
    const businessScenario = normalizeBusinessScenario(event.currentTarget.dataset.key);
    this.setData(buildBusinessScenarioPatch(this.data, businessScenario), () => {
      this.applyTaxPolicyToForm();
      this.refreshInvoiceSchema();
    });
  },

  setScenarioFieldValue(field, value) {
    this.setData(buildScenarioFieldPatch(this.data, field, value), () => {
      this.calculateTotal();
      this.updateFieldStatus();
    });
  },

  updateScenarioField(event) {
    this.setScenarioFieldValue(event.currentTarget.dataset.field, event.detail.value);
  },

  updateScenarioPickerField(event) {
    const field = event.currentTarget.dataset.field;
    const definition = (this.data.currentScenarioFields || []).find((item) => item.key === field) || {};
    const value = definition.inputType === 'select'
      ? (definition.options || [])[Number(event.detail.value)] || ''
      : event.detail.value;
    this.setScenarioFieldValue(field, value);
  },

  async applyTaxPolicyToForm() {
    try {
      const result = await searchInvoiceItems({
        q: (this.data.items[0] && this.data.items[0].name) || getBusinessScenarioConfig(this.data.form.businessScenario).defaultItemName,
        businessScenario: this.data.form.businessScenario,
        entryCode: this.data.form.entryCode,
        customerId: this.data.form.customerId
      });
      const match = (result.results || [])[0];
      const policy = match && match.taxPolicy;
      if (!policy || !policy.defaultTaxRate) throw new Error('未匹配到政策库税率');
      const taxRates = (policy.allowedTaxRates && policy.allowedTaxRates.length)
        ? policy.allowedTaxRates
        : [policy.defaultTaxRate];
      const items = (this.data.items || []).map((item) => ({
        ...item,
        taxRate: taxRates.includes(normalizeTaxRate(item.taxRate)) ? normalizeTaxRate(item.taxRate) : policy.defaultTaxRate,
        taxRateIndex: Math.max(taxRates.indexOf(taxRates.includes(normalizeTaxRate(item.taxRate)) ? normalizeTaxRate(item.taxRate) : policy.defaultTaxRate), 0),
        taxRateLocked: taxRates.length === 1
      }));
      const selectedOption = (policy.taxRateOptions || [])
        .find((option) => option.taxRate === (items[0] && items[0].taxRate));
      const optionSummary = (policy.taxRateOptions || [])
        .map((option) => `${option.taxRate} ${option.condition || ''}`.trim())
        .join('；');
      const sourceTitle = ((policy.sourceDetails || [])[0] && (policy.sourceDetails || [])[0].title)
        || ((policy.source || [])[0])
        || '税务局公开政策';
      this.setData({
        taxPolicy: policy,
        taxPolicySummary: optionSummary || `${policy.reason}${policy.requiresIssuerConfirmation ? '，需会计确认适用条件' : ''}`,
        taxPolicySourceTitle: sourceTitle,
        taxRates,
        items,
        'form.taxRate': (items[0] && items[0].taxRate) || policy.defaultTaxRate,
        'form.sellerTaxpayerType': policy.sellerTaxpayerType,
        'form.taxMethod': policy.taxMethod,
        'form.taxPolicyVersion': policy.version,
        'form.taxPolicySource': policy.source,
        'form.taxRateLocked': taxRates.length === 1,
        'form.taxRateOverrideReason': selectedOption && selectedOption.taxRate !== policy.defaultTaxRate
          ? selectedOption.condition || ''
          : ''
      }, () => {
        this.calculateTotal();
        this.updateFieldStatus();
        this.refreshSamplePreview();
      });
    } catch (error) {
      this.setData({
        taxPolicySummary: '政策库暂不可用，提交后由会计端按政策库锁定税率。',
        taxPolicySourceTitle: '',
        'form.taxRateLocked': true
      }, () => {
        this.calculateTotal();
        this.updateFieldStatus();
        this.refreshSamplePreview();
      });
    }
  },

  async loadInitialData() {
    try {
      const [sellerProfile, requestResult, preferencesResult, , taxStandards, onboardingResult] = await Promise.all([
        sellerProfileService.getProfile(),
        invoiceRequestService.listInvoiceRequests().catch(() => ({ requests: [] })),
        getTenantPreferences().catch(() => ({
          preferences: normalizePreferences()
        })),
        this.loadInvoiceMenu().catch(() => null),
        invoiceRequestService.getTaxStandards().catch(() => null),
        onboardingService.getOnboarding()
      ]);
      const providerCapabilities = onboardingResult.onboarding?.providerCapabilities || {};
      const ocrEnabled = providerCapabilities.licenseOcr?.enabled === true
        || providerCapabilities.invoiceOcr?.enabled === true;
      const tenantPreferences = normalizePreferences(preferencesResult.preferences);
      const recentInvoiceRequests = (requestResult.requests || []).map((item) => this.decorateClientRequest(item));
      const lastInvoiceRequest = recentInvoiceRequests[0] || null;
      const sellerVerification = sellerProfile.sellerVerification || { status: 'missing' };
      const hasSellerProfile = Boolean(sellerProfile.companyName && sellerProfile.taxNumber);
      if (hasSellerProfile) {
        this.setData({
          sellerProfile,
          hasSellerProfile,
          sellerProfileVerified: sellerVerification.status === 'approved',
          sellerProfilePending: sellerVerification.status === 'pending',
          'form.sellerTaxpayerType': sellerProfile.taxpayerType || 'general',
          'form.taxMethod': sellerProfile.taxMethod || 'general',
          'form.invoiceMedium': normalizeInvoiceMedium(sellerProfile.defaultInvoiceMedium || this.data.form.invoiceMedium),
          'form.invoiceKind': normalizeInvoiceKind(sellerProfile.defaultInvoiceKind || this.data.form.invoiceKind),
          'form.invoiceType': resolveInvoiceTypeByMode(
            sellerProfile.defaultInvoiceMedium || this.data.form.invoiceMedium,
            sellerProfile.defaultInvoiceKind || this.data.form.invoiceKind
          ),
          currentInvoiceModeKey: getInvoiceModeKey(
            sellerProfile.defaultInvoiceMedium || this.data.form.invoiceMedium,
            sellerProfile.defaultInvoiceKind || this.data.form.invoiceKind
          ),
          'form.businessScenario': normalizeBusinessScenario(sellerProfile.defaultBusinessScenario || this.data.form.businessScenario),
          currentScenarioFields: getScenarioFieldsWithValues(
            sellerProfile.defaultBusinessScenario || this.data.form.businessScenario,
            this.data.form.scenarioFields
          ),
          attachmentHint: getAttachmentHint(sellerProfile.defaultBusinessScenario || this.data.form.businessScenario),
          tenantPreferences,
          taxStandards,
          ocrEnabled,
          taxStandardInfo: buildTaxStandardInfo(
            taxStandards,
            sellerProfile.defaultBusinessScenario || this.data.form.businessScenario,
            this.data.form.scenarioFields
          ),
          recentInvoiceRequests,
          lastInvoiceRequest,
          backendConnected: true,
          backendError: ''
        }, () => {
          this.applyTaxPolicyToForm();
          this.refreshInvoiceSchema();
        });
        return;
      }
      this.setData({
        sellerProfile: sellerProfileService.createEmptyProfile(),
        hasSellerProfile: false,
        sellerProfileVerified: false,
        sellerProfilePending: false,
        tenantPreferences,
        taxStandards,
        ocrEnabled,
        taxStandardInfo: buildTaxStandardInfo(taxStandards, this.data.form.businessScenario, this.data.form.scenarioFields),
        recentInvoiceRequests,
        lastInvoiceRequest,
        backendConnected: true,
        backendError: ''
      }, () => this.refreshInvoiceSchema());
    } catch (error) {
      this.setData({
        sellerProfile: sellerProfileService.createEmptyProfile(),
        hasSellerProfile: false,
        sellerProfileVerified: false,
        sellerProfilePending: false,
        ocrEnabled: false,
        backendConnected: false,
        backendError: error.message || '登录或资料加载失败'
      });
      wx.showModal({
        title: '登录或资料加载失败',
        content: error.message,
        showCancel: false
      });
    }
  },

  async retryBackendConnection() {
    if (this.data.reconnecting) return;
    this.setData({ reconnecting: true });
    try {
      await this.loadInitialData();
      if (this.data.backendConnected) {
        wx.showToast({ title: '后端连接已恢复', icon: 'success' });
      }
    } finally {
      this.setData({ reconnecting: false });
    }
  },

  async refreshInvoiceSchema() {
    try {
      const result = await invoiceRequestService.getInvoiceSchema({
        invoiceType: this.data.form.invoiceType,
        businessScenario: this.data.form.businessScenario
      });
      this.setData(buildInvoiceSchemaPatch(result));
    } catch (_) {}
  },

  // ── 票据类型选择 ──────────────────────────────────────────────────────

  chooseInvoiceType() {
    if (this.data.entrySellerLocked) return;
    this.setData({ typeSelectorVisible: true });
  },

  closeTypeSelector() {
    this.setData({ typeSelectorVisible: false });
  },

  openProjectEditor() {
    if (this.data.entrySellerLocked) return;
    this.setData(buildProjectEditorOpenPatch(this.data), () => this.updateFieldStatus());
  },

  closeProjectEditor() {
    this.setData({ projectEditorVisible: false }, () => this.calculateTotal());
  },

  toggleProjectExtraFields() {
    this.setData({ showProjectExtraFields: !this.data.showProjectExtraFields });
  },

  selectInvoiceType(event) {
    const invoiceType = event.currentTarget.dataset.type;
    this.applyInvoiceType(invoiceType, { closeSelector: true, resetSpecial: true });
  },

  applyInvoiceType(invoiceType, options) {
    const { error, patch } = buildInvoiceTypePatch(this.data, invoiceType, options || {});
    if (error) {
      wx.showToast({ title: error, icon: 'none' });
      return;
    }
    this.setData(patch, () => {
      this.applyTaxPolicyToForm();
      this.refreshInvoiceSchema();
      if (this.data.previewVisible) this.refreshSamplePreview();
    });
  },

  // ── 购买方信息 ──────────────────────────────────────────────────────

  changeHeaderType(event) {
    const headerType = event.currentTarget.dataset.value;
    const patch = {
      'form.headerType': headerType,
      selectedCompanyId: '',
      companyMatchStatus: '',
      searchSourceLabel: ''
    };
    if (headerType === 'personal') {
      patch['form.taxNumber'] = '';
      patch['form.address'] = '';
      patch['form.phone'] = '';
      patch['form.bankName'] = '';
      patch['form.bankAccount'] = '';
    }
    this.setData(patch, () => this.refreshQuickGuide());
  },

  toggleIncludeTax(event) {
    this.changePriceMode({
      currentTarget: { dataset: { mode: event.detail.value ? 'tax_included' : 'tax_excluded' } }
    });
  },

  changePriceMode(event) {
    const rawMode = event.currentTarget.dataset.mode || event.target.dataset.mode;
    const patch = buildPriceModePatch(this.data, rawMode);
    if (!patch) return;
    this.setData(patch, () => this.calculateTotal());
  },

  chooseBusinessTag() {
    const options = this.data.businessTagOptions || [];
    if (!options.length) return;
    wx.showActionSheet({
      itemList: ['不使用特定业务标签'].concat(options.map((item) => item.label)),
      success: ({ tapIndex }) => {
        this.setData({
          'form.businessTag': tapIndex === 0 ? '' : options[tapIndex - 1].key,
          businessTagLabel: tapIndex === 0 ? '' : options[tapIndex - 1].label
        });
      }
    });
  },

  toggleMore() {
    this.setData({ showMore: !this.data.showMore });
  },

  toggleAssistMore() {
    this.setData({ assistMoreVisible: !this.data.assistMoreVisible });
  },

  ...companySearchMethods,

  // ── 商品明细 ──────────────────────────────────────────────────────

  addItem() {
    this.setData({
      items: [...this.data.items, createItem(this.data.form.taxRate, this.data.taxRates)]
    });
  },

  removeItem(event) {
    const index = Number(event.currentTarget.dataset.index);
    if (this.data.items.length === 1) {
      wx.showToast({ title: '至少保留一个项目', icon: 'none' });
      return;
    }
    const items = this.data.items.filter((_, itemIndex) => itemIndex !== index);
    this.setData({ items }, () => this.calculateTotal());
  },

  calculateTotal() {
    this.setData(buildCalculationPatch(this.data), () => this.refreshQuickGuide());
  },

  async requestDiscountPreview() {
    const state = this.data.discountAdjustment;
    const discountAmount = String(state.amount || '').trim();
    this.setData({ 'discountAdjustment.loading': true, 'discountAdjustment.error': '' });
    try {
      const result = await invoiceRequestService.previewDiscountAdjustment({
        items: this.data.items,
        grossAmount: this.data.totalAmount,
        discountAmount,
        remarkOnly: state.remarkOnly
      });
      const adjustment = result.adjustment
        ? {
          ...result.adjustment,
          key: result.adjustment.adjustmentType || 'commercial_discount',
          label: '商业折扣'
        }
        : null;
      this.setData({
        'discountAdjustment.preview': adjustment,
        'discountAdjustment.error': adjustment && adjustment.errors && adjustment.errors.length
          ? adjustment.errors.join('；')
          : ''
      });
      return adjustment;
    } catch (error) {
      this.setData({ 'discountAdjustment.error': error.message || '折扣预览失败' });
      return null;
    } finally {
      this.setData({ 'discountAdjustment.loading': false });
    }
  },

  toggleDiscountAdjustment(event) {
    this.setData({
      'discountAdjustment.enabled': event.detail.value,
      'discountAdjustment.preview': null,
      'discountAdjustment.error': ''
    });
  },

  updateDiscountAmount(event) {
    this.setData({
      'discountAdjustment.amount': event.detail.value,
      'discountAdjustment.preview': null,
      'discountAdjustment.error': ''
    });
  },

  toggleDiscountRemarkOnly(event) {
    this.setData({
      'discountAdjustment.remarkOnly': event.detail.value.includes('remarkOnly'),
      'discountAdjustment.preview': null,
      'discountAdjustment.error': ''
    });
  },

  async previewDiscountAdjustment() {
    if (!this.data.discountAdjustment.enabled) return;
    const adjustment = await this.requestDiscountPreview();
    if (adjustment && adjustment.canApply) {
      wx.showToast({ title: '折扣已预览', icon: 'success' });
    }
  },

  // ── 字段更新（带实时状态） ──────────────────────────────────────────────

  updateFormField(event) {
    const field = event.currentTarget.dataset.field;
    this.setData(buildFormFieldPatch(field, event.detail.value), () => {
      this.updateFieldStatus();
      this.refreshQuickGuide();
    });
  },

  updateSpecialField(event) {
    const field = event.currentTarget.dataset.field;
    this.setData(buildSpecialFieldPatch(field, event.detail.value), () => this.updateFieldStatus());
  },

  updateTollTaxTreatment(event) {
    const value = ['taxed', 'non_taxed'][Number(event.detail.value)] || '';
    this.setData(buildSpecialFieldPatch('tollTaxTreatment', value), () => this.updateFieldStatus());
  },

  updateItem(event) {
    if (this.data.entrySellerLocked) return;
    const { index, field } = event.currentTarget.dataset;
    this.setData(buildItemFieldPatch(index, field, event.detail.value), () => {
      this.updateFieldStatus();
      this.applyTaxPolicyToForm();
    });
  },

  updateProjectAmount(event) {
    if (this.data.entrySellerLocked) return;
    const amount = Number(event.detail.value || 0);
    const quantity = Number((this.data.items[0] && this.data.items[0].quantity) || 1) || 1;
    this.setData({ 'items[0].unitPrice': amount ? String((amount / quantity).toFixed(2)) : '' }, () => {
      this.calculateTotal();
      this.updateFieldStatus();
    });
  },

  updateTransportField(event) {
    const field = event.currentTarget.dataset.field;
    this.setData(buildTransportFieldPatch(field, event.detail.value));
  },

  toggleTransport() {
    this.setData({ showTransport: !this.data.showTransport });
  },

  // ── 实时字段状态更新 ──────────────────────────────────────────────────

  updateFieldStatus() {
    const { fieldStatus, validation } = buildValidationState(this.data);
    this.setData({
      fieldStatus,
      missingFields: validation
    });
  },

  ...attachmentMethods,

  ...previewSubmitMethods,

  openBatchInvoice() {
    wx.reLaunch({ url: '/pages/batch/index' });
  }
});
