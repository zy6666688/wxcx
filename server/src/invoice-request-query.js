const { readBusinessState } = require('./repositories/business-repository');
const { listRequestMessages } = require('./client-message-service');
const {
  listInvoiceFilesForRequest,
  listRequestAttachments
} = require('./attachment-service');
const {
  getScenarioFieldDefinitions,
  missingScenarioFields
} = require('../../utils/business-scenario-config');
const {
  decorateClientRequest,
  findRequestCustomer,
  requestCustomerSnapshot
} = require('./invoice-request-shared');

async function listClientRequests(identity) {
  const store = await readBusinessState();
  return store.invoiceRequests
    .filter((item) => item.tenantId === identity.tenantId)
    .map(decorateClientRequest);
}

async function listIssuerRequests(filters = {}) {
  const store = await readBusinessState();
  const identity = filters.identity || {};
  return store.invoiceRequests.filter((item) => {
    if (identity && !identity.allTenants && identity.tenantId && item.tenantId !== identity.tenantId) return false;
    if (filters.status && item.status !== filters.status) return false;
    const keyword = String(filters.keyword || '').trim().toLowerCase();
    if (keyword) {
      const haystack = [
        item.requestNo,
        item.buyer?.companyName,
        item.buyer?.taxNumber,
        item.seller?.companyName
      ].join(' ').toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });
}

async function getIssuerRequest(requestId, identity = {}) {
  const store = await readBusinessState();
  const request = store.invoiceRequests.find((item) => item.id === requestId);
  if (!request || (!identity.allTenants && identity.tenantId && request.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  }
  const automationContext = buildAutomationContext(request);
  const customerProfile = requestCustomerSnapshot(findRequestCustomer(store, request), request);
  return {
    ...request,
    customerProfile,
    memoryMatch: automationContext.memoryMatch,
    searchMatch: automationContext.searchMatch,
    riskSummary: automationContext.riskSummary,
    scenarioFieldDetails: automationContext.scenarioFieldDetails,
    missingFields: automationContext.missingFields,
    issuerChecklist: automationContext.issuerChecklist,
    clientMessages: await listRequestMessages(requestId),
    attachments: await listRequestAttachments(requestId),
    invoiceFiles: await listInvoiceFilesForRequest(
      identity.allTenants ? identity : { ...identity, tenantId: request.tenantId },
      requestId
    )
  };
}

function buildAutomationContext(request) {
  const scenarioFields = request.scenarioFields || {};
  const scenarioFieldDetails = getScenarioFieldDefinitions(request.businessScenario)
    .map((field) => ({
      key: field.key,
      label: field.label,
      required: Boolean(field.required),
      value: String(scenarioFields[field.key] || '').trim(),
      missing: field.required && !String(scenarioFields[field.key] || '').trim()
    }));
  const missingFields = [
    ...missingScenarioFields(request.businessScenario, scenarioFields)
      .map((field) => ({ key: field.key, label: field.label, source: 'businessScenario' })),
    ...(request.submissionChecks || [])
      .filter((check) => check.status === 'blocked')
      .map((check) => ({ key: check.key, label: check.title, detail: check.detail, source: 'submissionCheck' }))
  ];
  const item = (request.items || [])[0] || {};
  const policySources = Array.isArray(request.taxPolicySource)
    ? request.taxPolicySource
    : String(request.taxPolicySource || '').split(',').map((source) => source.trim()).filter(Boolean);
  return {
    memoryMatch: {
      sourceChannel: request.sourceChannel || '',
      usedHistory: request.sourceChannel === 'history_memory',
      usedTemplate: Boolean(item.memoryTemplateId || item.memoryTemplateKey),
      templateId: item.memoryTemplateId || '',
      templateKey: item.memoryTemplateKey || ''
    },
    searchMatch: {
      itemName: item.name || '',
      mappingSource: item.mappingSource || '',
      mappingConfidence: item.mappingConfidence || 0,
      taxClassificationCode: item.taxClassificationCode || '',
      taxClassificationName: item.taxClassificationName || '',
      accountSubjectCode: item.accountSubjectCode || '',
      accountSubjectName: item.accountSubjectName || ''
    },
    riskSummary: {
      taxRateLocked: request.taxRateLocked !== false,
      taxRate: item.taxRate || '',
      taxPolicyVersion: request.taxPolicyVersion || '',
      taxPolicySource: policySources,
      requiresIssuerConfirmation: (request.policyChecks || []).some((check) => check.status === 'warning')
        || missingFields.length > 0,
      notes: (request.policyChecks || []).map((check) => check.detail || check.title).filter(Boolean)
    },
    scenarioFieldDetails,
    missingFields,
    issuerChecklist: [
      '核对购买方全称和税号',
      '核对业务场景必填资料',
      '核对锁定税率和政策来源',
      '核对税收分类编码和会计科目',
      '核对附件后再进入自动化开票'
    ]
  };
}


module.exports = {
  buildAutomationContext,
  getIssuerRequest,
  listClientRequests,
  listIssuerRequests
};
