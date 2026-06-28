const apiConfig = require('../config/api');
const authService = require('./auth-service');
const request = require('./request');

function createInvoiceRequest(preview, warnings = [], attachmentIds = []) {
  return request({
    path: '/v1/invoice-requests',
    method: 'POST',
    data: {
      invoiceType: preview.invoiceType,
      entryCode: preview.entryCode,
      customerId: preview.customerId,
      invoiceMedium: preview.invoiceMedium,
      invoiceKind: preview.invoiceKind,
      businessScenario: preview.businessScenario,
      scenarioFields: preview.scenarioFields,
      sellerTaxpayerType: preview.sellerTaxpayerType,
      taxMethod: preview.taxMethod,
      taxPolicyVersion: preview.taxPolicyVersion,
      taxPolicySource: preview.taxPolicySource,
      taxRateLocked: preview.taxRateLocked,
      taxRateOverrideReason: preview.taxRateOverrideReason,
      includeTax: preview.includeTax !== false,
      priceMode: preview.priceMode,
      businessTag: preview.businessTag,
      buyer: preview.buyer,
      seller: preview.seller,
      items: preview.items,
      totalWithoutTax: preview.totalWithoutTax,
      totalTax: preview.totalTax,
      totalAmount: preview.totalAmount,
      totalUppercase: preview.totalUppercase,
      remark: preview.buyer && preview.buyer.remark,
      special: preview.special,
      transport: preview.transport,
      adjustment: preview.adjustment,
      evidenceChecklist: preview.evidenceChecklist,
      riskPrompts: preview.riskPrompts,
      warnings,
      sourceChannel: preview.sourceChannel || 'manual',
      menuSelections: preview.menuSelections || [],
      buyerMeta: preview.buyerMeta || {},
      submissionChecks: preview.submissionChecks || [],
      submissionSummary: preview.submissionSummary || {},
      attachmentIds
    }
  });
}

function listInvoiceRequests() {
  return request({
    path: '/v1/invoice-requests',
    method: 'GET'
  });
}

function getTaxStandards() {
  return request({
    path: '/v1/tax-standards',
    method: 'GET'
  });
}

function getInvoiceSchema(input = {}) {
  const query = Object.entries({
    invoiceType: input.invoiceType || '',
    businessScenario: input.businessScenario || ''
  })
    .filter(([, value]) => value)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  return request({
    path: `/v1/invoice-schema${query ? `?${query}` : ''}`,
    method: 'GET'
  });
}

function previewDiscountAdjustment(payload) {
  return request({
    path: '/v1/invoice-adjustments/discount-preview',
    method: 'POST',
    data: payload
  });
}

function listInvoiceRequestFiles(requestId) {
  return request({
    path: `/v1/invoice-requests/${encodeURIComponent(requestId)}/files`,
    method: 'GET'
  });
}

function supplementInvoiceRequest(requestId, payload) {
  return request({
    path: `/v1/invoice-requests/${encodeURIComponent(requestId)}/supplement`,
    method: 'PATCH',
    data: payload
  });
}

function resubmitInvoiceRequest(requestId, payload) {
  return request({
    path: `/v1/invoice-requests/${encodeURIComponent(requestId)}/resubmit`,
    method: 'POST',
    data: payload
  });
}

async function downloadInvoiceFile(fileId) {
  const session = await authService.ensureSession();
  return new Promise((resolve, reject) => {
    wx.downloadFile({
      url: apiConfig.buildUrl(`/v1/invoice-files/${encodeURIComponent(fileId)}/download`),
      header: {
        Authorization: `Bearer ${session.token}`
      },
      success(response) {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`发票文件下载失败（HTTP_${response.statusCode}）：请稍后重试或联系开票员重新上传。`));
          return;
        }
        resolve(response.tempFilePath);
      },
      fail(error) {
        reject(new Error(`发票文件下载失败：${error.errMsg || '请确认后端已启动并稍后重试。'}`));
      }
    });
  });
}

module.exports = {
  createInvoiceRequest,
  downloadInvoiceFile,
  getInvoiceSchema,
  getTaxStandards,
  listInvoiceRequestFiles,
  listInvoiceRequests,
  previewDiscountAdjustment,
  resubmitInvoiceRequest,
  supplementInvoiceRequest
};
