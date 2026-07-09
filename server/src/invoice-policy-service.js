const { TAX_NUMBER_PATTERN } = require('../../utils/invoice-quality');
const {
  buildDuplicateKey,
  summarizeSubmissionChecks
} = require('../../utils/invoice-submission-safety');
const {
  getSpecialFieldDefinitions,
  getTypeConfig
} = require('../../utils/invoice-types-config');
const {
  missingScenarioFields,
  validateScenarioFieldValues
} = require('../../utils/business-scenario-config');
const { MAPPING_FIELDS } = require('../../utils/tax-mapping-config');
const { normalizeTaxRate } = require('../../utils/tax-rate');
const { resolveTaxPolicy } = require('../../utils/tax-policy');
const { getTaxPolicyRulesFromStore } = require('./tax-mapping-service');
const { findInvoiceMenuItemInStore } = require('./invoice-menu-service');

function hasText(value) {
  return String(value || '').trim().length > 0;
}

function toNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function createPolicyCheck(key, title, status, detail, code, extra = {}) {
  const isTaxOrSubject = /tax|subject|policy|mapping/.test(String(key || ''));
  const owner = extra.owner || (isTaxOrSubject && status !== 'blocked' ? 'accountant' : (status === 'passed' ? 'system' : 'customer'));
  const severity = extra.severity || (status === 'blocked' ? 'blocking' : (owner === 'accountant' ? 'accountant_review' : (status === 'warning' ? 'warning' : 'info')));
  return {
    key,
    title,
    status,
    detail,
    code: code || '',
    blocking: status === 'blocked',
    owner,
    severity,
    category: extra.category || (isTaxOrSubject ? 'tax_rate' : 'invoice_field'),
    ackRequired: Boolean(extra.ackRequired),
    fieldPaths: Array.isArray(extra.fieldPaths) ? extra.fieldPaths : [],
    sourceIds: Array.isArray(extra.sourceIds) ? extra.sourceIds : []
  };
}

function normalizeText(value) {
  return String(value || '').trim().toUpperCase();
}

function isPersonalBuyer(request) {
  const buyer = request.buyer || {};
  const meta = request.buyerMeta || {};
  return buyer.headerType === 'personal'
    || meta.headerType === 'personal'
    || normalizeText(buyer.taxNumber) === '个人';
}

function isSameTaxNumber(left, right) {
  return hasText(left) && hasText(right) && normalizeText(left) === normalizeText(right);
}

function getMissingBuyerFields(request) {
  const buyer = request.buyer || {};
  const typeConfig = getTypeConfig(request.invoiceType) || {};
  const required = Array.isArray(typeConfig.requiredExtraFields)
    ? typeConfig.requiredExtraFields
    : [];
  const labels = {
    address: '购买方注册地址',
    phone: '购买方电话',
    bankName: '购买方开户银行',
    bankAccount: '购买方银行账号'
  };
  return required
    .filter((field) => !hasText(buyer[field]))
    .map((field) => labels[field] || `购买方${field}`);
}

function getMissingSpecialFields(request) {
  const special = request.special || {};
  return getSpecialFieldDefinitions(request.invoiceType)
    .filter((field) => field.required && !hasText(special[field.key]))
    .map((field) => field.label);
}

function normalizeMenuSelection(input = {}) {
  const normalized = {
    menuItemId: String(input.menuItemId || input.id || input.key || '').trim().slice(0, 80),
    menuTitle: String(input.menuTitle || input.title || '').trim().slice(0, 80),
    categoryId: String(input.categoryId || '').trim().slice(0, 80),
    categoryName: String(input.categoryName || '').trim().slice(0, 80),
    invoiceType: String(input.invoiceType || '').trim().slice(0, 80),
    itemName: String(input.itemName || input.name || '').trim().slice(0, 120),
    quantity: String(input.quantity || '').trim().slice(0, 40),
    unitPrice: String(input.unitPrice || '').trim().slice(0, 40),
    taxRate: normalizeTaxRate(input.taxRate) || String(input.taxRate || '').trim().slice(0, 20),
    requires: input.requires && typeof input.requires === 'object'
      ? {
        attachment: Boolean(input.requires.attachment),
        buyerBank: Boolean(input.requires.buyerBank),
        transport: Boolean(input.requires.transport)
      }
      : { attachment: false, buyerBank: false, transport: false }
  };
  MAPPING_FIELDS.forEach((field) => {
    normalized[field] = String(input[field] || '').trim().slice(0, 120);
  });
  return normalized;
}

function normalizeMenuSelections(input = []) {
  if (!Array.isArray(input)) return [];
  return input
    .slice(0, 100)
    .map(normalizeMenuSelection)
    .filter((item) => item.menuItemId || item.menuTitle || item.itemName);
}

function buildMenuPolicyCheck(request, store) {
  const selections = Array.isArray(request.menuSelections) ? request.menuSelections : [];
  if (!selections.length) {
    return createPolicyCheck(
      'menu_policy',
      '菜单来源',
      'passed',
      request.sourceChannel === 'batch'
        ? '批量导入任务已写入申请来源。'
        : '本申请不是菜单快捷开票来源，按手工明细处理。'
    );
  }

  const warnings = [];
  selections.forEach((selection) => {
    if (!selection.menuItemId) return;
    const menuItem = findInvoiceMenuItemInStore(store, selection.menuItemId);
    if (!menuItem) {
      warnings.push(`${selection.menuTitle || selection.menuItemId} 已不在当前菜单中`);
      return;
    }
    const selectionRate = normalizeTaxRate(selection.taxRate);
    const menuRate = normalizeTaxRate(menuItem.defaultTaxRate);
    if (selectionRate && menuRate && selectionRate !== menuRate) {
      warnings.push(`${menuItem.title} 税率由 ${menuItem.defaultTaxRate} 改为 ${selection.taxRate}`);
    }
    if (selection.invoiceType && menuItem.invoiceType && selection.invoiceType !== menuItem.invoiceType) {
      warnings.push(`${menuItem.title} 票种由 ${menuItem.invoiceType} 改为 ${selection.invoiceType}`);
    }
  });

  return createPolicyCheck(
    'menu_policy',
    '菜单与明细钩稽',
    warnings.length ? 'warning' : 'passed',
    warnings.length
      ? warnings.join('；')
      : `已记录 ${selections.length} 个菜单来源，接收端可追溯客户选择。`
  );
}

function buildAttachmentPolicyCheck(request) {
  const selections = Array.isArray(request.menuSelections) ? request.menuSelections : [];
  const requiresAttachment = selections.some((item) => item.requires && item.requires.attachment);
  const attachmentCount = Array.isArray(request.attachmentIds) ? request.attachmentIds.length : 0;
  if (requiresAttachment && !attachmentCount) {
    return createPolicyCheck(
      'materials',
      '交易资料',
      'blocked',
      '当前菜单项目要求上传交易资料，请补充合同、截图或付款凭证后再提交。',
      'INVOICE_MATERIAL_REQUIRED'
    );
  }
  return createPolicyCheck(
    'materials',
    '交易资料',
    attachmentCount ? 'passed' : 'warning',
    attachmentCount
      ? `已绑定 ${attachmentCount} 个客户上传资料。`
      : '未上传合同、截图或付款凭证；可继续提交，但接收端可能需要补充材料。'
  );
}

function buildTaxPolicyCheck(request, store) {
  const sellerProfile = ((store.sellerProfiles || {})[request.tenantId]) || {};
  const policy = resolveTaxPolicy({
    sellerTaxpayerType: request.sellerTaxpayerType || sellerProfile.taxpayerType,
    businessScenario: request.businessScenario,
    taxMethod: request.taxMethod || sellerProfile.taxMethod,
    itemName: (request.items || [])[0] && (request.items || [])[0].name,
    invoiceKind: request.invoiceKind,
    date: request.createdAt || new Date(),
    leaseType: request.scenarioFields && request.scenarioFields.leaseType,
    sellerIndustry: sellerProfile.industry,
    taxRegion: sellerProfile.taxRegion || sellerProfile.address,
    policyRules: getTaxPolicyRulesFromStore(store)
  });
  const expectedRate = normalizeTaxRate(policy.defaultTaxRate);
  const allowedRates = new Set((policy.allowedTaxRates || [policy.defaultTaxRate]).map(normalizeTaxRate));
  const unsupported = (request.items || []).filter((item) => (
    !allowedRates.has(normalizeTaxRate(item.taxRate))
  ));
  if (unsupported.length) {
    return createPolicyCheck(
      'tax_policy',
      '政策税率锁定',
      'blocked',
      `当前业务应使用 ${policy.defaultTaxRate}，请不要手工选择低税率；如需调整须由开票员在接收端注明原因。`,
      'TAX_RATE_LOCKED'
    );
  }
  const switched = (request.items || []).some((item) => normalizeTaxRate(item.taxRate) !== expectedRate);
  if (switched) {
    return createPolicyCheck(
      'tax_policy',
      '政策税率条件确认',
      'warning',
      '税率已在政策候选范围内调整，需开票员确认适用条件。',
      'TAX_RATE_CONDITION_CONFIRM'
    );
  }
  return createPolicyCheck(
    'tax_policy',
    '政策税率锁定',
    policy.requiresIssuerConfirmation ? 'warning' : 'passed',
    policy.requiresIssuerConfirmation
      ? `${policy.reason}，需开票员确认适用条件。`
      : `已按 ${policy.version} 将税率锁定为 ${policy.defaultTaxRate}。`
  );
}

function buildTaxTreatmentReviewCheck(request) {
  const items = Array.isArray(request.items) ? request.items : [];
  const reviewItems = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item && item.taxTreatmentReviewRequired);
  if (!reviewItems.length) {
    return createPolicyCheck(
      'tax_treatment_review',
      '税务状态复核',
      'passed',
      '明细税务状态未发现需要会计专项复核的口径。'
    );
  }
  const labels = reviewItems
    .map(({ item, index }) => `${index + 1}.${item.taxTreatmentLabel || item.taxTreatmentCode || '税务状态'}`)
    .join('；');
  return createPolicyCheck(
    'tax_treatment_review',
    '税务状态复核',
    'warning',
    `${labels} 需要会计复核适用条件；老板只确认业务事实，不判断税法。`,
    '',
    {
      owner: 'accountant',
      severity: 'accountant_review',
      category: 'tax_rate',
      fieldPaths: reviewItems.map(({ index }) => `items.${index}.taxTreatmentCode`),
      sourceIds: Array.from(new Set(reviewItems.flatMap(({ item }) => item.taxTreatmentSourceIds || [])))
    }
  );
}

function buildInvoicePolicyChecks(request, store) {
  const buyer = request.buyer || {};
  const seller = request.seller || {};
  const buyerMeta = request.buyerMeta || {};
  const items = Array.isArray(request.items) ? request.items : [];
  const checks = [];

  const sellerReady = hasText(seller.companyName) && TAX_NUMBER_PATTERN.test(String(seller.taxNumber || ''));
  checks.push(createPolicyCheck(
    'seller_profile',
    '销售方资料',
    sellerReady ? 'passed' : 'blocked',
    sellerReady
      ? '销售方企业全称和统一社会信用代码已记录。'
      : '企业开票身份证不完整，请先在后台维护销售方企业全称和统一社会信用代码。',
    sellerReady ? '' : 'SELLER_PROFILE_INVALID'
  ));

  if (isPersonalBuyer(request)) {
    checks.push(createPolicyCheck(
      'buyer_identity',
      '购买方抬头',
      hasText(buyer.companyName) ? 'passed' : 'blocked',
      hasText(buyer.companyName)
        ? '个人抬头已填写，按个人发票流程处理。'
        : '请填写购买方姓名。',
      hasText(buyer.companyName) ? '' : 'BUYER_NOT_VERIFIED'
    ));
  } else {
    const buyerReady = hasText(buyer.companyName) && TAX_NUMBER_PATTERN.test(String(buyer.taxNumber || ''));
    const buyerVerified = Boolean(buyerMeta.verified);
    checks.push(createPolicyCheck(
      'buyer_identity',
      '购买方企业核验',
      buyerReady && buyerVerified ? 'passed' : 'blocked',
      buyerReady && buyerVerified
        ? `已通过${buyerMeta.sourceLabel || '企业查询/人工确认'}确认购买方全称和税号。`
        : '请先查询并确认购买方企业信息，避免简称或错误税号导致误开。',
      buyerReady && buyerVerified ? '' : 'BUYER_NOT_VERIFIED'
    ));
  }

  const itemsReady = items.length > 0 && items.every((item) => (
    hasText(item.name)
    && hasText(item.unit)
    && toNumber(item.quantity) > 0
    && toNumber(item.unitPrice) > 0
    && hasText(item.taxRate)
  ));
  checks.push(createPolicyCheck(
    'items',
    '商品服务明细',
    itemsReady ? 'passed' : 'blocked',
    itemsReady
      ? `已填写 ${items.length} 条商品/服务，名称、数量、单价和税率完整。`
      : '请补齐商品/服务名称、单位、数量、单价和税率，金额为 0 不能提交。',
    itemsReady ? '' : 'INVOICE_ITEMS_INVALID'
  ));

  checks.push(createPolicyCheck(
    'amount',
    '金额合计',
    toNumber(request.totalAmount) > 0 ? 'passed' : 'blocked',
    toNumber(request.totalAmount) > 0
      ? `价税合计为 ${request.totalAmount} 元。`
      : '价税合计必须大于 0。',
    toNumber(request.totalAmount) > 0 ? '' : 'INVOICE_AMOUNT_INVALID'
  ));

  const missingBuyerFields = isPersonalBuyer(request) ? [] : getMissingBuyerFields(request);
  const missingSpecialFields = getMissingSpecialFields(request);
  const missingExtra = missingBuyerFields.concat(missingSpecialFields);
  checks.push(createPolicyCheck(
    'invoice_type_fields',
    '票种必填字段',
    missingExtra.length ? 'blocked' : 'passed',
    missingExtra.length
      ? `当前票种还缺少：${missingExtra.join('、')}。`
      : '当前票种要求的专属字段已满足。',
    missingExtra.length ? 'INVOICE_REQUIRED_FIELDS_MISSING' : ''
  ));

  const missingScenario = missingScenarioFields(request.businessScenario, request.scenarioFields || {});
  checks.push(createPolicyCheck(
    'business_scenario_fields',
    '业务场景必填字段',
    missingScenario.length ? 'blocked' : 'passed',
    missingScenario.length
      ? `当前业务场景还缺少：${missingScenario.map((item) => item.label).join('、')}。`
      : '当前业务场景专属字段已满足。',
    missingScenario.length ? 'INVOICE_REQUIRED_FIELDS_MISSING' : ''
  ));
  validateScenarioFieldValues(request.businessScenario, request.scenarioFields || {})
    .forEach((issue) => checks.push(createPolicyCheck(
      issue.key,
      issue.title,
      issue.status,
      issue.detail,
      issue.code
    )));

  if (isSameTaxNumber(buyer.taxNumber, seller.taxNumber)) {
    checks.push(createPolicyCheck(
      'buyer_seller_conflict',
      '买卖方关系',
      'blocked',
      '购买方和销售方统一社会信用代码相同，请确认是否选错企业。',
      'BUYER_SELLER_CONFLICT'
    ));
  } else {
    checks.push(createPolicyCheck(
      'buyer_seller_conflict',
      '买卖方关系',
      'passed',
      '购买方和销售方未发现同一税号冲突。'
    ));
  }

  checks.push(buildMenuPolicyCheck(request, store));
  checks.push(buildTaxPolicyCheck(request, store));
  checks.push(buildTaxTreatmentReviewCheck(request));
  checks.push(buildAttachmentPolicyCheck(request));

  return checks;
}

function mergeChecks(frontendChecks = [], policyChecks = []) {
  const merged = new Map();
  frontendChecks.forEach((check) => {
    if (check && check.key) merged.set(check.key, check);
  });
  policyChecks.forEach((check) => {
    if (check && check.key) merged.set(check.key, check);
  });
  return Array.from(merged.values());
}

function applyInvoicePolicy(store, request) {
  const policyChecks = buildInvoicePolicyChecks(request, store);
  request.policyChecks = policyChecks;
  request.submissionChecks = mergeChecks(request.submissionChecks, policyChecks);
  request.submissionSummary = summarizeSubmissionChecks(request.submissionChecks);
  request.responsibilitySummary = request.submissionSummary;
  request.riskControl = {
    ...(request.riskControl || {}),
    duplicateKey: buildDuplicateKey(request),
    duplicateOf: request.riskControl ? request.riskControl.duplicateOf || '' : '',
    duplicateCheckedAt: new Date().toISOString()
  };
  return {
    policyChecks,
    blockingChecks: policyChecks.filter((item) => item.status === 'blocked' || item.blocking)
  };
}

function assertInvoicePolicyPassed(policyResult) {
  const blocking = (policyResult && policyResult.blockingChecks) || [];
  if (!blocking.length) return;
  const first = blocking[0];
  const error = new Error(first.detail || '开票申请未通过提交前检查');
  error.statusCode = 400;
  error.code = first.code || 'SUBMISSION_BLOCKED';
  throw error;
}

module.exports = {
  applyInvoicePolicy,
  assertInvoicePolicyPassed,
  buildInvoicePolicyChecks,
  mergeChecks,
  normalizeMenuSelections
};
