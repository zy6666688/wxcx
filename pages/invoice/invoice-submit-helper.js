const { validateInvoiceFields, getFieldStatus, getMissingFieldSection } = require('../../utils/invoice-validator');
const {
  buildSubmissionChecks,
  groupSubmissionChecks,
  summarizeSubmissionChecks
} = require('../../utils/invoice-submission-safety');
const { validateScenarioFieldValues } = require('../../utils/business-scenario-config');
const { MAPPING_FIELDS } = require('../../utils/tax-mapping-config');

function buildValidationState(data = {}) {
  const form = data.form || {};
  const validation = validateInvoiceFields(form, data.items || [], data.sellerProfile || {});
  const scenarioFields = form.scenarioFields || {};
  const scenarioMissing = (data.currentScenarioFields || [])
    .filter((field) => field.required && !String(scenarioFields[field.key] || '').trim());
  if (scenarioMissing.length) {
    validation.blocking = validation.blocking.concat(scenarioMissing.map((field) => field.label));
    validation.blockingKeys = (validation.blockingKeys || []).concat(
      scenarioMissing.map((field) => `scenario.${field.key}`)
    );
    validation.canSubmit = false;
    validation.canSubmitSafely = false;
    validation.blockingCount = validation.blocking.length;
  }
  return {
    validation,
    fieldStatus: getFieldStatus(form, data.items || [], data.sellerProfile || {}),
    missingSection: getMissingFieldSection(validation)
  };
}

function buildBuyerMeta(data = {}) {
  const form = data.form || {};
  const isPersonal = form.headerType === 'personal';
  return {
    headerType: form.headerType,
    verified: isPersonal || Boolean(data.selectedCompanyId),
    selectedCompanyId: data.selectedCompanyId,
    sourceLabel: isPersonal ? '个人抬头' : data.searchSourceLabel,
    matchStatus: isPersonal ? '个人抬头无需企业核验' : data.companyMatchStatus,
    verifiedAt: isPersonal || data.selectedCompanyId ? new Date().toISOString() : ''
  };
}

function buildMenuSelections(data = {}) {
  const form = data.form || {};
  return (data.items || [])
    .filter((item) => item.sourceMenu)
    .map((item) => {
      const selection = {
        menuItemId: item.sourceMenu.menuItemId,
        menuTitle: item.sourceMenu.menuTitle,
        categoryId: item.sourceMenu.categoryId,
        categoryName: item.sourceMenu.categoryName,
        invoiceType: item.sourceMenu.invoiceType || form.invoiceType,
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
}

function buildPreSubmitState(data = {}, preview = {}, quality = {}) {
  const menuSelections = buildMenuSelections(data);
  const checks = buildSubmissionChecks({
    form: data.form,
    items: data.items,
    sellerProfile: data.sellerProfile,
    attachments: data.attachments,
    selectedCompanyId: data.selectedCompanyId,
    searchSourceLabel: data.searchSourceLabel,
    latestRequest: data.lastInvoiceRequest,
    totalAmount: preview.totalAmount,
    quality
  });
  const taxStandardInfo = data.taxStandardInfo || {};
  if (taxStandardInfo.scenarioKey !== 'normal') {
    checks.push({
      key: 'tax_standard_scenario_fields',
      title: `${taxStandardInfo.scenarioLabel || '特殊业务'}标准字段`,
      status: taxStandardInfo.missingLabels && taxStandardInfo.missingLabels.length ? 'blocked' : 'passed',
      detail: taxStandardInfo.missingLabels && taxStandardInfo.missingLabels.length
        ? `以下必要事实字段待补充：${taxStandardInfo.missingLabels.join('、')}`
        : `已按标准目录采集：${(taxStandardInfo.requiredLabels || []).join('、') || '无额外字段'}。`,
      blocking: Boolean(taxStandardInfo.missingLabels && taxStandardInfo.missingLabels.length),
      owner: 'customer',
      severity: taxStandardInfo.missingLabels && taxStandardInfo.missingLabels.length ? 'blocking' : 'warning',
      category: 'business_fact',
      ackRequired: !(taxStandardInfo.missingLabels && taxStandardInfo.missingLabels.length)
    });
  }
  validateScenarioFieldValues((data.form || {}).businessScenario, (data.form || {}).scenarioFields || {})
    .forEach((issue) => checks.push({
      ...issue,
      owner: 'customer',
      severity: issue.status === 'blocked' ? 'blocking' : 'warning',
      category: 'business_fact',
      ackRequired: issue.status !== 'blocked'
    }));
  const discountPreview = data.discountAdjustment && data.discountAdjustment.preview;
  if (data.discountAdjustment && data.discountAdjustment.enabled) {
    checks.push({
      key: 'commercial_discount',
      title: '样票前折扣',
      status: discountPreview && discountPreview.canApply ? 'passed' : 'blocked',
      detail: discountPreview && discountPreview.canApply
        ? `原金额 ${discountPreview.grossAmount}，折扣 ${discountPreview.discountAmount}，折后 ${discountPreview.netAmount}；折扣需体现在同一张发票金额栏。`
        : (data.discountAdjustment.error || '请先完成折扣预览。'),
      blocking: !(discountPreview && discountPreview.canApply),
      owner: discountPreview && discountPreview.canApply ? 'accountant' : 'customer',
      severity: discountPreview && discountPreview.canApply ? 'accountant_review' : 'blocking',
      category: 'tax_rate'
    });
  }
  const summary = summarizeSubmissionChecks(checks);
  const groups = groupSubmissionChecks(checks);
  return {
    checks,
    groups,
    summary,
    preview: {
      ...preview,
      entryToken: data.entryToken || '',
      entryMode: data.entryMode || 'manual',
      adjustment: discountPreview && discountPreview.canApply ? discountPreview : null,
      taxStandardInfo,
      evidenceChecklist: taxStandardInfo.evidenceChecklist || [],
      riskPrompts: taxStandardInfo.riskPrompts || [],
      sourceChannel: menuSelections.length ? 'quick_menu' : data.sourceChannel,
      menuSelections,
      buyerMeta: buildBuyerMeta(data),
      submissionChecks: checks,
      submissionSummary: summary,
      preSubmitGroups: groups,
      responsibilitySummary: summary
    }
  };
}

module.exports = {
  buildBuyerMeta,
  buildMenuSelections,
  buildPreSubmitState,
  buildValidationState,
  getMissingSection: getMissingFieldSection
};
