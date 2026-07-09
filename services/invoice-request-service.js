const apiConfig = require('../config/api');
const authService = require('./auth-service');
const request = require('./request');
const { createIdempotencyKey } = require('../utils/idempotency-key');

function createInvoiceRequest(preview, warnings = [], attachmentIds = [], idempotencyKey = '') {
  const data = buildRequestPayload(preview, warnings, attachmentIds);
  return request({
    path: '/v1/invoice-requests',
    method: 'POST',
    data,
    header: {
      'Idempotency-Key': idempotencyKey || createIdempotencyKey('invoice')
    }
  });
}

function buildRequestPayload(preview, warnings = [], attachmentIds = []) {
  return {
    entryToken: preview.entryToken,
    entryMode: preview.entryMode,
    invoiceType: preview.invoiceType,
    entryCode: preview.entryCode,
    customerId: preview.customerId,
    invoiceMedium: preview.invoiceMedium,
    invoiceKind: preview.invoiceKind,
    businessScenario: preview.businessScenario,
    scenarioFields: preview.scenarioFields,
    recipientEmail: preview.recipientEmail,
    recipientPhone: preview.recipientPhone,
    sourceScene: preview.sourceScene,
    taxPolicyVersion: preview.taxPolicyVersion,
    taxPolicySource: preview.taxPolicySource,
    taxRateLocked: preview.taxRateLocked,
    taxRateOverrideReason: preview.taxRateOverrideReason,
    includeTax: preview.includeTax !== false,
    priceMode: preview.priceMode,
    businessTag: preview.businessTag,
    buyer: preview.buyer,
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
    responsibilitySummary: preview.responsibilitySummary || preview.submissionSummary || {},
    attachmentIds
  };
}

function buildEditRequestPayload(preview, attachmentIds = []) {
  const buyer = preview.buyer || {};
  const payload = {
    buyer: {
      companyName: buyer.companyName || '',
      taxNumber: buyer.taxNumber || '',
      address: buyer.address || '',
      phone: buyer.phone || '',
      bankName: buyer.bankName || '',
      bankAccount: buyer.bankAccount || '',
      headerType: buyer.headerType || 'company'
    },
    items: (preview.items || []).map((item) => ({
      name: item.name || '',
      specification: item.specification || '',
      unit: item.unit || '',
      quantity: item.quantity,
      unitPrice: item.unitPrice
    })),
    businessScenario: preview.businessScenario || 'normal',
    scenarioFields: preview.scenarioFields || {},
    recipientEmail: preview.recipientEmail || '',
    recipientPhone: preview.recipientPhone || '',
    remark: preview.remark !== undefined ? preview.remark : (buyer.remark || ''),
    special: preview.special || {},
    transport: preview.transport || {},
    attachmentIds
  };

  return payload;
}

function submitEditedInvoiceRequest(requestId, preview, warnings = [], attachmentIds = []) {
  return request({
    path: `/v1/invoice-requests/${encodeURIComponent(requestId)}/resubmit`,
    method: 'POST',
    data: buildEditRequestPayload(preview, attachmentIds)
  });
}

function toQuery(input = {}) {
  const query = Object.entries(input)
    .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  return query ? `?${query}` : '';
}

async function listInvoiceRequests(filters = {}) {
  return request({
    path: `/v1/invoice-requests${toQuery(filters)}`,
    method: 'GET'
  });
}

function listInvoiceRequestsRemote(filters = {}) {
  return request({
    path: `/v1/invoice-requests${toQuery(filters)}`,
    method: 'GET'
  });
}

function createRedLetterRequest(requestId, payload) {
  return request({
    path: `/v1/invoice-requests/${encodeURIComponent(requestId)}/red-letter-request`,
    method: 'POST',
    data: payload,
    header: {
      'Idempotency-Key': createIdempotencyKey('red', { requestId, payload })
    }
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

function withdrawInvoiceRequest(requestId) {
  return request({
    path: `/v1/invoice-requests/${encodeURIComponent(requestId)}/withdraw`,
    method: 'POST'
  });
}

async function downloadInvoiceFile(fileId) {
  const session = await authService.ensureSession();
  if (apiConfig.isOfflineMode() || session.offline) {
    throw new Error(`发票文件下载失败：${apiConfig.getConnectionHint()}`);
  }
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
  buildEditRequestPayload,
  createInvoiceRequest,
  createRedLetterRequest,
  downloadInvoiceFile,
  getInvoiceSchema,
  getTaxStandards,
  listInvoiceRequestsRemote,
  listInvoiceRequestFiles,
  listInvoiceRequests,
  previewDiscountAdjustment,
  resubmitInvoiceRequest,
  submitEditedInvoiceRequest,
  supplementInvoiceRequest,
  withdrawInvoiceRequest
};
