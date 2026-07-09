const { compileAutomationFields } = require('./automation-field-compiler');
const {
  buildAutomationContext,
  getIssuerRequest
} = require('./invoice-request-query');
const { updateIssuerRequest } = require('./invoice-request-builder');
const { publicTaxPortalLogin } = require('./tax-portal-secret-service');
const { assertRealIssuanceAllowed } = require('./product-mode');

async function getIssuerAutomationPayload(requestId, identity = {}) {
  assertRealIssuanceAllowed();
  const request = await getIssuerRequest(requestId, identity);
  assertRealIssuanceAllowed(request);
  const automationContext = buildAutomationContext(request);
  const payload = {
      id: request.id,
      requestNo: request.requestNo,
      invoiceType: request.invoiceType,
      invoiceMedium: request.invoiceMedium,
      invoiceKind: request.invoiceKind,
      status: request.status,
      statusLabel: request.statusLabel,
      source: request.source,
      sourceChannel: request.sourceChannel,
      sourceBatchId: request.sourceBatchId,
      sourceTaskId: request.sourceTaskId,
      batchSequence: request.batchSequence,
      entryCode: request.entryCode,
      customerId: request.customerId,
      businessScenario: request.businessScenario,
      scenarioFields: request.scenarioFields || {},
      transport: request.transport || {},
      special: request.special || {},
      adjustment: request.adjustment || null,
      businessTag: request.businessTag || '',
      sellerTaxpayerType: request.sellerTaxpayerType,
      taxMethod: request.taxMethod,
      taxPolicyVersion: request.taxPolicyVersion,
      taxPolicySource: request.taxPolicySource,
      taxRateLocked: request.taxRateLocked,
      priceMode: request.priceMode,
      customer: request.customerProfile || {
        id: request.customerId || '',
        entryCode: request.entryCode || ''
      },
      buyer: request.buyer,
      buyerMeta: request.buyerMeta || {},
      seller: request.seller,
      taxPortalLogin: publicTaxPortalLogin(request.taxPortalLogin || {}),
      items: request.items,
      menuSelections: request.menuSelections || [],
      totals: {
        amountWithoutTax: request.totalWithoutTax,
        taxAmount: request.totalTax,
        amountWithTax: request.totalAmount,
        uppercase: request.totalUppercase
      },
      remark: request.remark || '',
      attachments: request.attachments || [],
      evidenceChecklist: request.evidenceChecklist || [],
      riskPrompts: request.riskPrompts || [],
      submissionChecks: request.submissionChecks || [],
      policyChecks: request.policyChecks || [],
      memoryMatch: automationContext.memoryMatch,
      searchMatch: automationContext.searchMatch,
      riskSummary: automationContext.riskSummary,
      scenarioFieldDetails: automationContext.scenarioFieldDetails,
      missingFields: automationContext.missingFields,
      issuerChecklist: automationContext.issuerChecklist
  };
  payload.automationFields = compileAutomationFields(payload);
  return { payload };
}

async function applyIssuerAutomationResult(requestId, input = {}, identity = {}) {
  assertRealIssuanceAllowed();
  const status = String(input.status || '').trim();
  const operator = input.operator || identity.displayName || identity.accountId || 'automation';
  if (status === 'issued' || input.success === true) {
    return {
      request: await updateIssuerRequest(requestId, {
        operator,
        status: 'issued',
        action: 'automation_issued',
        formalInvoiceNumber: input.formalInvoiceNumber,
        formalInvoiceUrl: input.formalInvoiceUrl,
        formalInvoiceFileId: input.formalInvoiceFileId,
        detail: '自动化开票程序回写已开票'
      }, identity)
    };
  }
  return {
    request: await updateIssuerRequest(requestId, {
      operator,
      status: 'issue_failed',
      action: 'automation_failed',
      issueFailureReason: input.issueFailureReason || input.errorMessage || '自动化开票失败',
      manualActionRequired: input.manualActionRequired || '请开票员人工核对后重试',
      detail: '自动化开票程序回写失败'
    }, identity)
  };
}


module.exports = {
  applyIssuerAutomationResult,
  getIssuerAutomationPayload
};
