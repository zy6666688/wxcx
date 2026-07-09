const licenseOcrService = require('../../services/license-ocr-service');
const invoiceOcrService = require('../../services/invoice-ocr-service');
const { validateInvoiceFields } = require('../../utils/invoice-validator');
const {
  getTypeConfig,
  getBusinessTags,
  getSpecialFieldDefinitions
} = require('../../utils/invoice-types-config');
const { normalizeTaxRate } = require('../../utils/tax-rate');
const { getMissingSection } = require('./invoice-submit-helper');
const { getAvailableTaxRates } = require('./invoice-page-model');

const ocrMethods = {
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

  async recognizeInvoiceOcr() {
    if (this.data.entrySellerLocked) return;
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
    const section = getMissingSection(this.data.missingFields);
    const patch = { ocrMissingModalVisible: false };
    if (!this.data.showMore && section === 'more-section') {
      patch.showMore = true;
    }
    if (this.data.cartCollapsed && (section === 'items-section' || section === 'scenario-section')) {
      patch.cartCollapsed = false;
    }
    this.setData(patch, () => {
      wx.nextTick(() => {
        wx.pageScrollTo && wx.pageScrollTo({
          selector: `#${section}`,
          duration: 300,
          fail: () => wx.pageScrollTo({ scrollTop: 0, duration: 300 })
        });
      });
    });
  }
};

module.exports = {
  ocrMethods
};
