const { normalizePriceMode } = require('../../utils/invoice-calculator');
const { buildTaxTreatment } = require('../../utils/tax-treatment');

function normalizeParty(input = {}) {
  return {
    companyName: String(input.companyName || input.name || '').trim(),
    taxNumber: String(input.taxNumber || '').trim().toUpperCase(),
    address: String(input.address || '').trim(),
    phone: String(input.phone || '').trim(),
    bankName: String(input.bankName || '').trim(),
    bankAccount: String(input.bankAccount || '').trim(),
    headerType: String(input.headerType || '').trim()
  };
}

function normalizeTaxPortalLogin(input = {}) {
  return {
    account: String(input.account || input.username || input.mobile || '').trim(),
    region: String(input.region || input.taxRegion || '').trim(),
    loginMode: String(input.loginMode || 'password_sms').trim(),
    portalUrl: String(input.portalUrl || '').trim(),
    passwordEnvKey: String(input.passwordEnvKey || '').trim().replace(/[^A-Z0-9_]/g, '').slice(0, 80)
  };
}

function normalizeItems(items = [], defaultPriceMode = 'tax_included') {
  return items.map((item, index) => {
    const taxTreatment = buildTaxTreatment(item);
    return {
      sequence: index + 1,
      name: String(item.name || '').trim(),
      specification: String(item.specification || '').trim(),
      unit: String(item.unit || '').trim(),
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      priceMode: normalizePriceMode(item.priceMode || defaultPriceMode, item.includeTax !== false),
      enteredUnitPrice: String(item.enteredUnitPrice || item.unitPrice || '').trim(),
      enteredAmount: String(item.enteredAmount || item.amount || '0.00'),
      standardUnitPrice: String(item.standardUnitPrice || item.unitPrice || '').trim(),
      amountWithoutTax: String(item.amountWithoutTax || '0.00'),
      taxRate: String(item.taxRate || ''),
      taxAmount: String(item.taxAmount || '0.00'),
      amount: String(item.amount || '0.00'),
      amountWithTax: String(item.amountWithTax || item.amount || '0.00'),
      taxClassificationCode: String(item.taxClassificationCode || '').trim(),
      taxClassificationName: String(item.taxClassificationName || '').trim(),
      accountSubjectCode: String(item.accountSubjectCode || '').trim(),
      accountSubjectName: String(item.accountSubjectName || '').trim(),
      mappingSource: String(item.mappingSource || '').trim(),
      mappingConfidence: Number(item.mappingConfidence || 0),
      memoryTemplateId: String(item.memoryTemplateId || '').trim(),
      memoryTemplateKey: String(item.memoryTemplateKey || '').trim(),
      ...taxTreatment
    };
  });
}

function normalizeSubmissionChecks(checks = []) {
  if (!Array.isArray(checks)) return [];
  return checks.slice(0, 20).map((item) => ({
    key: String(item.key || '').trim().slice(0, 60),
    title: String(item.title || '').trim().slice(0, 80),
    status: String(item.status || '').trim().slice(0, 20),
    detail: String(item.detail || '').trim().slice(0, 300),
    blocking: Boolean(item.blocking || item.status === 'blocked'),
    owner: String(item.owner || '').trim().slice(0, 30),
    severity: String(item.severity || '').trim().slice(0, 30),
    category: String(item.category || '').trim().slice(0, 40),
    group: String(item.group || '').trim().slice(0, 40),
    ackRequired: Boolean(item.ackRequired),
    fieldPaths: Array.isArray(item.fieldPaths) ? item.fieldPaths.map(String).slice(0, 20) : [],
    sourceIds: Array.isArray(item.sourceIds) ? item.sourceIds.map(String).slice(0, 10) : []
  }));
}

function normalizeSubmissionSummary(input = {}) {
  return {
    blockingCount: Number(input.blockingCount || 0),
    warningCount: Number(input.warningCount || 0),
    accountantReviewCount: Number(input.accountantReviewCount || 0),
    infoCount: Number(input.infoCount || 0),
    customerActionCount: Number(input.customerActionCount || 0),
    customerAckRequiredCount: Number(input.customerAckRequiredCount || 0),
    passedCount: Number(input.passedCount || 0),
    allPassed: Boolean(input.allPassed),
    canSubmit: input.canSubmit !== false,
    canProceedToAutomation: input.canProceedToAutomation !== false,
    canProceedToRealSubmit: Boolean(input.canProceedToRealSubmit)
  };
}

function normalizeBuyerMeta(input = {}) {
  return {
    headerType: String(input.headerType || '').trim().slice(0, 30),
    verified: Boolean(input.verified),
    selectedCompanyId: String(input.selectedCompanyId || '').trim().slice(0, 120),
    sourceLabel: String(input.sourceLabel || '').trim().slice(0, 80),
    matchStatus: String(input.matchStatus || '').trim().slice(0, 200),
    verifiedAt: String(input.verifiedAt || '').trim().slice(0, 40)
  };
}

function normalizeAdjustment(input = {}) {
  if (!input || typeof input !== 'object' || !(input.key || input.adjustmentType)) return null;
  return {
    key: String(input.key || input.adjustmentType || '').trim().slice(0, 80),
    label: String(input.label || '商业折扣').trim().slice(0, 80),
    grossAmount: String(input.grossAmount || ''),
    discountAmount: String(input.discountAmount || ''),
    netAmount: String(input.netAmount || ''),
    discountLines: Array.isArray(input.discountLines)
      ? input.discountLines.map((line) => ({
        itemId: String(line.itemId || '').trim().slice(0, 120),
        itemName: String(line.itemName || '').trim().slice(0, 120),
        taxRate: String(line.taxRate || '').trim().slice(0, 20),
        grossAmount: String(line.grossAmount || ''),
        discountAmount: String(line.discountAmount || ''),
        netAmount: String(line.netAmount || '')
      })).slice(0, 100)
      : [],
    sourceIds: Array.isArray(input.sourceIds) ? input.sourceIds.map(String).slice(0, 10) : [],
    warnings: Array.isArray(input.warnings) ? input.warnings.map(String).slice(0, 10) : []
  };
}

function normalizeTextList(input = [], limit = 30) {
  return Array.isArray(input)
    ? input.map((item) => String(item || '').trim()).filter(Boolean).slice(0, limit)
    : [];
}

function normalizeSourceChannel(input, source = {}) {
  const value = String(input || '').trim();
  if (value) return value.slice(0, 40);
  if (source.type === 'batch') return 'batch';
  return 'manual';
}

function validateRequest(input) {
  if (!input.invoiceType) {
    const error = new Error('发票类型不能为空');
    error.statusCode = 400;
    error.code = 'INVOICE_REQUIRED_FIELDS_MISSING';
    throw error;
  }
  if (!input.buyer?.companyName) {
    const error = new Error('购买方名称不能为空');
    error.statusCode = 400;
    error.code = 'BUYER_NOT_VERIFIED';
    throw error;
  }
  if (!input.seller?.companyName) {
    const error = new Error('销售方名称不能为空');
    error.statusCode = 400;
    error.code = 'SELLER_PROFILE_INVALID';
    throw error;
  }
  if (!Array.isArray(input.items) || !input.items.length) {
    const error = new Error('至少需要一条商品明细');
    error.statusCode = 400;
    error.code = 'INVOICE_ITEMS_INVALID';
    throw error;
  }
  if (Number(input.totalAmount) <= 0) {
    const error = new Error('价税合计必须大于 0');
    error.statusCode = 400;
    error.code = 'INVOICE_AMOUNT_INVALID';
    throw error;
  }
  if (Array.isArray(input.submissionChecks)
    && input.submissionChecks.some((item) => item.blocking || item.status === 'blocked')) {
    const error = new Error('提交前检查仍有阻断项');
    error.statusCode = 400;
    error.code = 'SUBMISSION_BLOCKED';
    throw error;
  }
}

module.exports = {
  normalizeAdjustment,
  normalizeBuyerMeta,
  normalizeItems,
  normalizeParty,
  normalizeSourceChannel,
  normalizeSubmissionChecks,
  normalizeSubmissionSummary,
  normalizeTaxPortalLogin,
  normalizeTextList,
  validateRequest
};
