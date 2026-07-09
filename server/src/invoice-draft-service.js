const { readBusinessState } = require('./repositories/business-repository');
const { getCustomerEntryByCode } = require('./tenant-ops-runtime');
const {
  getBusinessScenarioConfig,
  getScenarioDefaultFields,
  missingScenarioFields,
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium,
  normalizeScenarioFields,
  resolveInvoiceTypeByMode
} = require('../../utils/business-scenario-config');
const { calculateInvoice, normalizePriceMode } = require('../../utils/invoice-calculator');
const { moneyToChinese } = require('../../utils/money-uppercase');
const { applyTaxPolicyToItems, resolveTaxPolicy } = require('../../utils/tax-policy');
const { getTaxPolicyRulesFromStore } = require('./tax-mapping-service');
const { searchInvoiceItems } = require('./invoice-menu-service');

function cleanText(value, maxLength = 200) {
  return String(value || '').trim().slice(0, maxLength);
}

function toAmount(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

function extractBuyerKeyword(text) {
  const patterns = [
    /(?:购买方|客户|抬头|发票抬头)[:：]\s*([^ ]{2,60})/,
    /给\s*([^ ]{2,60}?)(?:开|出|申请|开发票)/,
    /为\s*([^ ]{2,60}?)(?:开|出|申请|开发票)/,
    /帮\s*([^ ]{2,60}?)(?:开|出|申请|开发票)/
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match && match[1]) {
      return cleanText(match[1].replace(/[：:]/g, ''), 60);
    }
  }
  return '';
}

function inferTextContext(input = {}) {
  const text = cleanText([
    input.text,
    input.voiceTranscript,
    input.ocrText,
    input.attachmentSummary,
    input.itemKeyword,
    input.itemName
  ].filter(Boolean).join(' '), 1000);
  const amountMatch = text.match(/(?:金额|开票|合计)?\s*([0-9]+(?:\.[0-9]{1,2})?)\s*(?:元|块)?/);
  const scenario = /施工|建筑|工程|安装/.test(text)
    ? 'construction'
    : /运输|货运|运费|物流/.test(text)
      ? 'cargo_transport'
      : /房租|租赁|不动产|厂房/.test(text)
        ? 'real_estate_lease'
        : /涉税|申报|代理记账|税务/.test(text)
          ? 'tax_service'
          : '';
  const itemKeyword = /办公用品|耗材/.test(text)
    ? '办公用品'
    : /运费|运输|货运/.test(text)
      ? '运费'
      : /施工|工程|建筑/.test(text)
        ? '施工'
        : /房租|租赁/.test(text)
          ? '房租'
          : /涉税|申报|代理记账|税务/.test(text)
            ? '涉税服务费'
            : /服务费|咨询/.test(text)
              ? '服务费'
              : '';
  return {
    text,
    buyerKeyword: extractBuyerKeyword(text),
    amount: amountMatch ? amountMatch[1] : '',
    businessScenario: scenario,
    itemKeyword
  };
}

async function loadTenantContext(identity) {
  const store = await readBusinessState();
  return {
    sellerProfile: (store.sellerProfiles || {})[identity.tenantId] || {},
    taxPolicyRules: getTaxPolicyRulesFromStore(store)
  };
}

async function resolveEntry(identity, entryCode) {
  if (!cleanText(entryCode)) return null;
  return getCustomerEntryByCode(identity, entryCode);
}

function buildDraftItem(input, scenario, policy, searchMatch = null) {
  const config = getBusinessScenarioConfig(scenario);
  const amount = toAmount(input.amount || input.totalAmount || input.unitPrice);
  const itemName = cleanText(searchMatch?.itemName || input.itemKeyword || input.itemName || config.defaultItemName, 160);
  const priceMode = normalizePriceMode(input.priceMode || 'tax_included');
  const item = {
    name: itemName,
    specification: cleanText(input.specification || searchMatch?.specification, 80),
    unit: cleanText(input.unit || searchMatch?.unit || '项', 30),
    quantity: String(input.quantity || searchMatch?.defaultQuantity || '1'),
    unitPrice: amount ? String(amount) : cleanText(searchMatch?.defaultUnitPrice, 40),
    priceMode,
    taxRate: policy.defaultTaxRate,
    taxClassificationCode: cleanText(searchMatch?.taxClassificationCode, 40),
    taxClassificationName: cleanText(searchMatch?.taxClassificationName, 100),
    accountSubjectCode: cleanText(searchMatch?.accountSubjectCode, 40),
    accountSubjectName: cleanText(searchMatch?.accountSubjectName, 100),
    mappingSource: cleanText(searchMatch?.mappingSource || searchMatch?.source, 40),
    mappingConfidence: Number(searchMatch?.mappingConfidence || searchMatch?.confidence || 0),
    memoryTemplateId: searchMatch?.source === 'template' ? cleanText(searchMatch.id, 80) : '',
    memoryTemplateKey: cleanText(searchMatch?.key, 120)
  };
  return {
    item,
    priceMode
  };
}

async function resolveInvoiceDraft(identity, input = {}) {
  const textContext = inferTextContext(input);
  const entry = await resolveEntry(identity, input.entryCode);
  const tenantContext = await loadTenantContext(identity);
  const sellerProfile = entry ? entry.seller : tenantContext.sellerProfile;
  const defaults = entry ? entry.defaults : {};
  const businessScenario = normalizeBusinessScenario(
    input.businessScenario || textContext.businessScenario || defaults.businessScenario || sellerProfile.defaultBusinessScenario || 'normal'
  );
  const invoiceMedium = normalizeInvoiceMedium(
    input.invoiceMedium || defaults.invoiceMedium || sellerProfile.defaultInvoiceMedium || 'digital'
  );
  const invoiceKind = normalizeInvoiceKind(
    input.invoiceKind || defaults.invoiceKind || sellerProfile.defaultInvoiceKind || 'normal'
  );
  const taxMethod = cleanText(input.taxMethod || defaults.taxMethod || sellerProfile.taxMethod || '');
  const scenarioFields = normalizeScenarioFields({
    ...getScenarioDefaultFields(businessScenario),
    ...(defaults.scenarioFields || {}),
    ...(input.scenarioFields || {})
  });
  const itemKeyword = cleanText(
    input.itemKeyword
      || input.itemName
      || textContext.itemKeyword
      || getBusinessScenarioConfig(businessScenario).defaultItemName,
    160
  );
  const search = await searchInvoiceItems(identity, {
    q: itemKeyword,
    businessScenario,
    entryCode: entry ? entry.entry.code : input.entryCode,
    customerId: entry ? entry.customer.id : input.customerId
  });
  const searchMatch = (search.results || [])[0] || null;
  const policy = resolveTaxPolicy({
    sellerTaxpayerType: sellerProfile.taxpayerType || input.sellerTaxpayerType,
    businessScenario,
    taxMethod,
    itemName: searchMatch?.itemName || itemKeyword,
    invoiceKind,
    date: input.date || new Date(),
    leaseType: input.leaseType || scenarioFields.leaseType,
    sellerIndustry: sellerProfile.industry,
    taxRegion: sellerProfile.taxRegion || sellerProfile.address,
    policyRules: tenantContext.taxPolicyRules
  });
  const { item, priceMode } = buildDraftItem({
    ...input,
    amount: input.amount || textContext.amount,
    itemKeyword
  }, businessScenario, policy, searchMatch);
  const lockedItems = applyTaxPolicyToItems([item], policy);
  const calculation = calculateInvoice(lockedItems, priceMode);
  const buyer = entry
    ? entry.buyer
    : { ...(input.buyer || {}), companyName: cleanText(input.buyer?.companyName || textContext.buyerKeyword, 80) };
  const invoiceType = resolveInvoiceTypeByMode(invoiceMedium, invoiceKind);
  const missingFields = [];
  if (!cleanText(buyer.companyName)) missingFields.push('购买方企业名称');
  if (!cleanText(buyer.taxNumber)) missingFields.push('购买方税号');
  if (!toAmount(input.amount || input.totalAmount || input.unitPrice || textContext.amount)) missingFields.push('开票金额');
  missingScenarioFields(businessScenario, scenarioFields).forEach((field) => {
    missingFields.push(field.label);
  });
  const warnings = [];
  if (!entry) warnings.push('未使用客户入口码，购买方资料需要人工确认。');
  if (policy.requiresIssuerConfirmation) warnings.push(policy.reason);

  return {
    draft: {
      entryCode: entry ? entry.entry.code : cleanText(input.entryCode, 80).toUpperCase(),
      customerId: entry ? entry.customer.id : '',
      invoiceType,
      invoiceMedium,
      invoiceKind,
      businessScenario,
      businessTag: getBusinessScenarioConfig(businessScenario).businessTag || '',
      scenarioFields,
      sellerTaxpayerType: policy.sellerTaxpayerType,
      taxMethod: policy.taxMethod,
      taxPolicyVersion: policy.version,
      taxPolicySource: policy.source,
      taxRateLocked: true,
      buyer,
      seller: sellerProfile,
      items: calculation.items,
      priceMode: calculation.priceMode,
      includeTax: calculation.includeTax,
      totalWithoutTax: calculation.amountWithoutTax,
      totalTax: calculation.taxAmount,
      totalAmount: calculation.amountWithTax,
      totalUppercase: moneyToChinese(calculation.amountWithTax || '0'),
      buyerMeta: entry
        ? {
          headerType: 'company',
          verified: true,
          selectedCompanyId: entry.customer.id,
          sourceLabel: '客户固定入口码',
          matchStatus: `已锁定客户档案：${entry.customer.companyName}`,
          verifiedAt: new Date().toISOString()
        }
        : {}
    },
    taxPolicy: policy,
    inputSummary: {
      text: textContext.text,
      buyerKeyword: textContext.buyerKeyword,
      inferredScenario: textContext.businessScenario,
      inferredItemKeyword: textContext.itemKeyword,
      inferredAmount: textContext.amount
    },
    searchMatch: searchMatch
      ? {
        source: searchMatch.source,
        title: searchMatch.title,
        itemName: searchMatch.itemName,
        businessScenario: searchMatch.businessScenario,
        defaultTaxRate: searchMatch.defaultTaxRate,
        taxClassificationCode: searchMatch.taxClassificationCode || '',
        taxClassificationName: searchMatch.taxClassificationName || '',
        accountSubjectCode: searchMatch.accountSubjectCode || '',
        accountSubjectName: searchMatch.accountSubjectName || '',
        confidence: searchMatch.confidence || 0
      }
      : null,
    missingFields,
    warnings,
    requiresIssuerConfirmation: policy.requiresIssuerConfirmation,
    canSubmit: missingFields.length === 0 && !policy.requiresIssuerConfirmation
  };
}

module.exports = {
  resolveInvoiceDraft
};
