const miniProgramCodeService = require('../../services/miniprogram-code-service');
const apiConfig = require('../../config/api');
const invoiceRequestService = require('../../services/invoice-request-service');
const { createIdempotencyKey } = require('../../utils/idempotency-key');
const {
  buildInvoiceEntryScene,
  getCustomerEntry,
  issueInvoiceEntryToken,
  resolveInvoiceEntry
} = require('./invoice-entry-api');
const {
  getTypeConfig,
  getBusinessTags,
  getSpecialFieldDefinitions
} = require('../../utils/invoice-types-config');
const {
  getBusinessScenarioConfig,
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium,
  normalizeScenarioFields,
  resolveInvoiceTypeByMode
} = require('../../utils/business-scenario-config');
const {
  buildTaxStandardInfo,
  getAttachmentHint,
  getAvailableTaxRates,
  getInvoiceModeKey,
  getScenarioFieldsWithValues
} = require('./invoice-page-model');

const customerEntryMethods = {
  updateOrderId(event) {
    this.setData({ orderId: event.detail.value });
  },

  async loadInvoiceEntry(type, code) {
    this.setData({ entryLoading: true });
    try {
      const result = await resolveInvoiceEntry({ type, code });
      const seller = result.seller || {};
      const common = {
        entryMode: result.entryMode,
        entryToken: result.entryToken,
        entrySellerLocked: true,
        sellerOrderMode: false,
        sellerProfile: seller,
        hasSellerProfile: Boolean(seller.companyName && seller.taxNumber),
        sourceChannel: 'mini_program_code',
        scanNoticeTitle: type === 'order' ? '订单扫码开票' : '通用扫码登记',
        scanNoticeDesc: type === 'order'
          ? '订单、项目、税率和金额已由销售方锁定，请只填写购买方和收票信息。'
          : '只登记购买方和收票信息，项目、税率和金额由销售方后续补充。'
      };
      if (type === 'general') {
        this.setData({
          ...common,
          items: [],
          totalAmount: '0.00',
          totalWithoutTax: '0.00',
          totalTax: '0.00'
        });
        return;
      }
      const draft = result.lockedDraft || {};
      const invoice = draft.invoice || {};
      const items = Array.isArray(draft.items) ? draft.items : [];
      const firstItem = items[0] || {};
      this.setData({
        ...common,
        items,
        orderId: (draft.order && draft.order.id) || '',
        'form.invoiceType': invoice.invoiceType || this.data.form.invoiceType,
        'form.businessScenario': invoice.businessScenario || 'normal',
        'form.scenarioFields': invoice.scenarioFields || {},
        'form.priceMode': invoice.priceMode || 'tax_included',
        'form.includeTax': invoice.includeTax !== false,
        'form.taxRate': firstItem.taxRate || this.data.form.taxRate,
        'form.taxRateLocked': true,
        'form.remark': invoice.remark || '',
        'form.special': invoice.special || {},
        transport: invoice.transport || {},
        currentScenarioFields: getScenarioFieldsWithValues(
          invoice.businessScenario || 'normal',
          invoice.scenarioFields || {}
        ),
        totalAmount: (draft.totals && draft.totals.amountWithTax) || '0.00',
        totalWithoutTax: (draft.totals && draft.totals.amountWithoutTax) || '0.00',
        totalTax: (draft.totals && draft.totals.taxAmount) || '0.00'
      });
    } catch (error) {
      wx.showModal({
        title: '扫码入口不可用',
        content: error.message || '请联系销售方重新生成',
        showCancel: false
      });
    } finally {
      this.setData({ entryLoading: false });
    }
  },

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

  async loadCustomerEntry(code, tenantId = '') {
    if (this.data.entryLoading) return;
    this.setData({ entryLoading: true });
    wx.showLoading({ title: '识别客户' });
    try {
      const result = await getCustomerEntry(code, tenantId);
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
        'form.recipientEmail': defaults.recipientEmail || '',
        'form.recipientPhone': defaults.recipientPhone || '',
        selectedCompanyId: customer.id || buyer.taxNumber || '',
        companyMatchStatus: customer.companyName
          ? `入口码已锁定客户档案：${customer.companyName}${result.scannedTenantDiffers ? '（扫码租户）' : ''}`
          : '入口码已识别',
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
      wx.showToast({ title: result.scannedTenantDiffers ? '已按扫码租户带入' : '客户资料已带入', icon: 'success' });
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

  async openQrCode() {
    const entryCode = String(this.data.form.entryCode || this.data.entryCodeInput || '').trim();
    const entryTenantId = this.data.entryProfile && this.data.entryProfile.customer && this.data.entryProfile.customer.tenantId;
    try {
      const issued = entryCode ? null : await issueInvoiceEntryToken({ type: 'general', ttlSeconds: 7 * 24 * 60 * 60 });
      const qrScene = entryCode && entryTenantId
        ? `t=${entryTenantId}&e=${entryCode}`
        : (entryCode ? `entry=${entryCode}` : buildInvoiceEntryScene('general', issued.entryCode));
      const qrTitle = entryCode ? '客户专属小程序码' : '通用购方登记码';
      const qrTip = entryCode
        ? '扫码后自动带入购买方档案，客户只需补充本次开票内容。'
        : '扫码后只登记购买方和收票信息，项目、税率和金额由销售方补充。';
      const cached = this.data.qrImageUrl && this.data.qrScene === qrScene;
      this.setData({ qrVisible: true, qrScene, qrTitle, qrTip });
      if (cached) return;
      this.setData({ qrLoading: true, qrImageUrl: '' });
      const qrImageUrl = await miniProgramCodeService.getEntryCode(qrScene);
      this.setData({ qrImageUrl, qrLoading: false });
    } catch (error) {
      this.setData({ qrLoading: false });
      wx.showModal({
        title: '小程序码待配置',
        content: `${error.message}。${apiConfig.getConnectionHint()} 请确认后端已启动、手机与电脑在同一网络，开发者工具已关闭合法域名校验。`,
        showCancel: false
      });
    }
  },

  async generateOrderQr() {
    const orderId = String(this.data.orderId || '').trim();
    if (!orderId) {
      wx.showToast({ title: '请填写订单号', icon: 'none' });
      return;
    }
    if (this.data.qrLoading) return;
    this.setData({ qrLoading: true, qrImageUrl: '', qrVisible: true, qrTitle: '订单锁定小程序码' });
    try {
      const issued = await issueInvoiceEntryToken({
        type: 'order',
        orderId,
        invoiceType: this.data.form.invoiceType,
        businessScenario: this.data.form.businessScenario,
        scenarioFields: this.data.form.scenarioFields,
        priceMode: this.data.form.priceMode,
        includeTax: this.data.form.includeTax,
        special: this.data.form.special,
        transport: this.data.transport,
        remark: this.data.form.remark,
        totalAmount: this.data.totalAmount,
        items: this.data.items
      });
      const qrScene = buildInvoiceEntryScene('order', issued.entryCode);
      const qrImageUrl = await miniProgramCodeService.getEntryCode(qrScene);
      this.setData({
        qrLoading: false,
        qrScene,
        qrImageUrl,
        qrTip: '购方扫码后只能填写抬头、税号和收票方式；订单项目、税率和金额不可修改。'
      });
    } catch (error) {
      this.setData({ qrLoading: false, qrVisible: false });
      wx.showModal({ title: '订单码生成失败', content: error.message || '请核对订单明细', showCancel: false });
    }
  },

  async submitGeneralEntryDraft() {
    if (this.data.generalSubmitting) return;
    const companyName = String(this.data.form.companyName || '').trim();
    const taxNumber = String(this.data.form.taxNumber || '').trim();
    if (!companyName || (this.data.form.headerType === 'company' && !taxNumber)) {
      wx.showToast({ title: '请填写购买方名称和税号', icon: 'none' });
      return;
    }
    this.setData({ generalSubmitting: true });
    const submissionId = this.data.generalSubmissionId || createIdempotencyKey('invoice-general');
    this.setData({ generalSubmissionId: submissionId });
    wx.showLoading({ title: '正在提交' });
    try {
      const result = await invoiceRequestService.createInvoiceRequest({
        entryToken: this.data.entryToken,
        entryMode: 'scan_general',
        buyer: {
          companyName,
          taxNumber,
          address: this.data.form.address,
          phone: this.data.form.phone,
          bankName: this.data.form.bankName,
          bankAccount: this.data.form.bankAccount
        },
        buyerMeta: this.buildBuyerMeta(),
        recipientEmail: this.data.form.recipientEmail,
        recipientPhone: this.data.form.recipientPhone
      }, [], [], submissionId);
      const request = this.decorateClientRequest(result.request);
      this.setData({
        generalSubmissionId: '',
        lastInvoiceRequest: request,
        recentInvoiceRequests: [request].concat(
          (this.data.recentInvoiceRequests || []).filter((item) => item.id !== request.id)
        )
      });
      wx.showModal({
        title: '购买方资料已提交',
        content: `草稿编号：${request.requestNo}\n商品、税率和金额将由销售方补充。`,
        showCancel: false
      });
    } catch (error) {
      wx.showModal({ title: '提交失败', content: error.message || '请稍后重试', showCancel: false });
    } finally {
      this.setData({ generalSubmitting: false });
      wx.hideLoading();
    }
  },

  closeQrCode() {
    this.setData({ qrVisible: false });
  }
};

module.exports = {
  customerEntryMethods
};
