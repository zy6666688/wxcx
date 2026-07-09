'use strict';

function hasText(value) {
  return String(value || '').trim().length > 0;
}

function toAmount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

const GROUP_LABELS = {
  required: '必须补齐',
  boss_fact: '老板确认事实',
  accountant_review: '会计复核税务',
  system_hint: '系统提示'
};

function createCheck(key, title, status, detail, extra = {}) {
  const severity = extra.severity || (status === 'blocked' ? 'blocking' : (status === 'warning' ? 'warning' : 'info'));
  const owner = extra.owner || (severity === 'accountant_review' ? 'accountant' : (severity === 'info' ? 'system' : 'customer'));
  return {
    key,
    title,
    status,
    detail,
    blocking: status === 'blocked',
    owner,
    severity,
    category: extra.category || 'quality',
    fieldPaths: Array.isArray(extra.fieldPaths) ? extra.fieldPaths : [],
    sourceIds: Array.isArray(extra.sourceIds) ? extra.sourceIds : [],
    ackRequired: Boolean(extra.ackRequired),
    group: extra.group || groupFor({ status, owner, severity })
  };
}

function groupFor(check = {}) {
  if (check.status === 'blocked' || check.blocking || check.severity === 'blocking') return 'required';
  if (check.severity === 'accountant_review' || check.owner === 'accountant') return 'accountant_review';
  if (check.owner === 'customer' || check.ackRequired) return 'boss_fact';
  return 'system_hint';
}

function normalizeCheck(check = {}) {
  return createCheck(
    check.key,
    check.title,
    check.status || (check.blocking ? 'blocked' : 'passed'),
    check.detail,
    check
  );
}

function isAccountantQualityWarning(message) {
  return /税收分类|会计科目|税率|政策|抵扣|简易|差额|免税|零税率/.test(String(message || ''));
}

function buildBossFactDetail(form = {}, items = [], totalAmount = '') {
  const itemText = (items || [])
    .filter((item) => hasText(item.name))
    .slice(0, 3)
    .map((item) => `${item.name} ${item.quantity || 1}${item.unit || ''}，¥${item.amount || item.amountWithTax || item.unitPrice || ''}`)
    .join('；');
  return [
    `购买方：${form.companyName || '待补'}`,
    itemText ? `项目：${itemText}` : '',
    `价税合计：${totalAmount || '0.00'} 元`
  ].filter(Boolean).join('；');
}

function sameText(left, right) {
  return String(left || '').trim().toUpperCase() === String(right || '').trim().toUpperCase();
}

function isPotentialDuplicate(current, latest) {
  if (!latest || latest.status === 'rejected') return false;
  const currentBuyer = current.form || {};
  const latestBuyer = latest.buyer || {};
  const buyerMatched = currentBuyer.taxNumber
    ? sameText(currentBuyer.taxNumber, latestBuyer.taxNumber)
    : sameText(currentBuyer.companyName, latestBuyer.companyName);
  return buyerMatched
    && sameText(current.form && current.form.invoiceType, latest.invoiceType)
    && sameText(current.totalAmount, latest.totalAmount);
}

function buildSubmissionChecks(input = {}) {
  const form = input.form || {};
  const sellerProfile = input.sellerProfile || {};
  const items = Array.isArray(input.items) ? input.items : [];
  const attachments = Array.isArray(input.attachments) ? input.attachments : [];
  const quality = input.quality || {};
  const selectedCompanyId = String(input.selectedCompanyId || '').trim();
  const searchSourceLabel = String(input.searchSourceLabel || '').trim();
  const latestRequest = input.latestRequest || null;
  const totalAmount = input.totalAmount || quality.totalAmount || '';

  const checks = [];
  const sellerReady = hasText(sellerProfile.companyName) && hasText(sellerProfile.taxNumber);
  checks.push(createCheck(
    'seller_profile',
    '销售方资料',
    sellerReady ? 'passed' : 'blocked',
    sellerReady
      ? '已读取当前账号登记的销售方企业信息。'
      : '请先在后台维护企业开票身份证。',
    { category: 'identity', fieldPaths: ['seller.companyName', 'seller.taxNumber'] }
  ));

  if (form.headerType === 'personal') {
    checks.push(createCheck(
      'buyer_identity',
      '购买方抬头',
      hasText(form.companyName) ? 'passed' : 'blocked',
      hasText(form.companyName)
        ? '个人抬头已填写；个人发票通常不需要税号。'
        : '请填写购买方姓名。',
      { category: 'identity', fieldPaths: ['buyer.companyName'] }
    ));
  } else {
    const buyerReady = hasText(form.companyName) && hasText(form.taxNumber);
    const buyerVerified = Boolean(selectedCompanyId);
    checks.push(createCheck(
      'buyer_identity',
      '购买方企业核验',
      buyerReady && buyerVerified ? 'passed' : 'blocked',
      buyerReady && buyerVerified
        ? `已通过${searchSourceLabel || '企业查询/OCR'}确认企业全称和税号。`
        : '请点击“查询企业”选择结果，或用营业执照 OCR 确认购买方，避免手输简称误开。',
      { category: 'identity', fieldPaths: ['buyer.companyName', 'buyer.taxNumber', 'buyerMeta.verified'] }
    ));
  }

  const itemReady = items.length > 0 && items.every((item) => (
    hasText(item.name)
    && hasText(item.unit)
    && toAmount(item.quantity) > 0
    && toAmount(item.unitPrice) > 0
    && hasText(item.taxRate)
  ));
  checks.push(createCheck(
    'items',
    '商品服务明细',
    itemReady ? 'passed' : 'blocked',
    itemReady
      ? `已填写 ${items.length} 条商品/服务，含名称、单位、数量、单价和税率。`
      : '请补齐商品/服务名称、单位、数量、单价和税率，金额为 0 不能提交。',
    { category: 'invoice_field', fieldPaths: ['items'] }
  ));

  checks.push(createCheck(
    'amount',
    '金额合计',
    toAmount(totalAmount) > 0 ? 'passed' : 'blocked',
    toAmount(totalAmount) > 0
      ? `价税合计为 ${totalAmount} 元，请与交易资料核对。`
      : '价税合计必须大于 0。',
    { category: 'invoice_field', fieldPaths: ['totalAmount'] }
  ));

  const qualityErrors = Array.isArray(quality.errors) ? quality.errors : [];
  const qualityWarnings = Array.isArray(quality.warnings) ? quality.warnings : [];
  checks.push(createCheck(
    'sample_quality',
    '样票质量',
    qualityErrors.length ? 'blocked' : 'passed',
    qualityErrors.length
      ? `仍有 ${qualityErrors.length} 个错误需要修正。`
      : (qualityWarnings.length ? `有 ${qualityWarnings.length} 个风险点，已按责任分层展示。` : '样票基础检查已通过。'),
    { owner: 'system', severity: qualityErrors.length ? 'blocking' : 'info', category: 'quality' }
  ));
  qualityWarnings.forEach((message, index) => {
    const accountant = isAccountantQualityWarning(message);
    checks.push(createCheck(
      `sample_quality_warning_${index + 1}`,
      accountant ? '样票税务复核' : '样票风险确认',
      'warning',
      String(message || ''),
      {
        owner: accountant ? 'accountant' : 'customer',
        severity: accountant ? 'accountant_review' : 'warning',
        category: accountant ? 'account_subject' : 'quality',
        ackRequired: !accountant
      }
    ));
  });

  checks.push(createCheck(
    'materials',
    '交易资料',
    attachments.length ? 'passed' : 'warning',
    attachments.length
      ? `已上传 ${attachments.length} 个资料，接收端可下载核对。`
      : '未上传合同、截图或付款凭证；可继续提交，但接收端可能需要补充材料。',
    {
      owner: attachments.length ? 'system' : 'customer',
      severity: attachments.length ? 'info' : 'warning',
      category: 'materials',
      ackRequired: !attachments.length
    }
  ));

  if (isPotentialDuplicate({ form, totalAmount }, latestRequest)) {
    checks.push(createCheck(
      'duplicate_hint',
      '重复申请风险',
      'blocked',
      `最近已有相同购买方、发票类型和金额的申请：${latestRequest.requestNo}，请先确认不是重复开票。`,
      { category: 'duplicate' }
    ));
  } else {
    checks.push(createCheck(
      'duplicate_hint',
      '重复申请风险',
      'passed',
      '未发现与最近申请完全一致的重复提交。',
      { owner: 'system', severity: 'info', category: 'duplicate' }
    ));
  }

  checks.push(createCheck(
    'boss_fact_confirmation',
    '经营事实确认',
    'warning',
    buildBossFactDetail(form, items, totalAmount),
    {
      owner: 'customer',
      severity: 'warning',
      category: 'business_fact',
      fieldPaths: ['buyer', 'items', 'totalAmount'],
      ackRequired: true
    }
  ));

  return checks;
}

function summarizeSubmissionChecks(checks = []) {
  const normalized = checks.map(normalizeCheck);
  const blockingCount = normalized.filter((item) => item.status === 'blocked' || item.blocking || item.severity === 'blocking').length;
  const accountantReviewCount = normalized.filter((item) => item.severity === 'accountant_review' || item.owner === 'accountant').length;
  const warningCount = normalized.filter((item) => item.status === 'warning' && item.severity !== 'accountant_review').length;
  const infoCount = normalized.filter((item) => item.severity === 'info').length;
  const customerActionCount = normalized.filter((item) => item.owner === 'customer' && item.status !== 'passed').length;
  const customerAckRequiredCount = normalized.filter((item) => item.ackRequired && item.status !== 'passed').length;
  return {
    blockingCount,
    warningCount,
    accountantReviewCount,
    infoCount,
    customerActionCount,
    customerAckRequiredCount,
    passedCount: normalized.length - blockingCount - warningCount - accountantReviewCount,
    allPassed: blockingCount === 0,
    canSubmit: blockingCount === 0,
    canProceedToAutomation: blockingCount === 0,
    canProceedToRealSubmit: blockingCount === 0 && accountantReviewCount === 0
  };
}

function groupSubmissionChecks(checks = []) {
  const groups = ['required', 'boss_fact', 'accountant_review', 'system_hint'].map((key) => ({
    key,
    title: GROUP_LABELS[key],
    items: [],
    count: 0
  }));
  const byKey = Object.fromEntries(groups.map((group) => [group.key, group]));
  checks.map(normalizeCheck).forEach((check) => {
    const key = groupFor(check);
    byKey[key].items.push({ ...check, group: key });
  });
  groups.forEach((group) => {
    group.count = group.items.length;
    group.emptyText = group.key === 'required'
      ? '没有必须补齐项'
      : (group.key === 'accountant_review' ? '没有会计复核项' : '暂无');
  });
  return groups;
}

function buildDuplicateKey(request = {}) {
  const buyer = request.buyer || {};
  const seller = request.seller || {};
  const items = Array.isArray(request.items) ? request.items : [];
  const itemKey = items
    .map((item) => [
      item.name,
      item.specification,
      item.unit,
      item.quantity,
      item.unitPrice,
      item.taxRate,
      item.amount
    ].map((value) => String(value || '').trim().toUpperCase()).join('|'))
    .join(';');
  return [
    request.tenantId,
    request.invoiceType,
    buyer.taxNumber || buyer.companyName,
    seller.taxNumber || seller.companyName,
    request.totalAmount,
    itemKey
  ].map((value) => String(value || '').trim().toUpperCase()).join('::');
}

module.exports = {
  buildDuplicateKey,
  buildSubmissionChecks,
  groupSubmissionChecks,
  summarizeSubmissionChecks
};
