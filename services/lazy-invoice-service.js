const request = require('./request');

function adaptResolvedDraft(result = {}) {
  const draft = result.draft || {};
  const firstItem = (draft.items || [])[0] || {};
  const buyer = draft.buyer || {};
  return {
    ...result,
    confidence: result.searchMatch ? result.searchMatch.confidence : 0.7,
    extracted: {
      buyerKeyword: buyer.companyName || '',
      invoiceType: draft.invoiceType || '',
      itemName: firstItem.name || '',
      amount: draft.totalAmount || firstItem.amountWithTax || '',
      taxRate: firstItem.taxRate || ''
    },
    draft: {
      ...draft,
      form: {
        invoiceType: draft.invoiceType || '',
        invoiceMedium: draft.invoiceMedium || '',
        invoiceKind: draft.invoiceKind || '',
        businessScenario: draft.businessScenario || 'normal',
        scenarioFields: draft.scenarioFields || {},
        entryCode: draft.entryCode || '',
        customerId: draft.customerId || '',
        companyName: buyer.companyName || '',
        taxNumber: buyer.taxNumber || '',
        address: buyer.address || '',
        phone: buyer.phone || '',
        bankName: buyer.bankName || '',
        bankAccount: buyer.bankAccount || '',
        includeTax: draft.includeTax !== false,
        priceMode: draft.priceMode || 'tax_included',
        taxRate: firstItem.taxRate || '',
        taxMethod: draft.taxMethod || '',
        taxPolicyVersion: draft.taxPolicyVersion || '',
        taxPolicySource: draft.taxPolicySource || '',
        taxRateLocked: draft.taxRateLocked !== false,
        businessTag: draft.businessTag || '',
        remark: draft.remark || ''
      },
      items: draft.items || []
    },
    tips: [
      ...(result.warnings || []),
      result.searchMatch ? `已匹配：${result.searchMatch.title || result.searchMatch.itemName}` : '未匹配项目库，请会计确认'
    ].filter(Boolean)
  };
}

async function parseDraft(text, context = {}) {
  const result = await request({
    path: '/v1/invoice-drafts/resolve',
    method: 'POST',
    data: { ...context, text }
  });
  return adaptResolvedDraft(result);
}

function parseLegacyDraft(text) {
  return request({
    path: '/v1/lazy-invoice/draft',
    method: 'POST',
    data: { text }
  });
}

module.exports = {
  parseDraft,
  parseLegacyDraft
};
