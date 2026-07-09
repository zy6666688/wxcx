const sellerProfileService = require('../../services/seller-profile-service');
const miniProgramCodeService = require('../../services/miniprogram-code-service');
const onboardingService = require('../../services/onboarding-service');
const attachmentService = require('../../services/attachment-service');
const licenseOcrService = require('../../services/license-ocr-service');

const DRAFT_STORAGE_KEY = 'seller-profile-draft-v1';

const STATUS_TEXT = {
  agreements_required: '待确认协议',
  profile_required: '待提交资料',
  subject_pending: '资料审核中',
  subject_rejected: '资料需修改',
  sample_enabled: '样票已开通',
  suspended: '服务已暂停'
};

const PICKERS = {
  taxpayerType: [
    { value: 'general', label: '一般纳税人' },
    { value: 'small', label: '小规模纳税人' }
  ],
  taxMethod: [
    { value: 'general', label: '一般计税' },
    { value: 'simplified', label: '简易计税' },
    { value: 'difference', label: '差额计税' }
  ],
  defaultInvoiceMedium: [
    { value: 'digital', label: '数电票' },
    { value: 'electronic', label: '电子发票' },
    { value: 'paper', label: '纸质发票' }
  ],
  defaultInvoiceKind: [
    { value: 'normal', label: '普通发票' },
    { value: 'special', label: '增值税专用发票' }
  ],
  defaultBusinessScenario: [
    { value: 'normal', label: '普通业务' },
    { value: 'goods', label: '货物销售' },
    { value: 'service', label: '服务业务' },
    { value: 'cargo_transport', label: '货物运输' },
    { value: 'construction', label: '建筑服务' }
  ]
};

const FORM_REQUIREMENTS = [
  ['companyName', '企业全称', 'company-form-business'],
  ['taxNumber', '统一社会信用代码', 'company-form-business'],
  ['taxpayerType', '纳税人类型', 'company-form-business'],
  ['taxMethod', '计税方式', 'company-form-business'],
  ['industry', '所属行业', 'company-form-business'],
  ['taxRegion', '税务地区', 'company-form-business'],
  ['defaultInvoiceMedium', '票据介质', 'company-form-preference'],
  ['defaultInvoiceKind', '票据种类', 'company-form-preference'],
  ['defaultBusinessScenario', '默认场景', 'company-form-preference'],
  ['address', '地址', 'company-form-contact'],
  ['phone', '电话', 'company-form-contact'],
  ['bankName', '开户银行', 'company-form-contact'],
  ['bankAccount', '银行账号', 'company-form-contact'],
  ['drawer', '开票人', 'company-form-contact'],
  ['reviewer', '复核人', 'company-form-contact'],
  ['payee', '收款人', 'company-form-contact'],
  ['contactName', '联系人', 'company-form-contact'],
  ['contactPhone', '联系电话', 'company-form-contact'],
  ['reason', '申请说明', 'company-form-contact']
];

const PROFILE_CHANGE_FIELDS = [
  'companyName', 'taxNumber', 'taxpayerType', 'taxMethod', 'industry', 'taxRegion',
  'defaultInvoiceMedium', 'defaultInvoiceKind', 'defaultBusinessScenario',
  'address', 'phone', 'bankName', 'bankAccount', 'drawer', 'reviewer', 'payee',
  'taxResponsibleName', 'taxResponsiblePhone'
];

function comparableProfileValue(field, value) {
  const normalized = String(value || '').trim();
  return field === 'taxNumber' ? normalized.toUpperCase() : normalized;
}

function hasProfileChanges(form = {}, profile = {}) {
  return PROFILE_CHANGE_FIELDS.some((field) => (
    comparableProfileValue(field, form[field]) !== comparableProfileValue(field, profile[field])
  ));
}

function firstMissingRequirement(form = {}, evidence = {}) {
  const missingField = FORM_REQUIREMENTS.find(([field]) => !String(form[field] || '').trim());
  if (missingField) return { label: missingField[1], section: missingField[2] };
  if (form.taxResponsibleName && !String(form.taxResponsiblePhone || '').trim()) {
    return { label: '税务负责人电话', section: 'company-form-contact' };
  }
  if (form.taxResponsiblePhone && !String(form.taxResponsibleName || '').trim()) {
    return { label: '税务负责人', section: 'company-form-contact' };
  }
  const evidenceRequirements = [
    ['business_license', '营业执照'],
    ['taxpayer_status', '纳税人资格证明'],
    ...(!form.applicantIsLegalRepresentative ? [['applicant_authorization', '授权材料']] : [])
  ];
  const missingEvidence = evidenceRequirements.find(([type]) => {
    const item = evidence[type];
    return !item || !(item.attachmentId || item.id);
  });
  return missingEvidence ? { label: missingEvidence[1], section: 'company-form-evidence' } : null;
}

function emptyForm() {
  return {
    companyName: '', taxNumber: '', taxpayerType: 'general', taxMethod: 'general',
    industry: '', taxRegion: '', defaultInvoiceMedium: 'digital', defaultInvoiceKind: 'normal',
    defaultBusinessScenario: 'normal', address: '', phone: '', bankName: '', bankAccount: '',
    drawer: '', reviewer: '', payee: '', taxResponsibleName: '', taxResponsiblePhone: '', contactName: '', contactPhone: '',
    applicantIsLegalRepresentative: true, reason: '首次主体审核'
  };
}

function mergedForm(profile = {}, request = {}) {
  return {
    ...emptyForm(),
    ...profile,
    contactName: request.contact?.name || '',
    contactPhone: request.contact?.phone || '',
    applicantIsLegalRepresentative: request.applicantIsLegalRepresentative !== false,
    reason: request.kind === 'change' ? (request.reason || '更新主体资料') : '首次主体审核'
  };
}

function valueText(value) {
  return String(value || '').trim() || '-';
}

function dateTimeText(value) {
  const timestamp = Date.parse(value || '');
  if (!Number.isFinite(timestamp)) return '尚未设置';
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false });
}

function mediumKind(profile = {}) {
  const medium = { digital: '数电', electronic: '电子', paper: '纸质' }[profile.defaultInvoiceMedium] || '数电';
  const kind = profile.defaultInvoiceKind === 'special' ? '专票' : '普票';
  return `${medium}${kind}`;
}

function pickerText(form = {}) {
  return Object.fromEntries(Object.entries(PICKERS).map(([field, options]) => [
    field,
    options.find((item) => item.value === form[field])?.label || '请选择'
  ]));
}

function draftStorageKey(accountId = '') {
  return `${DRAFT_STORAGE_KEY}:${accountId || 'local'}`;
}

function readDraft(accountId) {
  try {
    const draft = wx.getStorageSync(draftStorageKey(accountId));
    return draft && typeof draft === 'object' ? draft : null;
  } catch (_) {
    return null;
  }
}

function chooseEvidenceFile() {
  return new Promise((resolve, reject) => {
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['pdf', 'jpg', 'jpeg', 'png'],
      success(result) {
        const file = result.tempFiles?.[0];
        if (!file) return reject(new Error('未选择文件'));
        if (Number(file.size) > 10 * 1024 * 1024) return reject(new Error('证明材料不能超过 10MB'));
        resolve(file);
      },
      fail(error) {
        if (String(error.errMsg || '').includes('cancel')) return reject(Object.assign(new Error('已取消选择'), { cancelled: true }));
        reject(new Error(error.errMsg || '选择文件失败'));
      }
    });
  });
}

function mimeTypeFor(fileName) {
  const suffix = String(fileName || '').toLowerCase().split('.').pop();
  return { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' }[suffix] || '';
}

function readBase64(filePath) {
  return new Promise((resolve, reject) => wx.getFileSystemManager().readFile({
    filePath,
    encoding: 'base64',
    success: ({ data }) => resolve(data),
    fail: () => reject(new Error('读取证明材料失败'))
  }));
}

Page({
  data: {
    loading: false,
    submitting: false,
    uploadingEvidence: '',
    ocrLoading: false,
    qrLoading: false,
    savingControlCenterPassword: false,
    title: '企业资料',
    scene: 'source=invoice',
    qrImageUrl: '',
    qrError: '',
    sampleOnly: true,
    onboarding: { status: 'agreements_required', documents: [], allowedActions: {} },
    statusText: '待检查',
    agreementChecked: false,
    profile: {},
    sellerProfileReady: false,
    sellerRows: [],
    issuerRows: [],
    workActions: [],
    editingChange: false,
    form: emptyForm(),
    pickerText: pickerText(emptyForm()),
    evidence: {},
    pickers: PICKERS,
    rejectReason: '',
    controlCenterAccess: {},
    controlCenterExpanded: false,
    controlCenterPassword: '',
    controlCenterPasswordConfirm: '',
    controlCenterPasswordUpdatedText: '尚未设置'
  },

  onShow() {
    if (this.preserveDraft) return;
    this.loadPage();
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.switchTab({ url: '/pages/daily/index' }) });
  },

  async loadPage() {
    if (this.data.loading) return;
    this.setData({ loading: true });
    try {
      const [onboardingResult, profileContext, requestResult, controlCenterResult] = await Promise.all([
        onboardingService.getOnboarding(),
        sellerProfileService.getProfileContext(),
        sellerProfileService.listChangeRequests(),
        onboardingService.getControlCenterAccess()
      ]);
      const onboarding = onboardingResult.onboarding || {};
      const requests = requestResult.requests || [];
      const latestInitial = requests.find((item) => item.kind === 'initial') || {};
      const profile = profileContext.profile
        || profileContext.draftProfile
        || profileContext.prefillProfile
        || latestInitial.requestedProfile
        || {};
      const remoteEvidence = Object.fromEntries((latestInitial.evidence || []).map((item) => [item.type, {
        attachmentId: item.attachmentId,
        fileName: '已上传证明材料',
        scanStatus: '已提交'
      }]));
      const actions = onboarding.allowedActions || {};
      const workActions = [
        actions.createManualSample && { key: 'manual', title: '手工单张样票', desc: '保存后可继续编辑', url: '/pages/invoice/index?mode=manual' },
        actions.createScanSample && { key: 'scan', title: '扫码收集资料', desc: '主体审核通过后开放', url: '/pages/scan/index' },
        actions.createBatchSample && { key: 'batch', title: '批量生成样票', desc: '按导入行占用每日额度', url: '/pages/batch/index?mode=import' }
      ].filter(Boolean);
      const controlCenterAccess = controlCenterResult.access || {};
      const draft = readDraft(controlCenterAccess.accountId);
      const form = { ...mergedForm(profile, latestInitial), ...(draft?.form || {}) };
      const evidence = { ...remoteEvidence, ...(draft?.evidence || {}) };
      this.preserveDraft = Boolean(draft);
      this.setData({
        sampleOnly: getApp().globalData.productMode !== 'full',
        onboarding,
        statusText: STATUS_TEXT[onboarding.status] || onboarding.status || '状态未知',
        profile,
        sellerProfileReady: profileContext.sellerVerification?.status === 'approved',
        rejectReason: latestInitial.rejectReason || onboarding.application?.rejectReason || '',
        form,
        pickerText: pickerText(form),
        evidence,
        controlCenterAccess,
        controlCenterPasswordUpdatedText: dateTimeText(controlCenterAccess.passwordUpdatedAt),
        workActions,
        sellerRows: [
          { label: '销售方名称', value: valueText(profile.companyName) },
          { label: '统一社会信用代码', value: valueText(profile.taxNumber) },
          { label: '纳税人类型', value: PICKERS.taxpayerType.find((item) => item.value === profile.taxpayerType)?.label || valueText(profile.taxpayerType) },
          { label: '行业 / 地区', value: [profile.industry, profile.taxRegion].filter(Boolean).join(' / ') || '-' },
          { label: '默认票据', value: mediumKind(profile) },
          { label: '地址电话', value: [profile.address, profile.phone].filter(Boolean).join(' / ') || '-' },
          { label: '开户行账号', value: [profile.bankName, profile.bankAccount].filter(Boolean).join(' / ') || '-' }
        ],
        issuerRows: [
          { label: '开票人', value: valueText(profile.drawer) },
          { label: '复核人', value: valueText(profile.reviewer) },
          { label: '收款人', value: valueText(profile.payee) },
          { label: '税务负责人', value: valueText(profile.taxResponsibleName) },
          { label: '税务负责人电话', value: valueText(profile.taxResponsiblePhone) }
        ]
      });
    } catch (error) {
      wx.showModal({ title: '企业资料加载失败', content: error.message || '请稍后重试', showCancel: false });
    } finally {
      this.setData({ loading: false });
    }
  },

  updateControlCenterPassword(event) {
    this.setData({ controlCenterPassword: event.detail.value || '' });
  },

  updateControlCenterPasswordConfirm(event) {
    this.setData({ controlCenterPasswordConfirm: event.detail.value || '' });
  },

  copyControlCenterValue(event) {
    const value = String(event.currentTarget.dataset.value || '').trim();
    if (!value) return;
    wx.setClipboardData({ data: value });
  },

  toggleControlCenter() {
    this.setData({ controlCenterExpanded: !this.data.controlCenterExpanded });
  },

  async saveControlCenterPassword() {
    if (this.data.savingControlCenterPassword) return;
    const password = this.data.controlCenterPassword;
    if (password.length < 12) {
      wx.showToast({ title: '密码至少 12 位', icon: 'none' });
      return;
    }
    if (password !== this.data.controlCenterPasswordConfirm) {
      wx.showToast({ title: '两次密码不一致', icon: 'none' });
      return;
    }
    this.setData({ savingControlCenterPassword: true });
    try {
      const result = await onboardingService.setControlCenterPassword(password);
      const access = result.access || {};
      this.setData({
        controlCenterAccess: access,
        controlCenterPassword: '',
        controlCenterPasswordConfirm: '',
        controlCenterPasswordUpdatedText: dateTimeText(access.passwordUpdatedAt)
      });
      wx.showToast({ title: access.hasPassword ? '电脑端密码已保存' : '保存成功', icon: 'success' });
    } catch (error) {
      wx.showModal({
        title: '密码设置失败',
        content: error.message || '请检查密码强度后重试',
        showCancel: false
      });
    } finally {
      this.setData({ savingControlCenterPassword: false });
    }
  },

  openAgreement(event) {
    const type = event.currentTarget.dataset.type;
    if (type) wx.navigateTo({ url: `/pages/legal/index?type=${encodeURIComponent(type)}` });
  },

  changeAgreementChecked(event) {
    this.setData({ agreementChecked: (event.detail.value || []).includes('accepted') });
  },

  async acceptAgreements() {
    if (!this.data.agreementChecked) {
      wx.showToast({ title: '请先阅读并勾选同意', icon: 'none' });
      return;
    }
    this.setData({ submitting: true });
    try {
      await onboardingService.acceptAgreements(this.data.onboarding.documents || []);
      wx.showToast({ title: '协议已记录', icon: 'success' });
      await this.loadPage();
    } catch (error) {
      wx.showModal({ title: '协议提交失败', content: error.message, showCancel: false });
    } finally {
      this.setData({ submitting: false });
    }
  },

  updateFormField(event) {
    this.preserveDraft = true;
    this.setData({ [`form.${event.currentTarget.dataset.field}`]: event.detail.value }, () => this.saveDraft());
  },

  updatePicker(event) {
    const field = event.currentTarget.dataset.field;
    const selected = (this.data.pickers[field] || [])[Number(event.detail.value)];
    if (selected) {
      this.preserveDraft = true;
      this.setData({
        [`form.${field}`]: selected.value,
        [`pickerText.${field}`]: selected.label
      }, () => this.saveDraft());
    }
  },

  changeLegalRepresentative(event) {
    this.preserveDraft = true;
    this.setData({ 'form.applicantIsLegalRepresentative': event.detail.value }, () => this.saveDraft());
  },

  saveDraft() {
    try {
      wx.setStorageSync(draftStorageKey(this.data.controlCenterAccess.accountId), {
        form: this.data.form,
        evidence: this.data.evidence,
        updatedAt: new Date().toISOString()
      });
    } catch (_) {}
  },

  clearDraft() {
    try {
      wx.removeStorageSync(draftStorageKey(this.data.controlCenterAccess.accountId));
    } catch (_) {}
  },

  async recognizeLicense() {
    if (this.data.ocrLoading) return;
    this.setData({ ocrLoading: true });
    try {
      const result = await licenseOcrService.recognizeLicense();
      const company = result.company || {};
      this.preserveDraft = true;
      this.setData({
        'form.companyName': company.name || this.data.form.companyName,
        'form.taxNumber': company.taxNumber || this.data.form.taxNumber,
        'form.address': company.address || this.data.form.address
      }, () => this.saveDraft());
      wx.showToast({ title: '已识别，请核对', icon: 'success' });
    } catch (error) {
      if (!error.cancelled) wx.showModal({ title: '识别失败', content: error.message, showCancel: false });
    } finally {
      this.setData({ ocrLoading: false });
    }
  },

  async uploadEvidence(event) {
    const type = event.currentTarget.dataset.type;
    if (!type || this.data.uploadingEvidence) return;
    this.preserveDraft = true;
    this.setData({ uploadingEvidence: type });
    try {
      const file = await chooseEvidenceFile();
      const mimeType = mimeTypeFor(file.name);
      if (!mimeType) throw new Error('仅支持 PDF、JPG 或 PNG');
      const result = await attachmentService.uploadAttachment({
        fileName: file.name,
        mimeType,
        role: 'customer_attachment',
        source: 'seller_onboarding',
        contentBase64: await readBase64(file.path)
      });
      this.setData({ [`evidence.${type}`]: result.attachment }, () => this.saveDraft());
      wx.showToast({ title: '材料已上传', icon: 'success' });
    } catch (error) {
      if (!error.cancelled) wx.showModal({ title: '上传失败', content: error.message, showCancel: false });
    } finally {
      this.setData({ uploadingEvidence: '' });
    }
  },

  startChange() {
    this.preserveDraft = true;
    this.setData({ editingChange: true, 'form.reason': '更新主体资料' }, () => this.saveDraft());
  },

  cancelChange() {
    this.preserveDraft = false;
    this.clearDraft();
    this.setData({ editingChange: false });
    this.loadPage();
  },

  async submitProfile() {
    if (this.data.submitting) return;
    const form = this.data.form;
    const missing = firstMissingRequirement(form, this.data.evidence);
    if (missing) {
      wx.showToast({ title: `请先补充${missing.label}`, icon: 'none', duration: 2500 });
      wx.nextTick(() => {
        wx.pageScrollTo && wx.pageScrollTo({
          selector: `#${missing.section}`,
          duration: 300,
          fail: () => wx.pageScrollTo({ scrollTop: 0, duration: 300 })
        });
      });
      return;
    }
    if (this.data.editingChange && !hasProfileChanges(form, this.data.profile)) {
      wx.showModal({
        title: '请先修改企业资料',
        content: '至少修改一项企业资料后才能提交。附件和申请说明会随资料变更一并送审。',
        showCancel: false
      });
      wx.nextTick(() => {
        wx.pageScrollTo && wx.pageScrollTo({
          selector: '#company-form-business',
          duration: 300,
          fail: () => wx.pageScrollTo({ scrollTop: 0, duration: 300 })
        });
      });
      return;
    }
    const evidence = Object.entries(this.data.evidence)
      .filter(([, item]) => item?.attachmentId || item?.id)
      .map(([type, item]) => ({ type, attachmentId: item.attachmentId || item.id }));
    this.setData({ submitting: true });
    try {
      await sellerProfileService.submitChangeRequest({
        kind: this.data.onboarding.status === 'sample_enabled' ? 'change' : 'initial',
        reason: form.reason,
        contact: { name: form.contactName, phone: form.contactPhone },
        applicantIsLegalRepresentative: form.applicantIsLegalRepresentative,
        requestedInvoiceTypes: ['数电票（普通）'],
        evidence,
        profile: {
          companyName: form.companyName,
          taxNumber: String(form.taxNumber || '').toUpperCase(),
          taxpayerType: form.taxpayerType,
          taxMethod: form.taxMethod,
          industry: form.industry,
          taxRegion: form.taxRegion,
          defaultInvoiceMedium: form.defaultInvoiceMedium,
          defaultInvoiceKind: form.defaultInvoiceKind,
          defaultBusinessScenario: form.defaultBusinessScenario,
          address: form.address,
          phone: form.phone,
          bankName: form.bankName,
          bankAccount: form.bankAccount,
          drawer: form.drawer,
          reviewer: form.reviewer,
          payee: form.payee,
          taxResponsibleName: form.taxResponsibleName,
          taxResponsiblePhone: form.taxResponsiblePhone
        }
      });
      this.preserveDraft = false;
      this.clearDraft();
      this.setData({ editingChange: false });
      wx.showToast({ title: '主体申请已提交', icon: 'success' });
      await this.loadPage();
    } catch (error) {
      wx.showModal({ title: '提交失败', content: error.message, showCancel: false });
    } finally {
      this.setData({ submitting: false });
    }
  },

  async generateQr() {
    if (!this.data.onboarding.allowedActions?.createScanSample) {
      wx.showToast({ title: '主体审核通过后开放', icon: 'none' });
      return;
    }
    if (this.data.qrLoading) return;
    this.setData({ qrLoading: true, qrError: '', qrImageUrl: '' });
    try {
      this.setData({ qrImageUrl: await miniProgramCodeService.getEntryCode(this.data.scene) });
    } catch (error) {
      this.setData({ qrError: error.message || '码牌生成失败' });
    } finally {
      this.setData({ qrLoading: false });
    }
  },

  openWorkAction(event) {
    const url = event.currentTarget.dataset.url;
    if (url) wx.navigateTo({ url });
  },

  openRecords() {
    wx.switchTab({ url: '/pages/record/index' });
  }
});
