const lazyInvoiceService = require('../../services/lazy-invoice-service');
const { getTaxRatesForType } = require('../../utils/invoice-validator');
const {
  getTypeConfig,
  getBusinessTags,
  getSpecialFieldDefinitions
} = require('../../utils/invoice-types-config');
const { normalizePriceMode } = require('../../utils/invoice-calculator');
const { normalizeTaxRate } = require('../../utils/tax-rate');
const {
  DEFAULT_TAX_MAPPINGS,
  MAPPING_FIELDS,
  applyTaxMappingToItem
} = require('../../utils/tax-mapping-config');
const {
  getBusinessScenarioConfig,
  getScenarioFieldDefinitions,
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium,
  normalizeScenarioFields,
  resolveInvoiceTypeByMode
} = require('../../utils/business-scenario-config');

const SCENARIO_ATTACHMENT_HINTS = {
  normal: '可上传合同、订单、付款截图，方便会计核对。',
  construction: '建议上传施工合同、项目资料、结算单或工程确认单。',
  cargo_transport: '建议上传运单、车辆信息、起运到达信息和货物明细。',
  real_estate_lease: '建议上传租赁合同、产权证号、租期和面积资料。',
  tax_service: '建议上传服务说明、申报资料、代理事项或对账截图。'
};

function getScenarioFieldsWithValues(businessScenario, values = {}) {
  const scenarioFields = normalizeScenarioFields(values);
  return getScenarioFieldDefinitions(businessScenario).map((field) => ({
    ...field,
    value: scenarioFields[field.key] || ''
  }));
}

function getAttachmentHint(businessScenario) {
  return SCENARIO_ATTACHMENT_HINTS[normalizeBusinessScenario(businessScenario)] || SCENARIO_ATTACHMENT_HINTS.normal;
}

function createLazyItem(item, taxRate, taxRates, index, invoiceType) {
  const baseItem = {
    id: `lazy-item-${Date.now()}-${index}`,
    name: item.name || '',
    specification: item.specification || '',
    unit: item.unit || '项',
    quantity: String(item.quantity || '1'),
    unitPrice: item.unitPrice || '',
    taxRate,
    taxRateIndex: Math.max(taxRates.indexOf(taxRate), 0),
    amount: '0.00',
    amountWithTax: '0.00',
    amountWithoutTax: '0.00',
    taxAmount: '0.00'
  };
  MAPPING_FIELDS.forEach((field) => {
    if (item[field]) baseItem[field] = item[field];
  });
  if (item.mappingSource) baseItem.mappingSource = item.mappingSource;
  if (item.mappingConfidence) baseItem.mappingConfidence = item.mappingConfidence;
  if (item.memoryTemplateId) baseItem.memoryTemplateId = item.memoryTemplateId;
  if (item.memoryTemplateKey) baseItem.memoryTemplateKey = item.memoryTemplateKey;
  return applyTaxMappingToItem(baseItem, invoiceType || '', DEFAULT_TAX_MAPPINGS);
}

function createEmptyItem(taxRate, taxRates) {
  return createLazyItem({}, taxRate || '', taxRates || (taxRate ? [taxRate] : []), 0);
}

const lazyDraftData = {
  lazyDraftVisible: false,
  lazyDraftText: '',
  lazyDraftLoading: false,
  lazyDraftResult: null
};

const lazyDraftMethods = {
  openLazyDraft() {
    this.setData({ lazyDraftVisible: true });
  },

  closeLazyDraft() {
    this.setData({ lazyDraftVisible: false });
  },

  updateLazyDraftText(event) {
    this.setData({
      lazyDraftText: event.detail.value,
      lazyDraftResult: null
    });
  },

  useLazyExample() {
    this.setData({
      lazyDraftText: '给蓝鲸财税开 1060 元咨询服务费发票，普通票，税率 6%',
      lazyDraftResult: null
    });
  },

  async parseLazyDraft() {
    const text = this.data.lazyDraftText.trim();
    if (text.length < 5) {
      wx.showToast({ title: '请先输入交易说明', icon: 'none' });
      return;
    }
    this.setData({ lazyDraftLoading: true });
    try {
      const result = await lazyInvoiceService.parseDraft(text, {
        entryCode: this.data.form.entryCode,
        customerId: this.data.form.customerId,
        invoiceMedium: this.data.form.invoiceMedium,
        invoiceKind: this.data.form.invoiceKind,
        businessScenario: this.data.form.businessScenario,
        scenarioFields: this.data.form.scenarioFields,
        priceMode: this.data.form.priceMode
      });
      this.setData({ lazyDraftResult: result });
    } catch (error) {
      wx.showModal({
        title: '识别失败',
        content: error.message || '请稍后重试',
        showCancel: false
      });
    } finally {
      this.setData({ lazyDraftLoading: false });
    }
  },

  applyLazyDraft() {
    const result = this.data.lazyDraftResult;
    if (!result || !result.draft) return;
    const draft = result.draft;
    const invoiceMedium = normalizeInvoiceMedium(draft.form.invoiceMedium || this.data.form.invoiceMedium);
    const invoiceKind = normalizeInvoiceKind(draft.form.invoiceKind || this.data.form.invoiceKind);
    const invoiceType = draft.form.invoiceType || resolveInvoiceTypeByMode(invoiceMedium, invoiceKind) || this.data.form.invoiceType;
    const businessScenario = normalizeBusinessScenario(draft.form.businessScenario || this.data.form.businessScenario);
    const scenarioFields = draft.form.scenarioFields || this.data.form.scenarioFields || {};
    const typeConfig = getTypeConfig(invoiceType);
    const draftTaxRate = normalizeTaxRate(draft.form.taxRate);
    const taxRate = draftTaxRate || normalizeTaxRate(this.data.form.taxRate) || '';
    const taxRates = taxRate ? [taxRate] : getTaxRatesForType(invoiceType);
    const items = (draft.items || []).map((item, index) => (
      createLazyItem(item, taxRate, taxRates, index, invoiceType)
    ));
    this.setData({
      'form.invoiceType': invoiceType,
      'form.invoiceMedium': invoiceMedium,
      'form.invoiceKind': invoiceKind,
      currentInvoiceModeKey: `${invoiceMedium}_${invoiceKind}`,
      'form.taxRate': taxRate,
      'form.headerType': 'company',
      'form.companyName': draft.form.companyName || '',
      'form.taxNumber': draft.form.taxNumber || '',
      'form.address': draft.form.address || '',
      'form.phone': draft.form.phone || '',
      'form.bankName': draft.form.bankName || '',
      'form.bankAccount': draft.form.bankAccount || '',
      'form.entryCode': draft.form.entryCode || this.data.form.entryCode,
      'form.customerId': draft.form.customerId || this.data.form.customerId,
      'form.businessScenario': businessScenario,
      'form.scenarioFields': scenarioFields,
      'form.taxMethod': draft.form.taxMethod || this.data.form.taxMethod,
      'form.taxPolicyVersion': draft.form.taxPolicyVersion || this.data.form.taxPolicyVersion,
      'form.taxPolicySource': draft.form.taxPolicySource || this.data.form.taxPolicySource,
      'form.taxRateLocked': draft.form.taxRateLocked !== false,
      'form.includeTax': draft.form.includeTax !== false,
      'form.priceMode': normalizePriceMode(draft.form.priceMode, draft.form.includeTax !== false),
      'form.businessTag': draft.form.businessTag || getBusinessScenarioConfig(businessScenario).businessTag || '',
      'form.remark': draft.form.remark || this.data.form.remark,
      taxRates,
      currentSpecialFields: getSpecialFieldDefinitions(invoiceType),
      businessTagOptions: getBusinessTags(invoiceType),
      businessTagLabel: '',
      currentScenarioFields: getScenarioFieldsWithValues(businessScenario, scenarioFields),
      attachmentHint: getAttachmentHint(businessScenario),
      showTransport: Boolean(typeConfig && typeConfig.showTransport),
      items: items.length ? items : [createEmptyItem(taxRate, taxRates)],
      sourceChannel: 'lazy_draft',
      searchVisible: false,
      searchResults: [],
      selectedCompanyId: draft.form.customerId || '',
      companyMatchStatus: draft.form.companyName && draft.form.taxNumber
        ? '已带出购买方档案，请核对后提交'
        : draft.form.companyName
          ? '已从交易资料提取购买方，请点击“查询企业”选择正式全称和税号'
        : '',
      searchSourceLabel: result.searchMatch ? '智能填票草稿 · 已匹配项目库' : (draft.form.companyName ? '智能填票草稿' : ''),
      lazyDraftVisible: false
    }, () => {
      this.applyTaxPolicyToForm();
      wx.showToast({ title: '已生成开票草稿', icon: 'success' });
    });
  }
};

module.exports = {
  lazyDraftData,
  lazyDraftMethods
};
