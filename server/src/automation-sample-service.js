const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const config = require('./config');
const { createInvoiceRequest, updateIssuerRequest } = require('./invoice-request-service');
const { applyInvoicePolicy } = require('./invoice-policy-service');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { transitionInvoiceRequestInStore } = require('./invoice-request-transition-service');
const { getObjectBuffer } = require('./file-storage-service');
const { getTypeConfig } = require('../../utils/invoice-types-config');
const { assertRealIssuanceAllowed } = require('./product-mode');

const execFileAsync = promisify(execFile);
const PLACEHOLDER_PREFIX = 'PDF样本未提供';
const BUYER_SPECIAL_FIELDS = [
  ['address', '购买方注册地址'],
  ['phone', '购买方电话'],
  ['bankName', '购买方开户银行'],
  ['bankAccount', '购买方银行账号']
];
const ACTIVE_STATUSES = new Set([
  'waiting_owner_approval',
  'approved',
  'vm_assigned',
  'waiting_tax_auth',
  'filling',
  'precheck_waiting_confirm',
  'submitting'
]);

function cleanText(value, maxLength = 500) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function toDecimal(value) {
  const number = Number(String(value || '').replace(/[¥,]/g, ''));
  return Number.isFinite(number) ? number.toFixed(2) : '';
}

function normalizeIssueDate(match) {
  if (!match) return '';
  return `${match[1]}-${match[2]}-${match[3]}`;
}

function sampleInvoiceType(parsed) {
  const isSpecial = parsed.invoiceType.includes('专用');
  return `增值税电子${isSpecial ? '专用' : '普通'}发票`;
}

function usable(value) {
  const text = cleanText(value);
  return text && !text.startsWith(PLACEHOLDER_PREFIX) ? text : '';
}

function sameBuyer(candidate = {}, buyer = {}) {
  const leftTax = cleanText(candidate.taxNumber || candidate.creditCode).toUpperCase();
  const rightTax = cleanText(buyer.taxNumber).toUpperCase();
  if (leftTax && rightTax && leftTax === rightTax) return true;
  const leftName = cleanText(candidate.companyName || candidate.name);
  const rightName = cleanText(buyer.companyName);
  return Boolean(leftName && rightName && (leftName === rightName || leftName.includes(rightName) || rightName.includes(leftName)));
}

function candidateBuyer(candidate = {}, source) {
  return {
    source,
    companyName: usable(candidate.companyName || candidate.name),
    taxNumber: usable(candidate.taxNumber || candidate.creditCode),
    address: usable(candidate.address),
    phone: usable(candidate.phone),
    bankName: usable(candidate.bankName),
    bankAccount: usable(candidate.bankAccount)
  };
}

function resolveBuyerMemory(store, tenantId, parsedBuyer, requiredFields = BUYER_SPECIAL_FIELDS) {
  const candidates = [];
  (store.tenantCustomers || [])
    .filter((item) => item.tenantId === tenantId && (item.status || 'active') !== 'archived' && sameBuyer(item, parsedBuyer))
    .forEach((item) => candidates.push(candidateBuyer(item, 'tenant_customer')));
  (store.tenantCompanies || [])
    .filter((item) => item.tenantId === tenantId && sameBuyer(item, parsedBuyer))
    .forEach((item) => candidates.push(candidateBuyer(item, 'tenant_company')));
  (store.invoiceRequests || [])
    .filter((item) => item.tenantId === tenantId && item.sourceChannel !== 'pdf_reverse_sample' && sameBuyer(item.buyer || {}, parsedBuyer))
    .sort((left, right) => String(right.updatedAt || right.createdAt).localeCompare(String(left.updatedAt || left.createdAt)))
    .forEach((item) => candidates.push(candidateBuyer(item.buyer || {}, 'invoice_history')));

  const buyer = { ...parsedBuyer };
  const sources = [];
  for (const candidate of candidates) {
    for (const [key] of BUYER_SPECIAL_FIELDS) {
      if (!buyer[key] && candidate[key]) {
        buyer[key] = candidate[key];
        if (!sources.includes(candidate.source)) sources.push(candidate.source);
      }
    }
  }
  const missingFields = requiredFields
    .filter(([key]) => !usable(buyer[key]))
    .map(([key, label]) => ({ key: `buyer.${key}`, label }));
  return { buyer, sources, missingFields };
}

async function extractPdfText(pdfPath) {
  await fs.access(pdfPath);
  const python = [
    'import json, sys',
    'path = sys.argv[1]',
    'try:',
    '    import pdfplumber',
    '    with pdfplumber.open(path) as pdf:',
    '        text = "\\n".join((page.extract_text() or "") for page in pdf.pages)',
    '        pages = len(pdf.pages)',
    'except ModuleNotFoundError:',
    '    from pypdf import PdfReader',
    '    reader = PdfReader(path)',
    '    pages = len(reader.pages)',
    '    text = "\\n".join((page.extract_text() or "") for page in reader.pages)',
    'print(json.dumps({"pages": pages, "text": text}, ensure_ascii=False))'
  ].join('\n');
  const candidates = [
    process.env.PDF_PYTHON,
    'python',
    `${os.homedir()}\\.cache\\codex-runtimes\\codex-primary-runtime\\dependencies\\python\\python.exe`
  ].filter(Boolean);
  let lastError;
  for (const command of candidates) {
    try {
      const { stdout } = await execFileAsync(command, ['-c', python, pdfPath], {
        maxBuffer: 10 * 1024 * 1024,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
        windowsHide: true
      });
      return JSON.parse(stdout);
    } catch (error) {
      lastError = error;
    }
  }
  const wrapped = new Error('PDF 解析失败：请确认本机 Python 可用且已安装 pdfplumber 或 pypdf。');
  wrapped.statusCode = 500;
  wrapped.code = 'PDF_PARSE_FAILED';
  wrapped.detail = lastError && lastError.message || '';
  throw wrapped;
}

function parseInvoicePdfText(text, pdfPath) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const invoiceType = cleanText((text.match(/电子发票[（(]([^）)]+)[）)]/) || [])[1] || '电子发票');
  const originalInvoiceNumber = cleanText((text.match(/发票号码[:：]\s*([0-9]+)/) || [])[1], 80);
  const issueDate = normalizeIssueDate(text.match(/开票日期[:：]\s*([0-9]{4})年([0-9]{2})月([0-9]{2})日/));
  const partyLine = lines.find((line) => line.includes('购') && line.includes('销') && line.includes('名称')) || '';
  const partyMatch = partyLine.match(/名称[:：]\s*(.*?)\s+销\s*名称[:：]\s*(.*)$/);
  const taxNumbers = Array.from(text.matchAll(/统一社会信用代码\/纳税人识别号[:：]\s*([A-Z0-9]+)/g)).map((match) => match[1]);
  const itemLine = lines.find((line) => line.startsWith('*')) || '';
  const itemMatch = itemLine.match(/^(.*?)\s+(\S+)\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+%)\s+([0-9.]+)$/);
  const totals = text.match(/合\s*计\s*¥?([0-9.]+)\s*¥?([0-9.]+)/);
  const totalAmount = text.match(/小写[）)]?\s*¥?([0-9.]+)/);
  const parsed = {
    sourcePdfPath: pdfPath,
    invoiceType,
    originalInvoiceNumber,
    issueDate,
    buyer: {
      companyName: cleanText((partyMatch || [])[1], 160),
      taxNumber: cleanText(taxNumbers[0], 80)
    },
    seller: {
      companyName: cleanText((partyMatch || [])[2], 160),
      taxNumber: cleanText(taxNumbers[1], 80)
    },
    item: {
      name: cleanText((itemMatch || [])[1], 160),
      unit: cleanText((itemMatch || [])[2], 20),
      quantity: cleanText((itemMatch || [])[3], 40),
      unitPrice: cleanText((itemMatch || [])[4], 40),
      amountWithoutTax: toDecimal((itemMatch || [])[5]),
      taxRate: cleanText((itemMatch || [])[6], 20),
      taxAmount: toDecimal((itemMatch || [])[7])
    },
    totalWithoutTax: toDecimal((totals || [])[1]),
    totalTax: toDecimal((totals || [])[2]),
    totalAmount: toDecimal((totalAmount || [])[1])
  };
  const missing = [];
  if (!parsed.originalInvoiceNumber) missing.push('发票号码');
  if (!parsed.buyer.companyName || !parsed.buyer.taxNumber) missing.push('购买方');
  if (!parsed.seller.companyName || !parsed.seller.taxNumber) missing.push('销售方');
  if (!parsed.item.name || !parsed.item.taxRate || !parsed.totalAmount) missing.push('明细/金额');
  if (missing.length) {
    const error = new Error(`PDF 样本字段不完整：${missing.join('、')}`);
    error.statusCode = 400;
    error.code = 'PDF_SAMPLE_FIELDS_MISSING';
    error.parsed = parsed;
    throw error;
  }
  return parsed;
}

async function parseInvoicePdf(pdfPath) {
  const extracted = await extractPdfText(pdfPath);
  return {
    pages: extracted.pages,
    parsed: parseInvoicePdfText(extracted.text, pdfPath)
  };
}

function buildSampleInput(parsed, memory = { buyer: parsed.buyer, sources: [], missingFields: [] }) {
  const isSpecial = parsed.invoiceType.includes('专用');
  const invoiceType = sampleInvoiceType(parsed);
  const missingOriginalFields = isSpecial ? memory.missingFields.map((field) => field.key) : [];
  return {
    invoiceType,
    invoiceMedium: 'digital',
    invoiceKind: isSpecial ? 'special' : 'normal',
    includeTax: false,
    priceMode: 'tax_excluded',
    sellerTaxpayerType: parsed.item.taxRate === '1%' ? 'small_scale' : 'general',
    taxMethod: parsed.item.taxRate === '1%' ? 'simple' : 'general',
    buyer: memory.buyer || parsed.buyer,
    seller: parsed.seller,
    items: [{
      name: parsed.item.name,
      unit: parsed.item.unit,
      quantity: parsed.item.quantity,
      unitPrice: parsed.item.unitPrice,
      taxRate: parsed.item.taxRate
    }],
    totalAmount: parsed.totalAmount,
    buyerMeta: {
      headerType: 'company',
      verified: true,
      selectedCompanyId: parsed.buyer.taxNumber,
      sourceLabel: 'PDF反向样本',
      matchStatus: `PDF样本已提取：${parsed.buyer.companyName}`,
      verifiedAt: new Date().toISOString()
    },
    sourceChannel: 'pdf_reverse_sample',
    special: {
      source: 'pdf_reverse_sample',
      pdfReverseImport: true,
      sourcePdfPath: parsed.sourcePdfPath,
      sourcePdfFileId: parsed.sourcePdfFileId || '',
      originalInvoiceNumber: parsed.originalInvoiceNumber,
      originalIssueDate: parsed.issueDate,
      memorySources: memory.sources || [],
      missingOriginalFields
    },
    evidenceChecklist: ['PDF 反向样本，仅用于真实税局预检和字段校准'],
    riskPrompts: [
      '样本来自已开具发票，禁止作为真实重复开票结果回写',
      ...(missingOriginalFields.length ? [`PDF 文本未包含专票购买方扩展字段，仍缺：${memory.missingFields.map((field) => field.label).join('、')}`] : [])
    ],
    taxRateOverrideReason: 'PDF 反向样本沿用原票税率，真实提交前需开票员复核'
  };
}

async function findExistingSample(tenantId, originalInvoiceNumber) {
  const store = await readBusinessState({
    directScope: {
      tenantId,
      readCollections: ['invoiceRequests']
    }
  });
  return (store.invoiceRequests || []).find((request) => (
    request.tenantId === tenantId
    &&
    request.sourceChannel === 'pdf_reverse_sample'
    && request.special
    && request.special.originalInvoiceNumber === originalInvoiceNumber
  ));
}

async function refreshExistingSample(identity, requestId, parsed, memory) {
  return updateBusinessState((store) => {
    const request = (store.invoiceRequests || []).find((item) => item.id === requestId
      && (identity.allTenants || item.tenantId === identity.tenantId));
    if (!request) throw Object.assign(new Error('PDF 样本申请不存在'), { statusCode: 404 });
    request.buyer = { ...memory.buyer };
    request.special = {
      ...(request.special || {}),
      source: 'pdf_reverse_sample',
      pdfReverseImport: true,
      sourcePdfPath: parsed.sourcePdfPath,
      sourcePdfFileId: parsed.sourcePdfFileId || '',
      originalInvoiceNumber: parsed.originalInvoiceNumber,
      originalIssueDate: parsed.issueDate,
      memorySources: memory.sources || [],
      missingOriginalFields: memory.missingFields.map((field) => field.key),
      simulation: false
    };
    request.evidenceChecklist = ['PDF 反向样本，仅用于真实税局预检和字段校准'];
    request.riskPrompts = [
      '样本来自已开具发票，禁止作为真实重复开票结果回写',
      ...(memory.missingFields.length ? [`仍缺：${memory.missingFields.map((field) => field.label).join('、')}`] : [])
    ];
    applyInvoicePolicy(store, request);
    transitionInvoiceRequestInStore(store, {
      tenantId: request.tenantId,
      requestId: request.id,
      toStatus: memory.missingFields.length ? 'pending' : 'ready_to_issue',
      expectedVersion: request.version,
      actor: identity,
      reason: 'PDF reverse sample refreshed',
      action: 'pdf_reverse_sample_refreshed'
    });
    request.statusLabel = memory.missingFields.length ? '待接收' : '待开票';
    request.updatedAt = new Date().toISOString();
    (store.automationJobs || [])
      .filter((job) => job.invoiceRequestId === request.id && ACTIVE_STATUSES.has(job.status))
      .filter((job) => (job.evidence || []).some((item) => String(item.screenshotPath || '').startsWith('simulation://'))
        || (job.steps || []).some((step) => step.step === 'sample_precheck'))
      .forEach((job) => {
        job.status = 'manual_required';
        job.lastErrorCode = 'PDF_SIMULATION_RETIRED';
        job.lastErrorMessage = 'PDF 样本模拟预检已废弃，请重新走真实税局预检';
        job.updatedAt = new Date().toISOString();
      });
    return request;
  }, {
    directScope: {
      tenantId: identity.tenantId,
      requestId,
      readCollections: ['invoiceRequests', 'automationJobs'],
      writeCollections: [
        'invoiceRequests', 'automationJobs', 'invoiceRequestEvents', 'auditEvents'
      ]
    }
  });
}

async function createAutomationSampleFromPdf(identity = {}, input = {}, options = {}) {
  assertRealIssuanceAllowed();
  let pdfPath = options.allowLocalPath === true ? cleanText(input.pdfPath || input.path, 1000) : '';
  let tenantId = cleanText(identity.tenantId, 80);
  let accountId = cleanText(identity.accountId, 120);
  let sourceFileId = '';
  let temporaryFile = '';
  if (!pdfPath) {
    sourceFileId = cleanText(input.fileId || input.attachmentId, 120);
    if (!sourceFileId) {
      throw Object.assign(new Error('请上传 PDF 后传入 fileId'), { statusCode: 400, code: 'PDF_FILE_REQUIRED' });
    }
    const state = await readBusinessState();
    const file = [...(state.attachments || []), ...(state.invoiceFiles || [])].find((item) => (
      item.id === sourceFileId && (identity.allTenants || item.tenantId === identity.tenantId)
    ));
    if (!file) throw Object.assign(new Error('PDF 文件不存在'), { statusCode: 404, code: 'PDF_FILE_NOT_FOUND' });
    if (file.mimeType !== 'application/pdf') {
      throw Object.assign(new Error('自动化样本只接受 PDF 文件'), { statusCode: 400, code: 'PDF_FILE_TYPE_INVALID' });
    }
    if (['infected', 'failed', 'pending'].includes(file.scanStatus)
      || (['production', 'staging'].includes(config.nodeEnv) && file.scanStatus !== 'clean')) {
      throw Object.assign(new Error('PDF 文件尚未通过安全扫描'), { statusCode: 409, code: 'PDF_FILE_SCAN_REQUIRED' });
    }
    tenantId = cleanText(file.tenantId, 80);
    accountId = cleanText(file.accountId || identity.accountId, 120);
    if (!tenantId || !accountId) {
      throw Object.assign(new Error('PDF 文件缺少租户或账号归属'), { statusCode: 409, code: 'PDF_FILE_OWNER_REQUIRED' });
    }
    temporaryFile = path.join(os.tmpdir(), `invoice-sample-${sourceFileId}-${Date.now()}.pdf`);
    await fs.writeFile(temporaryFile, await getObjectBuffer(file));
    pdfPath = temporaryFile;
  } else if (!tenantId || !accountId) {
    throw Object.assign(new Error('本地导入必须提供租户和账号身份'), { statusCode: 400, code: 'PDF_SAMPLE_IDENTITY_REQUIRED' });
  }
  let pages;
  let parsed;
  try {
    ({ pages, parsed } = await parseInvoicePdf(pdfPath));
  } finally {
    if (temporaryFile) await fs.rm(temporaryFile, { force: true });
  }
  if (sourceFileId) {
    parsed.sourcePdfFileId = sourceFileId;
    parsed.sourcePdfPath = `file:${sourceFileId}`;
  }
  const store = await readBusinessState();
  const requiredKeys = new Set((getTypeConfig(sampleInvoiceType(parsed)).requiredExtraFields || []));
  const requiredFields = BUYER_SPECIAL_FIELDS.filter(([key]) => requiredKeys.has(key));
  const memory = resolveBuyerMemory(store, tenantId, parsed.buyer, requiredFields);
  const existing = await findExistingSample(tenantId, parsed.originalInvoiceNumber);
  if (existing && !input.forceNew) {
    const refreshed = await refreshExistingSample(identity, existing.id, parsed, memory);
    return {
      request: refreshed,
      parsed,
      pages,
      existing: true,
      missingFields: memory.missingFields,
      memorySources: memory.sources,
      canStartAutomation: memory.missingFields.length === 0
    };
  }
  const request = await createInvoiceRequest({ accountId, tenantId }, buildSampleInput(parsed, memory));
  let ready = request;
  if (!memory.missingFields.length) {
    try {
      ready = await updateIssuerRequest(request.id, {
        operator: cleanText(input.operator || identity.displayName || identity.accountId || 'PDF样本导入', 120),
        action: 'status_changed',
        status: 'ready_to_issue',
        detail: 'PDF 反向样本已生成，可进入真实税局预检'
      }, { ...identity, accountId, tenantId });
    } catch (error) {
      if (error.code !== 'COMPLIANCE_REVIEW_REQUIRED') throw error;
    }
  }
  return {
    request: ready,
    parsed,
    pages,
    existing: false,
    missingFields: memory.missingFields,
    memorySources: memory.sources,
    canStartAutomation: memory.missingFields.length === 0 && ready.status === 'ready_to_issue'
  };
}

module.exports = {
  buildSampleInput,
  createAutomationSampleFromPdf,
  parseInvoicePdf,
  parseInvoicePdfText,
  resolveBuyerMemory
};
