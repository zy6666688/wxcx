const sellerProfileService = require('../../services/seller-profile-service');
const miniProgramCodeService = require('../../services/miniprogram-code-service');
const licenseOcrService = require('../../services/license-ocr-service');
const invoiceOcrService = require('../../services/invoice-ocr-service');
const invoicePreviewService = require('../../services/invoice-preview-service');
const invoiceRequestService = require('../../services/invoice-request-service');
const invoiceMenuService = require('../../services/invoice-menu-service');
const request = require('../../services/request');
const { lazyDraftData, lazyDraftMethods } = require('./lazy-draft-controller');
const { messageCenterMethods } = require('./message-controller');
const { attachmentMethods } = require('./attachment-controller');
const { companySearchMethods } = require('./company-search-controller');
const {
  buildRequestTimeline,
  requestTrustText
} = require('./request-timeline');
const { MAPPING_FIELDS } = require('../../utils/tax-mapping-config');
const { validateInvoiceFields, getFieldStatus, getMissingFieldSection, getTaxRatesForType } = require('../../utils/invoice-validator');
const {
  calculateInvoice,
  convertItemsPriceMode,
  normalizePriceMode,
  priceModeToIncludeTax
} = require('../../utils/invoice-calculator');
const { moneyToChinese } = require('../../utils/money-uppercase');
const {
  buildSubmissionChecks,
  summarizeSubmissionChecks
} = require('../../utils/invoice-submission-safety');
const {
  getCommonTypes,
  getAllTypeNames,
  getTypeConfig,
  getTypeSelectorData,
  getBusinessTags,
  getSpecialFieldDefinitions
} = require('../../utils/invoice-types-config');
const { normalizeTaxRate } = require('../../utils/tax-rate');
const {
  BOSS_BUSINESS_SCENARIO_KEYS,
  BUSINESS_SCENARIOS,
  getBusinessScenarioConfig,
  getScenarioDefaultFields,
  getScenarioFieldDefinitions,
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium,
  normalizeScenarioFields,
  resolveInvoiceTypeByMode,
  validateScenarioFieldValues
} = require('../../utils/business-scenario-config');

// ── 常用票据类型（小程序主界面展示）──────────────────────────────────────────
const COMMON_INVOICE_TYPES = getCommonTypes();
const ALL_INVOICE_TYPES = getAllTypeNames();

// 默认税率表（兜底用）
const DEFAULT_TAX_RATES = ['1%', '3%', '6%', '9%', '13%'];

const QUICK_MENU_CATEGORIES = invoiceMenuService.DEFAULT_INVOICE_MENU_CATEGORIES;
const INVOICE_MODE_OPTIONS = [
  { key: 'digital_special', medium: 'digital', kind: 'special', label: '数电专票' },
  { key: 'digital_normal', medium: 'digital', kind: 'normal', label: '数电普票' },
  { key: 'paper_special', medium: 'paper', kind: 'special', label: '纸质专票' },
  { key: 'paper_normal', medium: 'paper', kind: 'normal', label: '纸质普票' }
];
const INVOICE_MEDIUM_OPTIONS = [
  { key: 'digital', label: '数电' },
  { key: 'paper', label: '纸质' }
];
const INVOICE_KIND_OPTIONS = [
  { key: 'special', label: '专票' },
  { key: 'normal', label: '普票' }
];
const BUSINESS_SCENARIO_OPTIONS = BOSS_BUSINESS_SCENARIO_KEYS.map((key) => BUSINESS_SCENARIOS[key]);
const GUIDE_STEPS = [
  { key: 'items', label: '选项目' },
  { key: 'buyer', label: '填购买方' },
  { key: 'submit', label: '核对提交' }
];
const SCENARIO_ATTACHMENT_HINTS = {
  normal: '可上传合同、订单、付款截图，方便会计核对。',
  construction: '建议上传施工合同、项目资料、结算单或工程确认单。',
  cargo_transport: '建议上传运单、车辆信息、起运到达信息和货物明细。',
  real_estate_lease: '建议上传租赁合同、产权证号、租期和面积资料。',
  tax_service: '建议上传服务说明、申报资料、代理事项或对账截图。'
};

const DEFAULT_TENANT_PREFERENCES = {
  avatarUrl: '',
  autoAuditEnabled: false,
  sendQuotaEnabled: false,
  wechatGroupName: '',
  defaultInvoiceMedium: 'digital',
  defaultInvoiceKind: 'normal',
  defaultBusinessScenario: 'normal'
};

function normalizePreferences(input = {}) {
  return {
    ...DEFAULT_TENANT_PREFERENCES,
    ...input
  };
}

function queryString(params = {}) {
  return Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(value || '')}`)
    .join('&');
}

function getCustomerEntry(code) {
  return request({
    path: `/v1/customer-entry?code=${encodeURIComponent(code || '')}`,
    method: 'GET'
  });
}

function searchInvoiceItems(options = {}) {
  return request({
    path: `/v1/invoice-items/search?${queryString({
      q: options.q,
      businessScenario: options.businessScenario,
      entryCode: options.entryCode,
      customerId: options.customerId
    })}`,
    method: 'GET'
  });
}

function searchAccountSubjects(options = {}) {
  return request({
    path: `/v1/account-subjects/search?${queryString({ q: options.q })}`,
    method: 'GET'
  });
}

function getInvoiceMemory(options = {}) {
  return request({
    path: `/v1/invoice-memory?${queryString({
      entryCode: options.entryCode,
      customerId: options.customerId
    })}`,
    method: 'GET'
  });
}

function getTenantPreferences() {
  return request({ path: '/v1/tenant/preferences', method: 'GET' });
}

// ── 商品项工厂函数 ─────────────────────────────────────────────────────────

function createItem(defaultTaxRate, taxRates) {
  const taxRate = defaultTaxRate || '6%';
  const availableRates = taxRates || DEFAULT_TAX_RATES;
  return {
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    name: '',
    specification: '',
    unit: '项',
    quantity: '1',
    unitPrice: '',
    taxRate,
    taxRateIndex: Math.max(availableRates.indexOf(taxRate), 0),
    priceMode: 'tax_included',
    amount: '0.00',
    amountWithTax: '0.00',
    amountWithoutTax: '0.00',
    taxAmount: '0.00'
  };
}

// ── 税率选择器数据 ─────────────────────────────────────────────────────────

/**
 * 获取当前票据类型对应的税率列表
 */
function getAvailableTaxRates(invoiceType) {
  return getTaxRatesForType(invoiceType);
}

function getInvoiceModeKey(medium, kind) {
  return `${normalizeInvoiceMedium(medium)}_${normalizeInvoiceKind(kind)}`;
}

function decodeEntryScene(options = {}) {
  const raw = options.entry || options.code || options.scene || '';
  const decoded = decodeURIComponent(String(raw || '').trim());
  if (!decoded) return '';
  const match = decoded.match(/(?:entry|code)=([^&]+)/i);
  return (match ? match[1] : decoded).trim();
}

function getScenarioFieldsWithValues(businessScenario, values = {}) {
  const scenarioFields = normalizeScenarioFields(values);
  return getScenarioFieldDefinitions(businessScenario).map((field) => ({
    ...field,
    value: scenarioFields[field.key] || '',
    optionIndex: Math.max((field.options || []).indexOf(scenarioFields[field.key] || ''), 0)
  }));
}

function mergeScenarioFieldsWithDefaults(businessScenario, values = {}) {
  const existing = normalizeScenarioFields(values);
  return {
    ...getScenarioDefaultFields(businessScenario),
    ...Object.fromEntries(Object.entries(existing).filter(([, value]) => String(value || '').trim()))
  };
}

function getAttachmentHint(businessScenario) {
  return SCENARIO_ATTACHMENT_HINTS[normalizeBusinessScenario(businessScenario)] || SCENARIO_ATTACHMENT_HINTS.normal;
}

function hasSubjectMapping(item = {}) {
  return Boolean(
    item.accountSubjectCode
      || item.accountSubjectName
      || item.taxClassificationCode
      || item.taxClassificationName
  );
}

function applyScenarioDefaultsToItems(items, businessScenario, scenarioFields = {}) {
  const config = getBusinessScenarioConfig(businessScenario);
  const currentItems = Array.isArray(items) && items.length ? items : [createItem()];
  const defaultItemNames = new Set(Object.values(BUSINESS_SCENARIOS).map((item) => item.defaultItemName));
  return currentItems.map((item, index) => {
    if (index > 0) return item;
    const currentName = String(item.name || '').trim();
    const shouldUseScenarioDefault = !currentName || defaultItemNames.has(currentName) || Boolean(item.sourceMenu);
    const next = {
      ...item,
      name: shouldUseScenarioDefault ? config.defaultItemName : item.name,
      sourceMenu: shouldUseScenarioDefault ? null : item.sourceMenu
    };
    if (businessScenario === 'real_estate_lease') {
      if (scenarioFields.areaUnit) next.unit = scenarioFields.areaUnit;
      if (scenarioFields.area) next.quantity = scenarioFields.area;
    }
    if (businessScenario === 'agricultural_purchase') {
      if (scenarioFields.agriculturalProductName) next.name = `*农产品*${scenarioFields.agriculturalProductName}`;
      if (scenarioFields.agriculturalUnit) next.unit = scenarioFields.agriculturalUnit;
      if (scenarioFields.agriculturalQuantity) next.quantity = scenarioFields.agriculturalQuantity;
      if (scenarioFields.agriculturalUnitPrice) next.unitPrice = scenarioFields.agriculturalUnitPrice;
    }
    return next;
  });
}

function patchTransportFromScenarioField(transport = {}, field, value) {
  const map = {
    transportVehicleType: 'vehicleType',
    transportVehicleNumber: 'vehicleNumber',
    departurePlace: 'departure',
    arrivalPlace: 'destination',
    cargoName: 'cargoName'
  };
  const target = map[field];
  return target ? { ...transport, [target]: value } : transport;
}

function hasPricedItem(items) {
  return (items || []).some((item) => (
    String(item.name || '').trim()
    && Number(item.quantity || 0) > 0
    && Number(item.unitPrice || 0) > 0
  ));
}

function isBuyerConfirmed(form, selectedCompanyId) {
  if (form.headerType === 'personal') return Boolean(String(form.companyName || '').trim());
  return Boolean(
    selectedCompanyId
    && String(form.companyName || '').trim()
    && String(form.taxNumber || '').trim()
  );
}

function buildQuickGuide(data) {
  const itemReady = hasPricedItem(data.items);
  const buyerReady = isBuyerConfirmed(data.form, data.selectedCompanyId);
  const active = !itemReady ? 'items' : (!buyerReady ? 'buyer' : 'submit');
  const copy = {
    items: {
      title: '先选一个开票项目',
      desc: '选择常用服务后，再按真实交易填写金额。',
      action: '去选择项目'
    },
    buyer: {
      title: '再确认购买方企业',
      desc: '输入简称后点击“查询企业”，选中结果才能避免税号填错。',
      action: '查询企业'
    },
    submit: {
      title: '最后核对样票',
      desc: '样票只用于核对，提交后由会计处理并回传正式发票。',
      action: '生成样票'
    }
  }[active];
  return {
    active,
    currentIndex: GUIDE_STEPS.findIndex((step) => step.key === active),
    steps: GUIDE_STEPS.map((step, index) => ({
      ...step,
      done: index < GUIDE_STEPS.findIndex((entry) => entry.key === active),
      active: step.key === active
    })),
    ...copy
  };
}

function buildTaxStandardInfo(standards, businessScenario, scenarioFields = {}) {
  const sources = standards && standards.sources ? standards.sources : {};
  const fieldCatalog = standards && standards.fieldCatalog ? standards.fieldCatalog : {};
  const scenarios = standards && standards.specialScenarios ? standards.specialScenarios : {};
  const scenarioKey = normalizeBusinessScenario(businessScenario);
  const scenario = scenarios[scenarioKey] || null;
  const fieldKeys = scenario ? (scenario.bossRequiredFields || scenario.fieldKeys || []) : [];
  const sourceIds = scenario ? (scenario.sourceIds || []) : ['sat_digital_invoice_2024_11'];
  const requiredLabels = fieldKeys.map((key) => (fieldCatalog[key] && fieldCatalog[key].label) || key);
  const missingLabels = fieldKeys
    .filter((key) => !String(scenarioFields[key] || '').trim())
    .map((key) => (fieldCatalog[key] && fieldCatalog[key].label) || key);
  const evidenceChecklist = scenario && Array.isArray(scenario.requiredEvidence) && scenario.requiredEvidence.length
    ? scenario.requiredEvidence
    : (scenarioKey !== 'normal' ? ['业务合同或订单', '付款/结算凭证', '税局要求的特定业务资料'] : []);
  const issuerConfirmFields = scenario && Array.isArray(scenario.issuerConfirmFields)
    ? scenario.issuerConfirmFields.map((key) => (fieldCatalog[key] && fieldCatalog[key].label) || key)
    : [];
  const riskPrompts = [
    scenario && scenario.riskLevel === 'high' ? `${scenario.label}需要会计复核税务口径。` : '',
    issuerConfirmFields.length ? `会计确认：${issuerConfirmFields.join('、')}` : ''
  ].filter(Boolean);
  return {
    scenarioKey,
    scenarioLabel: scenario ? scenario.label : (BUSINESS_SCENARIOS[scenarioKey] || BUSINESS_SCENARIOS.normal).label,
    status: scenario ? scenario.status || 'active' : 'active',
    riskLevel: scenario ? scenario.riskLevel || 'low' : 'low',
    requiredLabels,
    missingLabels,
    requiredText: requiredLabels.join('、'),
    missingText: missingLabels.join('、'),
    requiredCountText: `${requiredLabels.length} 项`,
    missingCountText: missingLabels.length ? `${missingLabels.length} 项` : '已采集',
    evidenceChecklist,
    evidenceText: evidenceChecklist.join('、'),
    riskPrompts,
    riskPromptText: riskPrompts.join('；'),
    sourceText: sourceIds.map((id) => (sources[id] && (sources[id].keywords || sources[id].title)) || id).join('；') || '国家税务标准目录',
    sourceCount: Object.keys(sources).length,
    fieldCount: Object.keys(fieldCatalog).length,
    requiresIssuerConfirmation: Boolean(scenario && (scenario.requiresIssuerConfirmation || scenario.riskLevel === 'high'))
  };
}

Page({
  data: {
    // 票据类型
    invoiceTypes: COMMON_INVOICE_TYPES,
    allInvoiceTypes: ALL_INVOICE_TYPES,
    typeSelectorData: getTypeSelectorData(),
    typeSelectorVisible: false,
    currentSpecialFields: getSpecialFieldDefinitions('增值税电子普通发票'),
    businessTagOptions: getBusinessTags('增值税电子普通发票'),
    businessTagLabel: '',
    taxRates: DEFAULT_TAX_RATES,
    quickMenuCategories: QUICK_MENU_CATEGORIES,
    selectedMenuCategory: 'common',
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
    taxStandards: null,
    taxStandardInfo: buildTaxStandardInfo(null, 'normal'),
    entryCodeInput: '',
    entryProfile: null,
    entryLocked: false,
    entryLoading: false,

    sellerProfile: sellerProfileService.createEmptyProfile(),
    hasSellerProfile: false,
    tenantPreferences: normalizePreferences(),

    form: {
      invoiceType: '数电票（普通）',
      entryCode: '',
      customerId: '',
      invoiceMedium: 'digital',
      invoiceKind: 'normal',
      businessScenario: 'normal',
      scenarioFields: {},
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
    previewZoomVisible: false,
    previewZoomScrollLeft: 0,
    previewZoomScrollTop: 0,
    previewZoomScale: 1,
    previewZoomStageHeight: 0,
    previewSurface: 'standard',
    previewScale: 1,
    previewStageHeight: 0,
    preview: null,
    previewQuality: null,
    preSubmitChecks: [],
    preSubmitBlockingCount: 0,
    preSubmitWarningCount: 0,
    preSubmitAllPassed: true,
    warningAcknowledged: false,
    lastInvoiceRequest: null,
    recentInvoiceRequests: [],
    requestDetailVisible: false,
    requestDetail: null,
    requestDetailFiles: [],
    requestDetailLoading: false,
    downloadingFileId: '',
    attachments: [],
    attachmentUploading: false,
    voiceRecording: false,
    messages: [],
    unreadMessageCount: 0,
    messageCenterVisible: false,
    ...lazyDraftData,

    qrVisible: false,
    qrLoading: false,
    qrImageUrl: '',

    // 票据 OCR 相关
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
    await this.loadInitialData();
    const entryCode = decodeEntryScene(options);
    if (entryCode) {
      this.setData({ entryCodeInput: entryCode });
      await this.loadCustomerEntry(entryCode);
    }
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
  },

  onUnload() {
    this.stopMessagePolling();
  },

  async loadLatestInvoiceRequest() {
    try {
      const result = await invoiceRequestService.listInvoiceRequests();
      const requests = result.requests || [];
      const lastInvoiceRequest = requests[0] || null;
      const decoratedRequests = requests.map((item) => this.decorateClientRequest(item));
      const visibleRequest = this.data.requestDetailVisible
        ? decoratedRequests.find((item) => item.id === (this.data.requestDetail && this.data.requestDetail.id))
        : null;
      this.setData({
        recentInvoiceRequests: decoratedRequests,
        lastInvoiceRequest: lastInvoiceRequest ? this.decorateClientRequest(lastInvoiceRequest) : null,
        requestDetail: this.data.requestDetailVisible
          ? (visibleRequest || this.data.requestDetail)
          : this.data.requestDetail
      }, () => this.refreshRequestTimeline());
    } catch (error) {
      if (error.code === 'BACKEND_UNAVAILABLE') {
        this.setData({
          backendConnected: false,
          backendError: error.message
        });
      }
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

  async openRequestDetail(event) {
    const requestId = event && event.currentTarget && event.currentTarget.dataset
      ? event.currentTarget.dataset.requestId
      : '';
    let requestDetail = requestId
      ? this.data.recentInvoiceRequests.find((item) => item.id === requestId)
      : this.data.lastInvoiceRequest;
    if (!requestDetail && requestId) {
      try {
        const result = await invoiceRequestService.listInvoiceRequests();
        const requests = result.requests || [];
        requestDetail = requests.find((item) => item.id === requestId);
        this.setData({ recentInvoiceRequests: requests });
      } catch (error) {
        wx.showToast({ title: error.message || '申请加载失败', icon: 'none' });
        return;
      }
    }
    if (!requestDetail) return;
    this.setData({
      requestDetailVisible: true,
      requestDetail: this.decorateClientRequest(requestDetail),
      requestDetailFiles: [],
      requestDetailLoading: true
    }, () => this.refreshRequestTimeline());
    await this.loadRequestDetailFiles(requestDetail.id);
  },

  async loadRequestDetailFiles(requestId) {
    try {
      const result = await invoiceRequestService.listInvoiceRequestFiles(requestId);
      this.setData({
        requestDetailFiles: result.files || [],
        requestDetailLoading: false
      }, () => this.refreshRequestTimeline());
    } catch (error) {
      this.setData({ requestDetailLoading: false });
      wx.showToast({ title: error.message || '发票文件加载失败', icon: 'none' });
    }
  },

  async downloadFormalInvoiceFile(event) {
    const fileId = event.currentTarget.dataset.id;
    const file = this.data.requestDetailFiles.find((item) => item.id === fileId);
    if (!file || this.data.downloadingFileId) return;
    this.setData({ downloadingFileId: fileId });
    try {
      const tempFilePath = await invoiceRequestService.downloadInvoiceFile(fileId);
      const ext = String(file.fileName || '').split('.').pop().toLowerCase();
      const openableTypes = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'];
      if (!openableTypes.includes(ext)) {
        wx.showModal({
          title: '文件已下载',
          content: `当前微信工具可能无法直接打开 ${ext || '该'} 格式，请在接收端确认文件可用后再交付客户。`,
          showCancel: false
        });
        return;
      }
      wx.openDocument({
        filePath: tempFilePath,
        fileType: ext,
        fail: (error) => {
          wx.showModal({
            title: '文件已下载',
            content: `打开失败：${error.errMsg || '当前工具不支持预览该文件'}。请稍后重试或联系会计。`,
            showCancel: false
          });
        }
      });
    } catch (error) {
      wx.showModal({
        title: '下载失败',
        content: error.message || '请稍后重试',
        showCancel: false
      });
    } finally {
      this.setData({ downloadingFileId: '' });
    }
  },

  closeRequestDetail() {
    this.setData({
      requestDetailVisible: false,
      requestDetail: null,
      requestDetailFiles: [],
      requestDetailLoading: false,
      requestTimeline: [],
      requestDetailTrustText: ''
    });
  },

  decorateClientRequest(request) {
    if (!request) return request;
    const status = request.status;
    let nextAction = 'review';
    let nextActionLabel = '等待会计审核';
    let nextActionDetail = request.nextActionDetail || '会计将核对购买方、项目、税率、科目和附件。';
    let canSupplement = Boolean(request.canSupplement);
    let canDownloadInvoice = Boolean(request.canDownloadInvoice);
    if (status === 'pending' || status === 'claimed' || status === 'reviewing') {
      nextAction = 'review';
      nextActionLabel = '会计正在审核资料';
      nextActionDetail = request.nextActionDetail || '会计将核对购买方、项目、税率、科目和附件。';
    } else if (status === 'rejected' || status === 'needs_customer_info') {
      nextAction = 'supplement';
      nextActionLabel = '请按退回说明补充资料';
      nextActionDetail = request.nextActionDetail || request.rejectionReason || '请按会计说明补充资料，上传后会重新进入审核。';
      canSupplement = true;
    } else if (status === 'ready_to_issue') {
      nextAction = 'issue';
      nextActionLabel = '资料已通过，等待会计开票';
      nextActionDetail = request.nextActionDetail || '资料已通过，会计正在税务系统开票。';
    } else if (status === 'issue_failed') {
      nextAction = 'supplement';
      nextActionLabel = '开票失败，等待补救处理';
      nextActionDetail = request.nextActionDetail || request.manualActionRequired || '开票暂未成功，会计正在处理。';
      canSupplement = true;
    } else if (status === 'issued') {
      nextAction = 'completed';
      nextActionLabel = '已开票，可查看正式文件';
      nextActionDetail = request.nextActionDetail || '正式发票文件回传后可在详情下载。';
      canDownloadInvoice = Boolean(request.formalInvoiceUrl || (request.formalInvoiceFileIds && request.formalInvoiceFileIds.length));
    }
    return {
      ...request,
      nextAction: request.nextAction || nextAction,
      nextActionLabel: request.nextActionLabel || nextActionLabel,
      nextActionDetail,
      canSupplement,
      canDownloadInvoice
    };
  },

  refreshQuickGuide() {
    this.setData({ quickGuide: buildQuickGuide(this.data) });
  },

  refreshRequestTimeline() {
    this.setData({
      requestTimeline: buildRequestTimeline(this.data.requestDetail, this.data.requestDetailFiles),
      requestDetailTrustText: requestTrustText(this.data.requestDetail, this.data.requestDetailFiles)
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

  updateEntryCodeInput(event) {
    this.setData({ entryCodeInput: event.detail.value });
  },

  async loadEntryCode() {
    const code = String(this.data.entryCodeInput || '').trim();
    if (!code) {
      wx.showToast({ title: '请输入客户入口码', icon: 'none' });
      return;
    }
    await this.loadCustomerEntry(code);
  },

  async loadCustomerEntry(code) {
    if (this.data.entryLoading) return;
    this.setData({ entryLoading: true });
    wx.showLoading({ title: '识别客户' });
    try {
      const result = await getCustomerEntry(code);
      const defaults = result.defaults || {};
      const buyer = result.buyer || {};
      const customer = result.customer || {};
      const invoiceMedium = normalizeInvoiceMedium(defaults.invoiceMedium || this.data.form.invoiceMedium);
      const invoiceKind = normalizeInvoiceKind(defaults.invoiceKind || this.data.form.invoiceKind);
      const businessScenario = normalizeBusinessScenario(defaults.businessScenario || this.data.form.businessScenario);
      const scenarioFields = normalizeScenarioFields(defaults.scenarioFields || {});
      const invoiceType = resolveInvoiceTypeByMode(invoiceMedium, invoiceKind);
      const typeConfig = getTypeConfig(invoiceType) || {};
      this.setData({
        entryProfile: result,
        entryLocked: true,
        memoryAutoApplied: false,
        entryCodeInput: result.entry && result.entry.code ? result.entry.code : code,
        'form.entryCode': result.entry && result.entry.code ? result.entry.code : code,
        'form.customerId': customer.id || '',
        'form.invoiceMedium': invoiceMedium,
        'form.invoiceKind': invoiceKind,
        'form.invoiceType': invoiceType,
        'form.businessScenario': businessScenario,
        'form.scenarioFields': scenarioFields,
        'form.taxMethod': defaults.taxMethod || this.data.sellerProfile.taxMethod || 'general',
        'form.businessTag': getBusinessScenarioConfig(businessScenario).businessTag || '',
        'form.companyName': buyer.companyName || '',
        'form.taxNumber': buyer.taxNumber || '',
        'form.address': buyer.address || '',
        'form.phone': buyer.phone || '',
        'form.bankName': buyer.bankName || '',
        'form.bankAccount': buyer.bankAccount || '',
        selectedCompanyId: customer.id || buyer.taxNumber || '',
        companyMatchStatus: customer.companyName ? `入口码已锁定客户档案：${customer.companyName}` : '入口码已识别',
        searchSourceLabel: '客户固定入口码',
        currentInvoiceModeKey: getInvoiceModeKey(invoiceMedium, invoiceKind),
        currentScenarioFields: getScenarioFieldsWithValues(businessScenario, scenarioFields),
        taxStandardInfo: buildTaxStandardInfo(this.data.taxStandards, businessScenario, scenarioFields),
        attachmentHint: getAttachmentHint(businessScenario),
        taxRates: getAvailableTaxRates(invoiceType),
        currentSpecialFields: getSpecialFieldDefinitions(invoiceType),
        businessTagOptions: getBusinessTags(invoiceType),
        businessTagLabel: '',
        showTransport: Boolean(typeConfig.showTransport)
      }, () => {
        this.applyTaxPolicyToForm();
        this.loadInvoiceMemory();
      });
      wx.showToast({ title: '客户资料已带入', icon: 'success' });
    } catch (error) {
      wx.showModal({
        title: '入口码不可用',
        content: error.message || '请改用手动录入',
        showCancel: false
      });
    } finally {
      this.setData({ entryLoading: false });
      wx.hideLoading();
    }
  },

  selectInvoiceMode(event) {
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
    const businessScenario = normalizeBusinessScenario(event.currentTarget.dataset.key);
    const config = getBusinessScenarioConfig(businessScenario);
    const scenarioFields = mergeScenarioFieldsWithDefaults(businessScenario, this.data.form.scenarioFields || {});
    this.setData({
      'form.businessScenario': businessScenario,
      'form.businessTag': config.businessTag || '',
      'form.scenarioFields': scenarioFields,
      currentScenarioFields: getScenarioFieldsWithValues(businessScenario, scenarioFields),
      taxStandardInfo: buildTaxStandardInfo(this.data.taxStandards, businessScenario, scenarioFields),
      attachmentHint: getAttachmentHint(businessScenario),
      items: applyScenarioDefaultsToItems(this.data.items, businessScenario, scenarioFields)
    }, () => this.applyTaxPolicyToForm());
  },

  setScenarioFieldValue(field, value) {
    const scenarioFields = {
      ...(this.data.form.scenarioFields || {}),
      [field]: value
    };
    const patch = {
      [`form.scenarioFields.${field}`]: value,
      currentScenarioFields: getScenarioFieldsWithValues(this.data.form.businessScenario, scenarioFields),
      taxStandardInfo: buildTaxStandardInfo(this.data.taxStandards, this.data.form.businessScenario, scenarioFields)
    };
    if (field === 'area' || field === 'areaUnit' || /^agricultural(ProductName|Quantity|Unit|UnitPrice)$/.test(field)) {
      patch.items = applyScenarioDefaultsToItems(this.data.items, this.data.form.businessScenario, scenarioFields);
    }
    if (this.data.form.businessScenario === 'cargo_transport') {
      patch.transport = patchTransportFromScenarioField(this.data.transport, field, value);
    }
    this.setData({
      ...patch
    }, () => {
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
      const taxRates = [policy.defaultTaxRate];
      const items = (this.data.items || []).map((item) => ({
        ...item,
        taxRate: policy.defaultTaxRate,
        taxRateIndex: 0,
        taxRateLocked: true
      }));
      this.setData({
        taxPolicy: policy,
        taxPolicySummary: `${policy.reason}${policy.requiresIssuerConfirmation ? '，需会计确认适用条件' : ''}`,
        taxRates,
        items,
        'form.taxRate': policy.defaultTaxRate,
        'form.sellerTaxpayerType': policy.sellerTaxpayerType,
        'form.taxMethod': policy.taxMethod,
        'form.taxPolicyVersion': policy.version,
        'form.taxPolicySource': policy.source,
        'form.taxRateLocked': true
      }, () => {
        this.calculateTotal();
        this.updateFieldStatus();
      });
    } catch (error) {
      this.setData({
        taxPolicySummary: '政策库暂不可用，提交后由会计端按政策库锁定税率。',
        'form.taxRateLocked': true
      }, () => {
        this.calculateTotal();
        this.updateFieldStatus();
      });
    }
  },

  selectMenuCategory(event) {
    const key = event.currentTarget.dataset.key;
    this.setData({ selectedMenuCategory: key });
  },

  updateItemSearchQuery(event) {
    this.setData({
      itemSearchQuery: event.detail.value,
      itemSearchError: ''
    });
  },

  async searchInvoiceItems() {
    const q = String(this.data.itemSearchQuery || '').trim();
    if (!q) {
      wx.showToast({ title: '请输入项目关键词', icon: 'none' });
      return;
    }
    this.setData({ itemSearchLoading: true, itemSearchError: '' });
    try {
      const result = await searchInvoiceItems({
        q,
        businessScenario: this.data.form.businessScenario,
        entryCode: this.data.form.entryCode,
        customerId: this.data.form.customerId
      });
      const results = (result.results || []).filter((item) => item.source !== 'mapping');
      this.setData({
        itemSearchResults: results,
        itemSearchError: results.length ? '' : '未匹配到项目，请手动填写项目名称'
      });
    } catch (error) {
      this.setData({ itemSearchError: error.message || '项目搜索失败' });
    } finally {
      this.setData({ itemSearchLoading: false });
    }
  },

  useInvoiceItemSuggestion(event) {
    const index = Number(event.currentTarget.dataset.index);
    const suggestion = this.data.itemSearchResults[index];
    if (!suggestion) return;
    if (suggestion.source === 'mapping') return;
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
      wx.showToast({ title: '请输入会计科目', icon: 'none' });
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
        subjectSearchError: results.length ? '' : '未匹配到会计科目'
      });
    } catch (error) {
      this.setData({ subjectSearchError: error.message || '会计科目搜索失败' });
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
    if (buyer) {
      this.useMemoryBuyer({ currentTarget: { dataset: { index: 0 } } });
    }
    if (item) {
      this.useMemoryItem({ currentTarget: { dataset: { index: 0 } } });
    }
    if (!buyer && !item) {
      wx.showToast({ title: '暂无可复用历史', icon: 'none' });
    }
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
    }, () => this.updateQuickGuide());
  },

  applyInvoiceItemSuggestion(suggestion, sourceChannel) {
    const businessScenario = normalizeBusinessScenario(suggestion.businessScenario);
    const scenarioFields = mergeScenarioFieldsWithDefaults(
      businessScenario,
      suggestion.scenarioFields || this.data.form.scenarioFields || {}
    );
    const invoiceType = suggestion.invoiceType || this.data.form.invoiceType;
    const taxRates = getAvailableTaxRates(invoiceType);
    const taxRate = normalizeTaxRate(suggestion.defaultTaxRate || this.data.form.taxRate) || taxRates[0] || '6%';
    const invoiceMedium = normalizeInvoiceMedium('', invoiceType);
    const invoiceKind = normalizeInvoiceKind('', invoiceType);
    const priceMode = normalizePriceMode(suggestion.priceMode || this.data.form.priceMode || 'tax_included');
    const nextItem = {
      ...createItem(taxRate, taxRates),
      name: suggestion.itemName || suggestion.title || '',
      specification: suggestion.specification || '',
      unit: suggestion.unit || '项',
      quantity: String(suggestion.defaultQuantity || '1'),
      unitPrice: String(suggestion.defaultUnitPrice || ''),
      taxRate,
      taxRateIndex: Math.max(taxRates.indexOf(taxRate), 0),
      sourceMenu: suggestion.sourceMenu || null,
      mappingSource: suggestion.mappingSource || '',
      mappingConfidence: Number(suggestion.mappingConfidence || 0),
      memoryTemplateId: suggestion.source === 'template' ? suggestion.id || '' : '',
      memoryTemplateKey: suggestion.source === 'template' ? suggestion.key || '' : ''
    };
    MAPPING_FIELDS.forEach((field) => {
      if (suggestion[field]) nextItem[field] = suggestion[field];
    });
    const currentItems = this.data.items || [];
    const hasOnlyEmptyItem = currentItems.length === 1
      && !currentItems[0].name
      && !currentItems[0].unitPrice;
    this.setData({
      'form.invoiceType': invoiceType,
      'form.invoiceMedium': invoiceMedium,
      'form.invoiceKind': invoiceKind,
      'form.businessScenario': businessScenario,
      'form.businessTag': getBusinessScenarioConfig(businessScenario).businessTag || '',
      'form.scenarioFields': scenarioFields,
      'form.priceMode': priceMode,
      'form.includeTax': priceModeToIncludeTax(priceMode),
      'form.remark': suggestion.remark || this.data.form.remark || '',
      currentInvoiceModeKey: getInvoiceModeKey(invoiceMedium, invoiceKind),
      currentScenarioFields: getScenarioFieldsWithValues(businessScenario, scenarioFields),
      taxStandardInfo: buildTaxStandardInfo(this.data.taxStandards, businessScenario, scenarioFields),
      attachmentHint: getAttachmentHint(businessScenario),
      taxRates,
      currentSpecialFields: getSpecialFieldDefinitions(invoiceType),
      businessTagOptions: getBusinessTags(invoiceType),
      itemSearchQuery: suggestion.title || suggestion.itemName || this.data.itemSearchQuery,
      itemSearchResults: [],
      itemSearchError: '',
      items: hasOnlyEmptyItem ? [nextItem] : currentItems.concat(nextItem),
      quickMode: true,
      cartCollapsed: false,
      sourceChannel
    }, () => this.applyTaxPolicyToForm());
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
    const source = {
      menuItemId: menuItem.id || menuItem.key,
      menuTitle: menuItem.title,
      categoryId: category.id || category.key,
      categoryName: category.name,
      invoiceType: menuItem.invoiceType || this.data.form.invoiceType,
      defaultTaxRate: menuItem.defaultTaxRate || menuItem.taxRate,
      requires: menuItem.requires || {}
    };
    MAPPING_FIELDS.forEach((field) => {
      if (menuItem[field]) source[field] = menuItem[field];
    });
    return source;
  },

  selectQuickMenuItem(event) {
    const categoryKey = event.currentTarget.dataset.category;
    const itemKey = event.currentTarget.dataset.key;
    const category = this.data.quickMenuCategories.find((entry) => entry.key === categoryKey || entry.id === categoryKey);
    const menuItem = category && category.items.find((entry) => entry.key === itemKey || entry.id === itemKey);
    if (!menuItem) return;

    const invoiceType = menuItem.invoiceType || this.data.form.invoiceType;
    const typeConfig = getTypeConfig(invoiceType);
    const taxRates = getAvailableTaxRates(invoiceType);
    const menuTaxRate = normalizeTaxRate(menuItem.defaultTaxRate || menuItem.taxRate || this.data.form.taxRate);
    const defaultTaxRate = normalizeTaxRate(typeConfig && typeConfig.defaultTaxRate);
    const taxRate = taxRates.includes(menuTaxRate)
      ? menuTaxRate
      : (taxRates.includes(defaultTaxRate) ? defaultTaxRate : taxRates[0] || this.data.form.taxRate);
    const nextItem = {
      ...createItem(taxRate, taxRates),
      name: menuItem.itemName,
      specification: menuItem.specification || '',
      unit: menuItem.unit || '项',
      quantity: String(menuItem.defaultQuantity || menuItem.quantity || '1'),
      unitPrice: menuItem.amountMode === 'fixed'
        ? String(menuItem.defaultUnitPrice ?? menuItem.unitPrice ?? '')
        : '',
      taxRate,
      taxRateIndex: Math.max(taxRates.indexOf(taxRate), 0),
      sourceMenu: itemKey === 'custom-item' ? null : this.buildItemMenuSource(category, menuItem)
    };
    MAPPING_FIELDS.forEach((field) => {
      if (menuItem[field]) nextItem[field] = menuItem[field];
    });

    const currentItems = this.data.items || [];
    const hasOnlyEmptyItem = currentItems.length === 1
      && !currentItems[0].name
      && !currentItems[0].unitPrice;
    const items = hasOnlyEmptyItem ? [nextItem] : currentItems.concat(nextItem);
    const patch = {
      items,
      quickMode: itemKey !== 'custom-item',
      cartCollapsed: false,
      sourceChannel: itemKey === 'custom-item' ? 'manual' : 'quick_menu'
    };
    if (invoiceType !== this.data.form.invoiceType && typeConfig) {
      patch['form.invoiceType'] = invoiceType;
      patch['form.taxRate'] = taxRate;
      patch.taxRates = taxRates;
      patch.currentSpecialFields = getSpecialFieldDefinitions(invoiceType);
      patch.showTransport = Boolean(typeConfig.showTransport || (menuItem.requires && menuItem.requires.transport));
    } else if (menuItem.requires && menuItem.requires.transport) {
      patch.showTransport = true;
    }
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
      const categories = result.categories && result.categories.length
        ? result.categories
        : QUICK_MENU_CATEGORIES;
      this.setData({
        quickMenuCategories: categories,
        selectedMenuCategory: categories[0] ? (categories[0].key || categories[0].id) : 'common',
        quickMenuFallbackUsed: false
      });
    } catch (error) {
      this.setData({
        quickMenuCategories: QUICK_MENU_CATEGORIES,
        selectedMenuCategory: QUICK_MENU_CATEGORIES[0].key,
        quickMenuFallbackUsed: true
      });
      if (error.code !== 'BACKEND_UNAVAILABLE') {
        wx.showToast({ title: '菜单已使用本地默认项', icon: 'none' });
      }
      throw error;
    } finally {
      this.setData({ quickMenuLoading: false });
    }
  },

  async loadInitialData() {
    try {
      const [sellerProfile, requestResult, preferencesResult, , taxStandards] = await Promise.all([
        sellerProfileService.getProfile(),
        invoiceRequestService.listInvoiceRequests(),
        getTenantPreferences().catch(() => ({
          preferences: normalizePreferences()
        })),
        this.loadInvoiceMenu(),
        invoiceRequestService.getTaxStandards().catch(() => null)
      ]);
      const tenantPreferences = normalizePreferences(preferencesResult.preferences);
      const recentInvoiceRequests = (requestResult.requests || []).map((item) => this.decorateClientRequest(item));
      const lastInvoiceRequest = recentInvoiceRequests[0] || null;
      if (sellerProfile) {
        this.setData({
          sellerProfile,
          hasSellerProfile: true,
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
          taxStandardInfo: buildTaxStandardInfo(
            taxStandards,
            sellerProfile.defaultBusinessScenario || this.data.form.businessScenario,
            this.data.form.scenarioFields
          ),
          recentInvoiceRequests,
          lastInvoiceRequest,
          backendConnected: true,
          backendError: ''
        }, () => this.applyTaxPolicyToForm());
        return;
      }
      this.setData({
        tenantPreferences,
        taxStandards,
        taxStandardInfo: buildTaxStandardInfo(taxStandards, this.data.form.businessScenario, this.data.form.scenarioFields),
        recentInvoiceRequests,
        lastInvoiceRequest,
        backendConnected: true,
        backendError: ''
      });
    } catch (error) {
      const backendUnavailable = error.code === 'BACKEND_UNAVAILABLE';
      this.setData({
        backendConnected: !backendUnavailable,
        backendError: error.message || '登录或资料加载失败'
      });
      if (!backendUnavailable) {
        wx.showModal({
          title: '登录或资料加载失败',
          content: error.message,
          showCancel: false
        });
      }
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

  // ── 票据类型选择 ──────────────────────────────────────────────────────

  chooseInvoiceType() {
    this.setData({ typeSelectorVisible: true });
  },

  closeTypeSelector() {
    this.setData({ typeSelectorVisible: false });
  },

  selectInvoiceType(event) {
    const invoiceType = event.currentTarget.dataset.type;
    this.applyInvoiceType(invoiceType, { closeSelector: true, resetSpecial: true });
  },

  applyInvoiceType(invoiceType, options) {
    const config = getTypeConfig(invoiceType);
    if (!config) {
      wx.showToast({ title: '暂不支持该票据类型', icon: 'none' });
      return;
    }

    const taxRates = getAvailableTaxRates(invoiceType);
    const defaultTaxRate = normalizeTaxRate(config.defaultTaxRate) || taxRates[0] || '6%';
    const rateIndex = Math.max(taxRates.indexOf(defaultTaxRate), 0);
    const invoiceMedium = options && options.invoiceMedium
      ? normalizeInvoiceMedium(options.invoiceMedium)
      : normalizeInvoiceMedium('', invoiceType);
    const invoiceKind = options && options.invoiceKind
      ? normalizeInvoiceKind(options.invoiceKind)
      : normalizeInvoiceKind('', invoiceType);
    const patch = {
      'form.invoiceType': invoiceType,
      'form.invoiceMedium': invoiceMedium,
      'form.invoiceKind': invoiceKind,
      'form.taxRate': defaultTaxRate,
      taxRates,
      currentInvoiceModeKey: getInvoiceModeKey(invoiceMedium, invoiceKind),
      currentSpecialFields: getSpecialFieldDefinitions(invoiceType),
      businessTagOptions: getBusinessTags(invoiceType),
      businessTagLabel: '',
      showTransport: Boolean(config.showTransport)
    };
    if (options && options.closeSelector) patch.typeSelectorVisible = false;
    if (options && options.resetSpecial) {
      patch['form.special'] = {};
      patch['form.businessTag'] = '';
    }

    const items = this.data.items.map((item) => ({
      ...item,
      taxRate: defaultTaxRate,
      taxRateIndex: rateIndex
    }));
    patch.items = items;
    this.setData(patch, () => {
      this.applyTaxPolicyToForm();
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
    if (!rawMode) return;
    const priceMode = normalizePriceMode(rawMode);
    if (priceMode === this.data.form.priceMode) return;
    const items = convertItemsPriceMode(
      this.data.items,
      priceMode,
      this.data.form.priceMode || (this.data.form.includeTax === false ? 'tax_excluded' : 'tax_included')
    );
    this.setData({
      'form.priceMode': priceMode,
      'form.includeTax': priceModeToIncludeTax(priceMode),
      items
    }, () => this.calculateTotal());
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
    const priceMode = this.data.form.priceMode || (this.data.form.includeTax === false ? 'tax_excluded' : 'tax_included');
    const calculation = calculateInvoice(this.data.items, priceMode);
    const resetDiscountPreview = this.data.discountAdjustment.preview
      ? {
        'discountAdjustment.preview': null,
        'discountAdjustment.error': '金额变更后请重新预览折扣。'
      }
      : {};
    this.setData({
      items: calculation.items,
      'form.priceMode': calculation.priceMode,
      'form.includeTax': calculation.includeTax,
      totalAmount: calculation.amountWithTax,
      totalWithoutTax: calculation.amountWithoutTax,
      totalTax: calculation.taxAmount,
      ...resetDiscountPreview
    }, () => this.refreshQuickGuide());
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
    this.setData({
      [`form.${field}`]: event.detail.value
    }, () => {
      this.updateFieldStatus();
      this.refreshQuickGuide();
    });
  },

  updateSpecialField(event) {
    const field = event.currentTarget.dataset.field;
    this.setData({
      [`form.special.${field}`]: event.detail.value
    }, () => this.updateFieldStatus());
  },

  updateItem(event) {
    const { index, field } = event.currentTarget.dataset;
    this.setData({
      [`items[${index}].${field}`]: event.detail.value
    }, () => {
      this.updateFieldStatus();
      this.applyTaxPolicyToForm();
    });
  },

  updateTransportField(event) {
    const field = event.currentTarget.dataset.field;
    this.setData({
      [`transport.${field}`]: event.detail.value
    });
  },

  toggleTransport() {
    this.setData({ showTransport: !this.data.showTransport });
  },

  // ── 营业执照 OCR ──────────────────────────────────────────────────────

  async recognizeLicense() {
    if (this.data.ocrLoading) return;
    this.setData({ ocrLoading: true });
    wx.showLoading({ title: '识别营业执照' });
    try {
      const result = await licenseOcrService.recognizeLicense();
      const company = result.company || {};
      this.setData({
        ocrLoading: false,
        ocrEditorVisible: true,
        ocrDraft: {
          companyName: company.name || '',
          taxNumber: company.taxNumber || '',
          address: company.address || ''
        }
      });
    } catch (error) {
      this.setData({ ocrLoading: false });
      if (!error.cancelled) {
        wx.showModal({ title: '识别失败', content: error.message, showCancel: false });
      }
    } finally {
      wx.hideLoading();
    }
  },

  updateOcrField(event) {
    const field = event.currentTarget.dataset.field;
    this.setData({ [`ocrDraft.${field}`]: event.detail.value });
  },

  closeOcrEditor() {
    this.setData({ ocrEditorVisible: false });
  },

  async confirmOcrCompany() {
    const company = {
      name: this.data.ocrDraft.companyName.trim(),
      taxNumber: this.data.ocrDraft.taxNumber.trim().toUpperCase(),
      address: this.data.ocrDraft.address.trim()
    };
    if (!company.name || !company.taxNumber) {
      wx.showToast({ title: '请核对企业全称和信用代码', icon: 'none' });
      return;
    }
    wx.showLoading({ title: '保存企业资料' });
    try {
      const result = await licenseOcrService.saveToHistory(company);
      const saved = result.company;
      this.setData({
        'form.companyName': saved.name,
        'form.taxNumber': saved.taxNumber,
        'form.address': saved.address,
        selectedCompanyId: saved.id || saved.taxNumber,
        companyMatchStatus: `已通过营业执照 OCR 确认：${saved.name}`,
        searchSourceLabel: '营业执照 OCR',
        ocrEditorVisible: false
      }, () => {
        this.updateFieldStatus();
        this.refreshQuickGuide();
      });
      wx.showToast({ title: '已识别并保存', icon: 'success' });
    } catch (error) {
      wx.showModal({ title: '保存失败', content: error.message, showCancel: false });
    } finally {
      wx.hideLoading();
    }
  },

  // ── 票据 OCR 识别 ──────────────────────────────────────────────────────

  async recognizeInvoiceOcr() {
    if (this.data.ocrLoading) return;
    this.setData({ ocrLoading: true });
    try {
      const result = await invoiceOcrService.recognizeInvoice();
      this.setData({ ocrLoading: false });

      if (!result.success) {
        const partial = result.partial || {};
        const validation = validateInvoiceFields(
          this.mapOcrToForm(partial),
          partial.items || [],
          this.data.sellerProfile
        );
        this.setData({
          invoiceOcrResult: result,
          missingFields: validation,
          ocrMissingModalVisible: true
        });
        return;
      }

      const { data } = result;
      const form = this.mapOcrToForm(data);
      const items = this.mapOcrToItems(data.items);
      const validation = validateInvoiceFields(form, items, this.data.sellerProfile);

      // 根据识别到的票据类型更新税率选择器
      const invoiceType = data.invoiceType || this.data.form.invoiceType;
      const taxRates = getAvailableTaxRates(invoiceType);
      const typeConfig = getTypeConfig(invoiceType);

      this.setData({
        invoiceOcrResult: result,
        taxRates,
        currentSpecialFields: getSpecialFieldDefinitions(invoiceType),
        businessTagOptions: getBusinessTags(invoiceType),
        businessTagLabel: '',
        'form.invoiceType': invoiceType,
        'form.taxRate': normalizeTaxRate(typeConfig && typeConfig.defaultTaxRate) || this.data.form.taxRate,
        'form.businessTag': '',
        'form.companyName': data.buyer ? (data.buyer.companyName || '') : '',
        'form.taxNumber': data.buyer ? (data.buyer.taxNumber || '') : '',
        'form.address': data.buyer ? (data.buyer.address || '') : '',
        'form.phone': data.buyer ? (data.buyer.phone || '') : '',
        'form.bankName': data.buyer ? (data.buyer.bankName || '') : '',
        'form.bankAccount': data.buyer ? (data.buyer.bankAccount || '') : '',
        'form.special': data.special || {},
        selectedCompanyId: '',
        companyMatchStatus: data.buyer && data.buyer.companyName
          ? '发票 OCR 已回填购买方，请点击“查询企业”确认真实企业'
          : '',
        searchSourceLabel: data.buyer && data.buyer.companyName ? '发票 OCR 待核验' : '',
        items: items.length > 0 ? items : this.data.items,
        showTransport: Boolean(
          (typeConfig && typeConfig.showTransport) ||
          (data.transport && Object.values(data.transport).some(v => v))
        ),
        missingFields: validation,
        ocrMissingModalVisible: validation.blocking.length > 0 || validation.warnings.length > 0
      });

      this.calculateTotal();

      if (validation.blocking.length === 0 && validation.warnings.length === 0) {
        wx.showToast({ title: '识别成功！', icon: 'success' });
      } else {
        wx.showToast({ title: '识别完成，请核对补充', icon: 'none', duration: 2000 });
      }
    } catch (error) {
      this.setData({ ocrLoading: false });
      if (!error.cancelled) {
        wx.showToast({ title: error.message || '识别失败', icon: 'none' });
      }
    }
  },

  mapOcrToForm(data) {
    return {
      ...this.data.form,
      invoiceType: data && data.invoiceType ? data.invoiceType : this.data.form.invoiceType,
      companyName: data && data.buyer ? (data.buyer.companyName || '') : '',
      taxNumber: data && data.buyer ? (data.buyer.taxNumber || '') : '',
      address: data && data.buyer ? (data.buyer.address || '') : '',
      phone: data && data.buyer ? (data.buyer.phone || '') : '',
      bankName: data && data.buyer ? (data.buyer.bankName || '') : '',
      bankAccount: data && data.buyer ? (data.buyer.bankAccount || '') : '',
      special: data && data.special ? data.special : this.data.form.special
    };
  },

  mapOcrToItems(ocrItems) {
    if (!ocrItems || ocrItems.length === 0) return [];
    const taxRates = getAvailableTaxRates(this.data.form.invoiceType);
    return ocrItems.map((item, idx) => {
      const normalizedDefaultRate = normalizeTaxRate(item.taxRate || this.data.form.taxRate || '6%');
      const taxRate = taxRates.includes(normalizedDefaultRate)
        ? normalizedDefaultRate
        : taxRates[0] || this.data.form.taxRate || '6%';
      return {
        id: `ocr-item-${Date.now()}-${idx}`,
        name: item.name || '',
        specification: item.specification || '',
        unit: item.unit || '项',
        quantity: item.quantity || '1',
        unitPrice: item.unitPrice || '',
        taxRate,
        taxRateIndex: Math.max(taxRates.indexOf(taxRate), 0),
        amount: item.amount || '0.00',
        amountWithTax: item.amountWithTax || item.amount || '0.00',
        amountWithoutTax: item.amountWithoutTax || '0.00',
        taxAmount: item.taxAmount || '0.00'
      };
    });
  },

  closeOcrMissing() {
    this.setData({ ocrMissingModalVisible: false });
  },

  goToFillMissing() {
    const section = getMissingFieldSection(this.data.missingFields);
    this.setData({ ocrMissingModalVisible: false });
    if (!this.data.showMore && section === 'more-section') {
      this.setData({ showMore: true });
    }
    wx.pageScrollTo && wx.pageScrollTo({ scrollTop: 0, duration: 300 });
  },

  // ── 实时字段状态更新 ──────────────────────────────────────────────────

  updateFieldStatus() {
    const status = getFieldStatus(this.data.form, this.data.items, this.data.sellerProfile);
    const validation = validateInvoiceFields(this.data.form, this.data.items, this.data.sellerProfile);
    this.setData({
      fieldStatus: status,
      missingFields: validation
    });
  },

  ...attachmentMethods,

  buildBuyerMeta() {
    const isPersonal = this.data.form.headerType === 'personal';
    return {
      headerType: this.data.form.headerType,
      verified: isPersonal || Boolean(this.data.selectedCompanyId),
      selectedCompanyId: this.data.selectedCompanyId,
      sourceLabel: isPersonal ? '个人抬头' : this.data.searchSourceLabel,
      matchStatus: isPersonal ? '个人抬头无需企业核验' : this.data.companyMatchStatus,
      verifiedAt: isPersonal || this.data.selectedCompanyId ? new Date().toISOString() : ''
    };
  },

  buildMenuSelections() {
    return (this.data.items || [])
      .filter((item) => item.sourceMenu)
      .map((item) => {
        const selection = {
          menuItemId: item.sourceMenu.menuItemId,
          menuTitle: item.sourceMenu.menuTitle,
          categoryId: item.sourceMenu.categoryId,
          categoryName: item.sourceMenu.categoryName,
          invoiceType: item.sourceMenu.invoiceType || this.data.form.invoiceType,
          itemName: item.name,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          taxRate: item.taxRate,
          requires: item.sourceMenu.requires || {}
        };
        MAPPING_FIELDS.forEach((field) => {
          if (item[field] || item.sourceMenu[field]) {
            selection[field] = item[field] || item.sourceMenu[field];
          }
        });
        return selection;
      });
  },

  buildPreSubmitState(preview, quality) {
    const menuSelections = this.buildMenuSelections();
    const checks = buildSubmissionChecks({
      form: this.data.form,
      items: this.data.items,
      sellerProfile: this.data.sellerProfile,
      attachments: this.data.attachments,
      selectedCompanyId: this.data.selectedCompanyId,
      searchSourceLabel: this.data.searchSourceLabel,
      latestRequest: this.data.lastInvoiceRequest,
      totalAmount: preview.totalAmount,
      quality
    });
    const taxStandardInfo = this.data.taxStandardInfo || {};
    if (taxStandardInfo.scenarioKey !== 'normal') {
      checks.push({
        key: 'tax_standard_scenario_fields',
        title: `${taxStandardInfo.scenarioLabel || '特殊业务'}标准字段`,
        status: taxStandardInfo.missingLabels && taxStandardInfo.missingLabels.length ? 'blocked' : 'passed',
        detail: taxStandardInfo.missingLabels && taxStandardInfo.missingLabels.length
          ? `以下必要事实字段待补充：${taxStandardInfo.missingLabels.join('、')}`
          : `已按标准目录采集：${(taxStandardInfo.requiredLabels || []).join('、') || '无额外字段'}。`,
        blocking: Boolean(taxStandardInfo.missingLabels && taxStandardInfo.missingLabels.length)
      });
    }
    validateScenarioFieldValues(this.data.form.businessScenario, this.data.form.scenarioFields || {})
      .forEach((issue) => checks.push(issue));
    const discountPreview = this.data.discountAdjustment.preview;
    if (this.data.discountAdjustment.enabled) {
      checks.push({
        key: 'commercial_discount',
        title: '样票前折扣',
        status: discountPreview && discountPreview.canApply ? 'passed' : 'blocked',
        detail: discountPreview && discountPreview.canApply
          ? `原金额 ${discountPreview.grossAmount}，折扣 ${discountPreview.discountAmount}，折后 ${discountPreview.netAmount}；折扣需体现在同一张发票金额栏。`
          : (this.data.discountAdjustment.error || '请先完成折扣预览。'),
        blocking: !(discountPreview && discountPreview.canApply)
      });
    }
    const summary = summarizeSubmissionChecks(checks);
    return {
      checks,
      summary,
      preview: {
        ...preview,
        adjustment: discountPreview && discountPreview.canApply ? discountPreview : null,
        taxStandardInfo,
        evidenceChecklist: taxStandardInfo.evidenceChecklist || [],
        riskPrompts: taxStandardInfo.riskPrompts || [],
        sourceChannel: menuSelections.length ? 'quick_menu' : this.data.sourceChannel,
        menuSelections,
        buyerMeta: this.buildBuyerMeta(),
        submissionChecks: checks,
        submissionSummary: summary
      }
    };
  },

  // ── 提交生成票样 ──────────────────────────────────────────────────────

  async submitInvoice() {
    const validation = validateInvoiceFields(
      this.data.form,
      this.data.items,
      this.data.sellerProfile
    );
    const scenarioMissing = (this.data.currentScenarioFields || [])
      .filter((field) => field.required && !String(this.data.form.scenarioFields[field.key] || '').trim())
      .map((field) => field.label);
    if (scenarioMissing.length) {
      validation.blocking = validation.blocking.concat(scenarioMissing);
    }

    // A 级字段缺失 — 弹窗并阻止提交
    if (validation.blocking.length > 0) {
      this.setData({
        ocrMissingModalVisible: true,
        missingFields: validation
      });
      wx.showModal({
        title: '信息不完整',
        content: `以下必填项缺失：\n${validation.blocking.join('\n')}\n\n请补充后再生成样票。`,
        showCancel: false
      });
      return;
    }

    if (this.data.discountAdjustment.enabled) {
      const adjustment = await this.requestDiscountPreview();
      if (!adjustment || !adjustment.canApply) {
        wx.showModal({
          title: '折扣信息未通过',
          content: (adjustment && adjustment.errors && adjustment.errors.join('\n'))
            || this.data.discountAdjustment.error
            || '请先按税务口径完成折扣预览。',
          showCancel: false
        });
        return;
      }
    }

    // 构建预览数据
    const { preview, quality } = invoicePreviewService.buildPreviewData(
      this.data.form,
      this.data.items,
      this.data.sellerProfile,
      this.data.transport,
      this.data.form.priceMode || this.data.form.includeTax
    );

    // 质量检查错误
    if (quality.errors && quality.errors.length > 0) {
      wx.showModal({
        title: '数据检查未通过',
        content: quality.errors.join('\n'),
        showCancel: false
      });
      return;
    }

    const preSubmit = this.buildPreSubmitState(preview, quality);

    this.setData({
      preview: preSubmit.preview,
      previewQuality: quality,
      preSubmitChecks: preSubmit.checks,
      preSubmitBlockingCount: preSubmit.summary.blockingCount,
      preSubmitWarningCount: preSubmit.summary.warningCount,
      preSubmitAllPassed: preSubmit.summary.allPassed,
      warningAcknowledged: false,
      previewSurface: 'standard',
      previewScale: 1,
      previewStageHeight: 0,
      previewVisible: true
    }, () => this.fitPreview());
  },

  closePreview() {
    this.setData({
      previewVisible: false,
      previewZoomVisible: false,
      previewZoomScrollLeft: 0,
      previewZoomScrollTop: 0,
      previewZoomScale: 1,
      previewZoomStageHeight: 0
    });
  },

  openPreviewZoom() {
    if (!this.data.preview) return;
    this.setData({
      previewZoomVisible: true,
      previewZoomScrollLeft: 0,
      previewZoomScrollTop: 0,
      previewZoomScale: 1,
      previewZoomStageHeight: 0
    }, () => {
      wx.nextTick(() => {
        const query = this.createSelectorQuery();
        query.select('.preview-zoom-scroll').boundingClientRect();
        query.select('.preview-zoom-inner').boundingClientRect();
        query.exec(([scroll, inner]) => {
          if (!scroll || !inner || !inner.width || !inner.height) return;
          const widthScale = Math.max(scroll.width - 32, 1) / inner.width;
          const heightScale = Math.max(scroll.height - 32, 1) / inner.height;
          const scale = Math.min(widthScale, heightScale, 1);
          this.setData({
            previewZoomScale: Number(scale.toFixed(4)),
            previewZoomStageHeight: Math.ceil(scroll.height)
          });
        });
      });
    });
  },

  closePreviewZoom() {
    this.setData({
      previewZoomVisible: false,
      previewZoomScrollLeft: 0,
      previewZoomScrollTop: 0,
      previewZoomScale: 1,
      previewZoomStageHeight: 0
    });
  },

  changePreviewSurface(event) {
    this.setData({
      previewSurface: event.currentTarget.dataset.surface || 'standard',
      previewZoomVisible: false,
      previewZoomScrollLeft: 0,
      previewZoomScrollTop: 0,
      previewZoomScale: 1,
      previewZoomStageHeight: 0,
      previewScale: 1,
      previewStageHeight: 0
    }, () => this.fitPreview());
  },

  fitPreview() {
    wx.nextTick(() => {
      const query = this.createSelectorQuery();
      query.select('.preview-scroll').boundingClientRect();
      query.select('.invoice-sample').boundingClientRect();
      query.exec((result) => {
        const body = result && result[0];
        const sample = result && result[1];
        if (!body || !sample || !sample.width) return;
        const scale = Math.min(body.width / sample.width, 1);
        this.setData({
          previewScale: Number(scale.toFixed(4)),
          previewStageHeight: Math.ceil(sample.height * scale)
        });
      });
    });
  },

  toggleWarningAcknowledgement(event) {
    this.setData({ warningAcknowledged: event.detail.value.includes('acknowledged') });
  },

  confirmIssue() {
    if (this.data.preSubmitBlockingCount > 0) {
      wx.showToast({ title: '请先处理红色阻断项', icon: 'none' });
      return;
    }
    if (this.data.previewQuality.warnings.length && !this.data.warningAcknowledged) {
      wx.showToast({ title: '请先确认风险提示', icon: 'none' });
      return;
    }
    wx.showModal({
      title: '确认提交开票申请',
      content: '请确认样票中的购买方、销售方、商品服务和金额均无误。样票仅用于核对；提交后由会计处理并回传正式发票。',
      confirmText: '二次确认',
      success: async ({ confirm }) => {
        if (!confirm) return;
        wx.showLoading({ title: '正在提交' });
        try {
          const result = await invoiceRequestService.createInvoiceRequest(
            this.data.preview,
            this.data.previewQuality.warnings,
            this.data.attachments.map((item) => item.id)
          );
          this.setData({
            previewVisible: false,
            lastInvoiceRequest: this.decorateClientRequest(result.request)
          });
          wx.showModal({
            title: '开票申请已送达',
            content: `申请编号：${result.request.requestNo}\n当前状态：${result.request.statusLabel}\n\n开票人员已可在接收工作台查看并处理。`,
            showCancel: false
          });
        } catch (error) {
          wx.showModal({
            title: '提交失败',
            content: error.message || '请检查后端服务后重试',
            showCancel: false
          });
        } finally {
          wx.hideLoading();
        }
      }
    });
  },

  // ── 小程序码 ──────────────────────────────────────────────────────

  async openQrCode() {
    this.setData({ qrVisible: true, qrLoading: true });
    try {
      const qrImageUrl = await miniProgramCodeService.getEntryCode('source=invoice');
      this.setData({ qrImageUrl, qrLoading: false });
    } catch (error) {
      this.setData({ qrLoading: false });
      wx.showModal({
        title: '小程序码待配置',
        content: `${error.message}。正式环境需由后端调用微信接口生成，密钥不能放在小程序前端。`,
        showCancel: false
      });
    }
  },

  closeQrCode() {
    this.setData({ qrVisible: false });
  },

  openBatchInvoice() {
    wx.reLaunch({ url: '/pages/batch/index' });
  },

  openProfile() {
    wx.navigateTo({ url: '/pages/profile/index' });
  }
});
