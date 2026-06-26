'use strict';

function hasText(value) {
  return String(value || '').trim().length > 0;
}

function toAmount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function createCheck(key, title, status, detail) {
  return {
    key,
    title,
    status,
    detail,
    blocking: status === 'blocked'
  };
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
      : '请先在后台维护企业开票身份证。'
  ));

  if (form.headerType === 'personal') {
    checks.push(createCheck(
      'buyer_identity',
      '购买方抬头',
      hasText(form.companyName) ? 'passed' : 'blocked',
      hasText(form.companyName)
        ? '个人抬头已填写；个人发票通常不需要税号。'
        : '请填写购买方姓名。'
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
        : '请点击“查询企业”选择结果，或用营业执照 OCR 确认购买方，避免手输简称误开。'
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
      : '请补齐商品/服务名称、单位、数量、单价和税率，金额为 0 不能提交。'
  ));

  checks.push(createCheck(
    'amount',
    '金额合计',
    toAmount(totalAmount) > 0 ? 'passed' : 'blocked',
    toAmount(totalAmount) > 0
      ? `价税合计为 ${totalAmount} 元，请与交易资料核对。`
      : '价税合计必须大于 0。'
  ));

  const qualityErrors = Array.isArray(quality.errors) ? quality.errors : [];
  const qualityWarnings = Array.isArray(quality.warnings) ? quality.warnings : [];
  checks.push(createCheck(
    'sample_quality',
    '样票质量',
    qualityErrors.length ? 'blocked' : (qualityWarnings.length ? 'warning' : 'passed'),
    qualityErrors.length
      ? `仍有 ${qualityErrors.length} 个错误需要修正。`
      : (qualityWarnings.length ? `有 ${qualityWarnings.length} 个风险点，需要二次确认。` : '样票基础检查已通过。')
  ));

  checks.push(createCheck(
    'materials',
    '交易资料',
    attachments.length ? 'passed' : 'warning',
    attachments.length
      ? `已上传 ${attachments.length} 个资料，接收端可下载核对。`
      : '未上传合同、截图或付款凭证；可继续提交，但接收端可能需要补充材料。'
  ));

  if (isPotentialDuplicate({ form, totalAmount }, latestRequest)) {
    checks.push(createCheck(
      'duplicate_hint',
      '重复申请风险',
      'blocked',
      `最近已有相同购买方、发票类型和金额的申请：${latestRequest.requestNo}，请先确认不是重复开票。`
    ));
  } else {
    checks.push(createCheck(
      'duplicate_hint',
      '重复申请风险',
      'passed',
      '未发现与最近申请完全一致的重复提交。'
    ));
  }

  return checks;
}

function summarizeSubmissionChecks(checks = []) {
  const blockingCount = checks.filter((item) => item.status === 'blocked').length;
  const warningCount = checks.filter((item) => item.status === 'warning').length;
  return {
    blockingCount,
    warningCount,
    passedCount: checks.length - blockingCount - warningCount,
    allPassed: blockingCount === 0
  };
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
  summarizeSubmissionChecks
};
