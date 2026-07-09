const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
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
const { getSampleTemplate } = require('../../utils/invoice-sample-template-config');
const { stableHash } = require('./invoice-capability-service');
const { resolveSampleTemplateRef } = require('./sample-template-service');
const config = require('./config');
const { isSampleOnly } = require('./product-mode');

const SAMPLE_ASSET_ROOT = path.resolve(__dirname, '..', 'public');

const EXECUTION_COPY = {
  waiting_owner_approval: ['等待老板授权', '本次自动开票正在等待企业负责人授权。'],
  approved: ['等待终端', '授权已完成，正在等待安全终端处理。'],
  vm_assigned: ['终端已领取', '安全终端已领取任务，正在准备税局登录。'],
  waiting_tax_auth: ['税局验证中', '请企业负责人在受控终端完成扫码、人脸或短信验证。'],
  creating_confirmation: ['红字确认单处理中', '正在税局创建红字发票信息确认单。'],
  waiting_counterparty: ['等待对方确认', '红字确认单已创建，正在等待对方确认。'],
  confirmed: ['红字确认完成', '红字确认流程已完成，正在等待后续开具。'],
  filling: ['资料录入中', '终端正在录入并核对开票资料。'],
  precheck_completed: ['预检完成', '税局提交前录入和核对已完成，当前没有正式提交。'],
  precheck_waiting_confirm: ['等待最终确认', '提交前核对已完成，正在等待开票员最终确认。'],
  submitting: ['税局提交中', '税局正在处理，请勿重复提交。'],
  result_unknown: ['税局结果核对中', '税局结果暂时无法确认，正在人工对账。'],
  manual_required: ['等待人工处理', '自动处理已停止，财务人员正在处理。'],
  owner_rejected: ['本次授权已拒绝', '企业负责人未授权本次自动处理。'],
  issued: ['已开票', '正式发票已开具。']
};

function executionSummary(job) {
  if (!job) return null;
  const copy = EXECUTION_COPY[job.status];
  return copy ? { status: job.status, label: copy[0], customerMessage: copy[1], updatedAt: job.updatedAt || '' } : null;
}

function isSampleOnlyResponse(request = {}) {
  return isSampleOnly()
    || request.productMode === 'sample_only'
    || request.sampleSnapshot?.productMode === 'sample_only';
}

function sanitizeInvoiceResponse(request = {}) {
  if (!isSampleOnlyResponse(request)) return request;
  const needsSupplement = ['rejected', 'needs_customer_info'].includes(request.status);
  return {
    ...request,
    formalInvoiceNumber: '',
    formalInvoiceUrl: '',
    formalInvoiceFileId: '',
    formalInvoiceFileIds: [],
    invoiceFiles: [],
    executionSummary: null,
    canDownloadInvoice: false,
    postIssueActionRequired: '',
    nextAction: needsSupplement ? 'supplement' : 'view_sample',
    nextActionLabel: needsSupplement ? '补充样票资料' : '查看样票',
    nextActionDetail: needsSupplement
      ? '请按提示补充样票资料，保存后会生成新版本。'
      : '当前为样票版，可查看样票和修订记录，不会生成正式发票。'
  };
}

function resolveSampleTemplateImageUrl(template = {}, runtime = config) {
  const imagePath = String(template.imagePath || '').trim();
  const configuredBase = String(runtime.publicBaseUrl || '').trim().replace(/\/+$/, '');
  if (runtime.productMode === 'sample_only') {
    return configuredBase && imagePath
      ? `${configuredBase}${imagePath.startsWith('/') ? '' : '/'}${imagePath}`
      : imagePath;
  }
  if (configuredBase && imagePath) return `${configuredBase}${imagePath.startsWith('/') ? '' : '/'}${imagePath}`;
  if (['production', 'staging'].includes(runtime.nodeEnv)) return imagePath;
  return String(template.imageUrl || imagePath).trim();
}

function resolveSampleAssetPath(imagePath = '') {
  const relativePath = String(imagePath || '').trim().replace(/^[/\\]+/, '');
  if (!relativePath) return null;
  const filePath = path.resolve(SAMPLE_ASSET_ROOT, relativePath);
  const rootPrefix = `${SAMPLE_ASSET_ROOT}${path.sep}`.toLowerCase();
  return filePath.toLowerCase().startsWith(rootPrefix) ? filePath : null;
}

function currentSampleImageContract(imagePath = '') {
  const filePath = resolveSampleAssetPath(imagePath);
  try {
    const exists = Boolean(filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile());
    return {
      imageSha256: exists
        ? crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
        : '',
      imageMissingKey: exists ? '' : `missing:${String(imagePath || '')}`
    };
  } catch (_) {
    return { imageSha256: '', imageMissingKey: `missing:${String(imagePath || '')}` };
  }
}

function readFrozenFieldValue(preview, fieldPath = '') {
  const parts = String(fieldPath).split('.');
  if (parts[0] === 'form') {
    if (parts[1] === 'special') return preview.special?.[parts[2]] || '';
    if (parts[1] === 'scenarioFields') return preview.scenarioFields?.[parts[2]] || '';
    if (parts[1] === 'invoiceName') return preview.invoiceType || '';
    if (parts[1] === 'invoiceNumber') return preview.isFormal === true ? (preview.formalInvoiceNumber || '') : '不可用';
    if (parts[1] === 'invoiceDate') return preview.invoiceDate || (preview.createdAt ? String(preview.createdAt).slice(0, 10) : '');
    if (parts[1] === 'companyName') return preview.buyer?.companyName || '';
    if (parts[1] === 'taxNumber') return preview.buyer?.taxNumber || '';
    if (parts[1] === 'address') return preview.buyer?.address || '';
    if (parts[1] === 'phone') return preview.buyer?.phone || '';
    if (parts[1] === 'bankName') return preview.buyer?.bankName || '';
    if (parts[1] === 'bankAccount') return preview.buyer?.bankAccount || '';
    if (parts[1] === 'remark') return preview.remark || preview.buyer?.remark || '';
    if (parts[1] === 'drawer') return preview.drawer || preview.seller?.drawer || '';
    return preview[parts[1]] || '';
  }
  if (parts[0] === 'seller') {
    const seller = preview.seller || {};
    if (parts[1] === 'addressPhone') return [seller.address, seller.phone].filter(Boolean).join(' ');
    if (parts[1] === 'bankAccount') return [seller.bankName, seller.bankAccount].filter(Boolean).join(' ');
    return seller[parts[1]] || '';
  }
  if (parts[0] === 'items') return (preview.items || [])[Number(parts[1])]?.[parts[2]] || '';
  if (parts[0] === 'totals') {
    const aliases = {
      amountWithoutTax: 'totalWithoutTax',
      taxAmount: 'totalTax',
      amountWithTax: 'totalAmount',
      uppercaseAmount: 'totalUppercase'
    };
    return preview[aliases[parts[1]] || parts[1]] || '';
  }
  if (parts[0] === 'transport') return preview.transport?.[parts[1]] || '';
  return '';
}

function buildFrozenRemark(preview, metadata) {
  const base = String(preview.remark || preview.buyer?.remark || '').trim();
  if (!metadata?.scenarioLabel) return base;
  const parts = [`业务场景：${metadata.scenarioLabel}`];
  (metadata.fields || []).forEach(({ fieldPath, label }) => {
    const value = String(readFrozenFieldValue(preview, fieldPath) || '').trim();
    if (value) parts.push(`${label}：${value}`);
  });
  if (base) parts.push(`补充备注：${base}`);
  return parts.join('；');
}

function frozenLayoutPercent(field = {}, page = {}) {
  if (field.layoutPercent && Object.keys(field.layoutPercent).length) return { ...field.layoutPercent };
  const width = Number(page.width || 0);
  const height = Number(page.height || 0);
  if (!width || !height) return {};
  return {
    x: (Number(field.x || 0) / width) * 100,
    y: (Number(field.y || 0) / height) * 100,
    w: (Number(field.w || 0) / width) * 100,
    h: (Number(field.h || 0) / height) * 100
  };
}

function buildFrozenSampleTemplate(preview, contract = {}) {
  const remarkValue = buildFrozenRemark(preview, contract.remarkMetadata);
  const aliasedValueSources = {};
  Object.entries(contract.fieldAliases || {}).forEach(([sourcePath, targetPath]) => {
    if (targetPath !== 'form.remark' && !aliasedValueSources[targetPath]) {
      aliasedValueSources[targetPath] = sourcePath;
    }
  });
  const frozenFieldValue = (fieldPath) => {
    if (fieldPath === 'form.remark') return remarkValue;
    if (Object.prototype.hasOwnProperty.call(contract.fixedValues || {}, fieldPath)) {
      return contract.fixedValues[fieldPath];
    }
    const sourcePath = contract.valueSources?.[fieldPath] || aliasedValueSources[fieldPath] || '';
    const projected = sourcePath ? readFrozenFieldValue(preview, sourcePath) : '';
    return projected !== undefined && projected !== null && String(projected).trim() !== ''
      ? projected
      : readFrozenFieldValue(preview, fieldPath);
  };
  const sampleTemplate = {
    ...contract,
    page: { ...(contract.page || {}) },
    backgroundReasons: [...(contract.backgroundReasons || [])],
    fieldAliases: { ...(contract.fieldAliases || {}) },
    fixedValues: { ...(contract.fixedValues || {}) },
    valueSources: { ...(contract.valueSources || {}) },
    remarkMetadata: contract.remarkMetadata ? {
      scenarioLabel: contract.remarkMetadata.scenarioLabel || '',
      fields: (contract.remarkMetadata.fields || []).map((field) => ({ ...field }))
    } : null,
    fields: (contract.fields || []).map((field) => ({
      ...field,
      layoutPercent: frozenLayoutPercent(field, contract.page),
      value: frozenFieldValue(field.fieldPath)
    }))
  };
  return { ...sampleTemplate, imageUrl: resolveSampleTemplateImageUrl(sampleTemplate) };
}

function staleSamplePreview(preview, reason) {
  return {
    ...preview,
    sampleTemplate: null,
    sampleTemplateStatus: 'stale',
    sampleTemplateStale: true,
    sampleTemplateStaleReason: reason,
    sampleTemplateStaleMessage: '样票模板或证据已变化，请重新保存生成新版本。'
  };
}

function frozenEvidenceValue(snapshot = {}) {
  if (Object.hasOwn(snapshot, 'evidenceBundleSha256')) return snapshot.evidenceBundleSha256 || '';
  if (Object.hasOwn(snapshot.sampleTemplateRef || {}, 'evidenceBundleSha256')) {
    return snapshot.sampleTemplateRef.evidenceBundleSha256 || '';
  }
  if (Object.hasOwn(snapshot.template || {}, 'evidenceBundleSha256')) {
    return snapshot.template.evidenceBundleSha256 || '';
  }
  return null;
}

function buildSamplePreview(request = {}) {
  const snapshot = request.sampleSnapshot;
  if (!snapshot) return null;
  const buyer = { ...(snapshot.buyer || {}) };
  const seller = { ...(snapshot.seller || {}) };
  const sellerVerification = snapshot.sellerVerification || request.sellerVerification || {};
  const preview = {
    invoiceType: snapshot.invoiceType || request.invoiceType || '',
    invoiceMedium: snapshot.invoiceMedium || request.invoiceMedium || '',
    invoiceKind: snapshot.invoiceKind || request.invoiceKind || '',
    layoutTemplate: snapshot.templateKey || snapshot.template?.key || '',
    businessScenario: snapshot.businessScenario || request.businessScenario || 'normal',
    partyRoleMode: snapshot.partyRoleMode || request.partyRoleMode || 'standard_sale',
    scenarioFields: { ...(snapshot.scenarioFields || {}) },
    businessData: { ...(snapshot.businessData || {}) },
    regionKey: snapshot.regionKey || request.regionKey || '',
    priceMode: snapshot.priceMode || request.priceMode || '',
    includeTax: snapshot.includeTax !== false,
    buyer,
    seller,
    items: (snapshot.items || request.items || []).map((item) => ({ ...item })),
    totalWithoutTax: snapshot.totalWithoutTax ?? request.totalWithoutTax ?? '',
    totalTax: snapshot.totalTax ?? request.totalTax ?? '',
    totalAmount: snapshot.totalAmount ?? request.totalAmount ?? '',
    totalUppercase: snapshot.totalUppercase ?? request.totalUppercase ?? '',
    remark: snapshot.remark || buyer.remark || request.remark || '',
    drawer: seller.drawer || request.drawer || '',
    special: { ...(snapshot.special || {}) },
    transport: { ...(snapshot.transport || {}) },
    invoiceDate: snapshot.invoiceDate || request.invoiceDate || '',
    createdAt: snapshot.updatedAt || request.createdAt || '',
    sellerVerification,
    watermarkText: snapshot.watermarkText || (sellerVerification.status === 'pending'
      ? '主体未核验 · 样票 · 非正式发票 · 不可查验'
      : '样票 · 非正式发票 · 不可查验'),
    isFormal: false
  };

  if (snapshot.templateContract) {
    if (!snapshot.templateVersion || stableHash(snapshot.templateContract) !== snapshot.templateVersion) {
      return staleSamplePreview(preview, 'SAMPLE_TEMPLATE_CONTRACT_INVALID');
    }
    const currentImage = currentSampleImageContract(snapshot.templateContract.imagePath);
    if (currentImage.imageSha256 !== String(snapshot.templateContract.imageSha256 || '')
      || currentImage.imageMissingKey !== String(snapshot.templateContract.imageMissingKey || '')) {
      return staleSamplePreview(preview, 'SAMPLE_TEMPLATE_ASSET_CHANGED');
    }
    return {
      ...preview,
      sampleTemplate: buildFrozenSampleTemplate(preview, snapshot.templateContract),
      sampleTemplateStatus: 'frozen',
      sampleTemplateStale: false
    };
  }

  const frozenContractSha256 = snapshot.contractSha256
    || snapshot.sampleTemplateRef?.contractSha256
    || snapshot.template?.contractSha256
    || '';
  if (!frozenContractSha256) return staleSamplePreview(preview, 'SAMPLE_TEMPLATE_CONTRACT_MISSING');
  const frozenEvidenceSha256 = frozenEvidenceValue(snapshot);
  if (frozenEvidenceSha256 === null) return staleSamplePreview(preview, 'SAMPLE_EVIDENCE_REFERENCE_MISSING');

  const currentRef = resolveSampleTemplateRef(preview);
  const frozenTemplateKey = snapshot.templateKey || snapshot.sampleTemplateRef?.templateKey || snapshot.template?.key || '';
  const frozenVariantKey = snapshot.variantKey || snapshot.sampleTemplateRef?.variantKey || snapshot.template?.variantKey || '';
  const frozenRegionKey = snapshot.regionKey || snapshot.sampleTemplateRef?.regionKey || '';
  if ((frozenTemplateKey && frozenTemplateKey !== currentRef.templateKey)
    || (frozenVariantKey && frozenVariantKey !== currentRef.variantKey)
    || (frozenRegionKey && frozenRegionKey !== currentRef.regionKey)) {
    return staleSamplePreview(preview, 'SAMPLE_TEMPLATE_VARIANT_CHANGED');
  }
  if (frozenContractSha256 !== currentRef.contractSha256) {
    return staleSamplePreview(preview, 'SAMPLE_TEMPLATE_CONTRACT_CHANGED');
  }
  if (frozenEvidenceSha256 !== (currentRef.evidenceBundleSha256 || '')) {
    return staleSamplePreview(preview, 'SAMPLE_EVIDENCE_CHANGED');
  }
  const sampleTemplate = getSampleTemplate(preview);
  return {
    ...preview,
    sampleTemplate: {
      ...sampleTemplate,
      imageUrl: resolveSampleTemplateImageUrl(sampleTemplate)
    },
    sampleTemplateStatus: 'legacy_verified',
    sampleTemplateStale: false
  };
}

async function listClientRequests(identity, filters = {}) {
  const store = await readBusinessState();
  const latestJobs = new Map();
  (store.automationJobs || []).forEach((job) => {
    const current = latestJobs.get(job.invoiceRequestId);
    if (!current || String(job.updatedAt).localeCompare(String(current.updatedAt)) > 0) latestJobs.set(job.invoiceRequestId, job);
  });
  return store.invoiceRequests
    .filter((item) => {
      if (item.tenantId !== identity.tenantId) return false;
      if (item.accountId !== identity.accountId) return false;
      if (filters.status && item.status !== filters.status) return false;
      if (filters.sourceChannel && item.sourceChannel !== filters.sourceChannel) return false;
      if (filters.sourceBatchId && item.sourceBatchId !== filters.sourceBatchId) return false;
      return true;
    })
    .map((request) => sanitizeInvoiceResponse(decorateClientRequest({
      ...request,
      executionSummary: isSampleOnlyResponse(request) ? null : executionSummary(latestJobs.get(request.id)),
      samplePreview: buildSamplePreview(request)
    })));
}

async function listIssuerRequests(filters = {}) {
  const store = await readBusinessState();
  const identity = filters.identity || {};
  return store.invoiceRequests.filter((item) => {
    if (identity && !identity.allTenants && identity.tenantId && item.tenantId !== identity.tenantId) return false;
    if (filters.status && item.status !== filters.status) return false;
    if (filters.sourceBatchId && item.sourceBatchId !== filters.sourceBatchId) return false;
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
  }).map((request) => sanitizeInvoiceResponse(request));
}

async function getIssuerRequest(requestId, identity = {}) {
  const store = await readBusinessState();
  const request = store.invoiceRequests.find((item) => item.id === requestId);
  if (!request || (!identity.allTenants && identity.tenantId && request.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  }
  const automationContext = buildAutomationContext(request);
  const customerProfile = requestCustomerSnapshot(findRequestCustomer(store, request), request);
  const decorated = decorateClientRequest(request);
  const samplePreview = buildSamplePreview(request);
  const sampleOnlyResponse = isSampleOnlyResponse(request);
  const response = {
    ...request,
    canClientWithdraw: decorated.canClientWithdraw,
    canClientEditSample: decorated.canClientEditSample,
    canIssuerEditSample: decorated.canIssuerEditSample,
    canRollback: decorated.canRollback,
    postIssueActionRequired: decorated.postIssueActionRequired,
    samplePreview,
    customerProfile,
    memoryMatch: automationContext.memoryMatch,
    searchMatch: automationContext.searchMatch,
    riskSummary: automationContext.riskSummary,
    scenarioFieldDetails: automationContext.scenarioFieldDetails,
    missingFields: automationContext.missingFields,
    issuerChecklist: automationContext.issuerChecklist,
    clientMessages: (await listRequestMessages(requestId)).filter((message) => !sampleOnlyResponse || message.type !== 'issued'),
    attachments: await listRequestAttachments(requestId),
    invoiceFiles: sampleOnlyResponse
      ? []
      : await listInvoiceFilesForRequest(
        identity.allTenants ? identity : { ...identity, tenantId: request.tenantId },
        requestId
      )
  };
  return sanitizeInvoiceResponse(response);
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
  const policySourceDetails = Array.isArray(request.taxPolicySourceDetails) ? request.taxPolicySourceDetails : [];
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
      taxPolicySourceDetails: policySourceDetails,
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
      isSampleOnlyResponse(request) ? '核对附件并保存样票' : '核对附件后再进入自动化开票'
    ]
  };
}


module.exports = {
  buildSamplePreview,
  buildAutomationContext,
  getIssuerRequest,
  isSampleOnlyResponse,
  listClientRequests,
  listIssuerRequests,
  resolveSampleTemplateImageUrl,
  sanitizeInvoiceResponse
};
