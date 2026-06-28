const { updateBusinessState } = require('./repositories/business-repository');
const { publish } = require('./issuance-events');
const {
  buildStatusMessage,
  createMessageInStore
} = require('./client-message-service');
const { bindAttachmentsToRequestInStore } = require('./attachment-service');
const { buildDuplicateKey } = require('../../utils/invoice-submission-safety');
const { applyTaxMappingsToItems } = require('../../utils/tax-mapping-config');
const {
  applyInvoicePolicy,
  assertInvoicePolicyPassed,
  normalizeMenuSelections
} = require('./invoice-policy-service');
const { getTaxMappingsFromStore } = require('./tax-mapping-service');
const { upsertCustomerTemplateInStore } = require('./invoice-memory-service');
const {
  assertRequestCanIssueInStore,
  evaluateRequestComplianceInStore,
  invalidateComplianceReview
} = require('./compliance-service');
const {
  ALLOWED_STATUSES,
  STATUS_LABELS,
  appendAudit,
  buildRequest,
  createId,
  normalizeBuyerMeta,
  normalizeParty,
  validateRequest
} = require('./invoice-request-shared');

async function createInvoiceRequest(identity, input) {
  validateRequest(input);
  const request = await updateBusinessState((store) => {
    const menuSelections = normalizeMenuSelections(input.menuSelections);
    const inputWithMappings = {
      ...input,
      menuSelections,
      items: applyTaxMappingsToItems(
        input.items || [],
        input.invoiceType,
        getTaxMappingsFromStore(store),
        { menuSelections }
      )
    };
    const created = buildRequest(store, identity, inputWithMappings);
    const policyResult = applyInvoicePolicy(store, created);
    if (!(created.sourceChannel === 'pdf_reverse_sample' && created.special && created.special.pdfReverseImport === true)) {
      assertInvoicePolicyPassed(policyResult);
    }
    created.complianceSnapshot = evaluateRequestComplianceInStore(store, created);
    if (created.complianceSnapshot.blockingCount > 0) {
      const error = new Error('开票合规评估存在阻断项');
      error.statusCode = 400;
      error.code = 'COMPLIANCE_BLOCKED';
      error.details = created.complianceSnapshot.checks.filter((check) => (
        check.status !== 'passed' && check.severity === 'blocking'
      ));
      throw error;
    }
    const duplicate = store.invoiceRequests.find((item) => (
      item.tenantId === created.tenantId
      && ((item.riskControl && item.riskControl.duplicateKey) || buildDuplicateKey(item)) === created.riskControl.duplicateKey
      && item.status !== 'rejected'
    ));
    if (duplicate) {
      const error = new Error(`检测到疑似重复开票申请：${duplicate.requestNo}`);
      error.statusCode = 409;
      error.code = 'INVOICE_DUPLICATE_RISK';
      throw error;
    }
    bindAttachmentsToRequestInStore(store, created, input.attachmentIds);
    store.invoiceRequests.unshift(created);
    store.invoiceRequests = store.invoiceRequests.slice(0, 5000);
    return created;
  });
  publish('invoice-request', { action: 'created', request });
  return request;
}

function createBatchRequestsInStore(store, batch) {
  const seller = store.sellerProfiles[batch.tenantId] || {};
  const created = [];
  batch.tasks.forEach((task) => {
    const existing = store.invoiceRequests.find(
      (item) => item.sourceBatchId === batch.id && item.sourceTaskId === task.id
    );
    if (existing) {
      created.push(existing);
      return;
    }
    const request = buildRequest(
      store,
      { accountId: batch.accountId, tenantId: batch.tenantId },
      {
        invoiceType: task.invoiceType,
        invoiceMedium: task.invoiceMedium,
        invoiceKind: task.invoiceKind,
        businessScenario: task.businessScenario,
        scenarioFields: task.scenarioFields,
        entryCode: task.entryCode,
        customerId: task.customerId,
        sellerTaxpayerType: task.sellerTaxpayerType,
        taxMethod: task.taxMethod,
        includeTax: task.includeTax,
        priceMode: task.priceMode,
        businessTag: task.businessTag,
        buyer: {
          companyName: task.buyerName,
          taxNumber: task.buyerTaxNumber,
          address: task.buyerAddress,
          phone: task.buyerPhone,
          bankName: task.buyerBankName,
          bankAccount: task.buyerBankAccount
        },
        seller,
        items: task.items,
        totalWithoutTax: task.totalWithoutTax,
        totalTax: task.totalTax,
        totalAmount: task.totalAmount,
        totalUppercase: task.totalUppercase,
        remark: task.remark,
        special: task.special,
        transport: task.transport,
        warnings: task.warnings,
        sourceChannel: 'batch',
        menuSelections: task.menuSelections || [],
        buyerMeta: {
          headerType: 'company',
          verified: true,
          selectedCompanyId: task.buyerTaxNumber || task.buyerName,
          sourceLabel: '批量导入人工确认',
          matchStatus: `批量第 ${task.sequence} 张已包含购买方全称和税号`,
          verifiedAt: batch.submittedAt || new Date().toISOString()
        }
      },
      { type: 'batch', batchId: batch.id, taskId: task.id }
    );
    const policyResult = applyInvoicePolicy(store, request);
    assertInvoicePolicyPassed(policyResult);
    request.complianceSnapshot = evaluateRequestComplianceInStore(store, request);
    if (request.complianceSnapshot.blockingCount > 0) {
      const error = new Error(`第 ${task.sequence} 张合规评估存在阻断项`);
      error.statusCode = 400;
      error.code = 'COMPLIANCE_BLOCKED';
      throw error;
    }
    const duplicate = store.invoiceRequests.find((item) => (
      item.tenantId === request.tenantId
      && item.status !== 'rejected'
      && item.id !== request.id
      && ((item.riskControl && item.riskControl.duplicateKey) || buildDuplicateKey(item)) === request.riskControl.duplicateKey
    ));
    if (duplicate) {
      const error = new Error(`第 ${task.sequence} 张疑似重复开票申请：${duplicate.requestNo}`);
      error.statusCode = 409;
      error.code = 'INVOICE_DUPLICATE_RISK';
      throw error;
    }
    store.invoiceRequests.unshift(request);
    created.push(request);
  });
  store.invoiceRequests = store.invoiceRequests.slice(0, 5000);
  return created;
}

async function supplementClientRequest(identity, requestId, input = {}) {
  const updated = await updateBusinessState((store) => {
    const item = store.invoiceRequests.find((entry) => (
      entry.id === requestId
      && entry.tenantId === identity.tenantId
      && entry.accountId === identity.accountId
    ));
    if (!item) throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    if (item.status === 'issued') {
      const error = new Error('已开票申请不能再补资料');
      error.statusCode = 409;
      error.code = 'ISSUER_ALREADY_ISSUED';
      throw error;
    }
    if (input.buyer && typeof input.buyer === 'object') {
      item.buyer = { ...item.buyer, ...normalizeParty({ ...item.buyer, ...input.buyer }) };
      invalidateComplianceReview(item, '客户补充购买方资料');
    }
    if (input.seller && typeof input.seller === 'object') {
      item.seller = { ...item.seller, ...normalizeParty({ ...item.seller, ...input.seller }) };
      invalidateComplianceReview(item, '客户补充销售方资料');
    }
    if (input.buyerMeta && typeof input.buyerMeta === 'object') {
      item.buyerMeta = normalizeBuyerMeta({ ...item.buyerMeta, ...input.buyerMeta });
      invalidateComplianceReview(item, '客户补充购买方校验资料');
    }
    if (input.special && typeof input.special === 'object') {
      item.special = { ...item.special, ...input.special };
      invalidateComplianceReview(item, '客户补充特殊票种资料');
    }
    if (input.transport && typeof input.transport === 'object') {
      item.transport = { ...item.transport, ...input.transport };
      invalidateComplianceReview(item, '客户补充运输资料');
    }
    if (typeof input.remark === 'string') {
      item.remark = input.remark.trim();
      invalidateComplianceReview(item, '客户补充备注');
    }
    if (Array.isArray(input.attachmentIds)) {
      const nextIds = Array.from(new Set([
        ...(item.attachmentIds || []),
        ...input.attachmentIds.map(String)
      ])).slice(0, 50);
      item.attachmentIds = nextIds;
      bindAttachmentsToRequestInStore(store, item, nextIds);
      invalidateComplianceReview(item, '客户补充附件');
    }
    item.status = 'needs_customer_info';
    item.statusLabel = STATUS_LABELS.needs_customer_info;
    item.updatedAt = new Date().toISOString();
    appendAudit(item, 'client_supplemented', identity.accountId, '客户补充开票资料');
    return item;
  });
  publish('invoice-request', { action: 'updated', request: updated });
  return updated;
}

async function resubmitClientRequest(identity, requestId, input = {}) {
  const updated = await updateBusinessState((store) => {
    const item = store.invoiceRequests.find((entry) => (
      entry.id === requestId
      && entry.tenantId === identity.tenantId
      && entry.accountId === identity.accountId
    ));
    if (!item) throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    if (item.status === 'issued') {
      const error = new Error('已开票申请不能重复提交');
      error.statusCode = 409;
      error.code = 'ISSUER_ALREADY_ISSUED';
      throw error;
    }
    if (input.buyer || input.seller || input.buyerMeta || input.special || input.transport || input.attachmentIds) {
      if (input.buyer && typeof input.buyer === 'object') {
        item.buyer = { ...item.buyer, ...normalizeParty({ ...item.buyer, ...input.buyer }) };
        invalidateComplianceReview(item, '客户重提购买方资料');
      }
      if (input.seller && typeof input.seller === 'object') {
        item.seller = { ...item.seller, ...normalizeParty({ ...item.seller, ...input.seller }) };
        invalidateComplianceReview(item, '客户重提销售方资料');
      }
      if (input.buyerMeta && typeof input.buyerMeta === 'object') {
        item.buyerMeta = normalizeBuyerMeta({ ...item.buyerMeta, ...input.buyerMeta });
        invalidateComplianceReview(item, '客户重提购买方校验资料');
      }
      if (input.special && typeof input.special === 'object') {
        item.special = { ...item.special, ...input.special };
        invalidateComplianceReview(item, '客户重提特殊票种资料');
      }
      if (input.transport && typeof input.transport === 'object') {
        item.transport = { ...item.transport, ...input.transport };
        invalidateComplianceReview(item, '客户重提运输资料');
      }
      if (Array.isArray(input.attachmentIds)) {
        item.attachmentIds = Array.from(new Set([
          ...(item.attachmentIds || []),
          ...input.attachmentIds.map(String)
        ])).slice(0, 50);
        bindAttachmentsToRequestInStore(store, item, item.attachmentIds);
        invalidateComplianceReview(item, '客户重提附件');
      }
    }
    const policyResult = applyInvoicePolicy(store, item);
    assertInvoicePolicyPassed(policyResult);
    item.status = 'pending';
    item.statusLabel = STATUS_LABELS.pending;
    item.rejectionReason = '';
    item.issueFailureReason = '';
    item.manualActionRequired = '';
    item.updatedAt = new Date().toISOString();
    appendAudit(item, 'client_resubmitted', identity.accountId, '客户补资料后重新提交');
    return item;
  });
  publish('invoice-request', { action: 'updated', request: updated });
  return updated;
}

async function updateIssuerRequest(requestId, input, identity = {}) {
  let statusMessage = null;
  const request = await updateBusinessState((store) => {
    const item = store.invoiceRequests.find((entry) => entry.id === requestId);
    if (!item || (!identity.allTenants && identity.tenantId && item.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    }
    const operator = String(input.operator || '').trim();
    if (!operator) throw Object.assign(new Error('请输入开票员姓名'), { statusCode: 400 });
    const status = String(input.status || item.status);
    if (!ALLOWED_STATUSES.includes(status)) {
      throw Object.assign(new Error('不支持的申请状态'), { statusCode: 400 });
    }
    if (item.claimedBy && input.action === 'claim' && item.claimedBy !== operator) {
      throw Object.assign(new Error(`任务已被 ${item.claimedBy} 认领`), { statusCode: 409 });
    }
    if (input.action === 'claim') {
      item.claimedBy = operator;
      item.claimedAt = item.claimedAt || new Date().toISOString();
    }
    if (status === 'rejected' && !String(input.rejectionReason || '').trim()) {
      throw Object.assign(new Error('退回时必须填写原因'), { statusCode: 400 });
    }
    if (status === 'issued') {
      if (!String(input.formalInvoiceNumber || '').trim()) {
        throw Object.assign(new Error('标记已开票前必须填写正式发票号码'), { statusCode: 400 });
      }
      const formalInvoiceFileId = String(input.formalInvoiceFileId || '').trim();
      const formalInvoiceUrl = String(input.formalInvoiceUrl || '').trim();
      if (!formalInvoiceUrl && !formalInvoiceFileId) {
        throw Object.assign(new Error('标记已开票前必须填写正式发票文件地址或上传正式发票文件'), { statusCode: 400 });
      }
      if (formalInvoiceFileId) {
        const file = (store.invoiceFiles || []).find((entry) => (
          entry.id === formalInvoiceFileId && entry.invoiceRequestId === item.id
        ));
        if (!file) throw Object.assign(new Error('正式发票文件不存在'), { statusCode: 404 });
      }
    }
    if (status === 'issue_failed' && !String(input.issueFailureReason || '').trim()) {
      throw Object.assign(new Error('标记开票失败时必须填写失败原因'), { statusCode: 400 });
    }
    const previousStatus = item.status;
    if (status === 'ready_to_issue' || status === 'issuing' || status === 'issued') {
      assertRequestCanIssueInStore(store, item);
    }
    item.status = status;
    item.statusLabel = STATUS_LABELS[status];
    item.rejectionReason = String(input.rejectionReason || item.rejectionReason || '').trim();
    item.issueFailureReason = String(input.issueFailureReason || item.issueFailureReason || '').trim();
    item.manualActionRequired = String(input.manualActionRequired || item.manualActionRequired || '').trim();
    item.formalInvoiceNumber = String(input.formalInvoiceNumber || item.formalInvoiceNumber || '').trim();
    item.formalInvoiceUrl = String(input.formalInvoiceUrl || item.formalInvoiceUrl || '').trim();
    if (input.formalInvoiceFileId) {
      item.formalInvoiceFileIds = Array.from(new Set([
        ...(item.formalInvoiceFileIds || []),
        String(input.formalInvoiceFileId)
      ]));
      if (!item.formalInvoiceUrl) {
        item.formalInvoiceUrl = `/v1/invoice-files/${encodeURIComponent(String(input.formalInvoiceFileId))}/download`;
      }
    }
    item.updatedAt = new Date().toISOString();
    if (previousStatus !== status && !['ready_to_issue', 'issuing', 'issued'].includes(status)) {
      invalidateComplianceReview(item, '开票申请状态回退');
    }
    appendAudit(item, input.action || 'status_changed', operator, input.detail || STATUS_LABELS[status]);
    if (status === 'ready_to_issue' || status === 'issuing' || status === 'issued') {
      upsertCustomerTemplateInStore(store, item, operator);
    }
    const messageInput = buildStatusMessage(item, previousStatus, operator);
    if (messageInput) statusMessage = createMessageInStore(store, item, messageInput);
    return item;
  });
  publish('invoice-request', { action: 'updated', request });
  if (statusMessage) publish('client-message', { action: 'created', message: statusMessage });
  return request;
}


module.exports = {
  createBatchRequestsInStore,
  createInvoiceRequest,
  resubmitClientRequest,
  supplementClientRequest,
  updateIssuerRequest
};
