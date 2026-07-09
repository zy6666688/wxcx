const config = require('./config');
const { normalizeCompany } = require('./company-repository');

const DEMO_LICENSE = {
  name: '苏州艾赛思安全科技有限公司',
  taxNumber: '91320506MA25XU8P2U',
  address: '苏州市吴中区示范路18号'
};

const DEMO_INVOICE = {
  invoiceType: '数电票（普通）',
  buyer: {
    companyName: '苏州星河企业管理有限公司',
    taxNumber: '91320594MA21QC0001',
    address: '苏州市工业园区星湖街 328 号',
    phone: '0512-88886666',
    bankName: '招商银行苏州分行',
    bankAccount: '6214830210000000000'
  },
  seller: {
    companyName: '趣创开票测试企业有限公司',
    taxNumber: '91320594MA21010101'
  },
  items: [{
    name: '现代服务*服务费',
    specification: '',
    unit: '项',
    quantity: '1',
    unitPrice: '1000.00',
    taxRate: '6%',
    amount: '1000.00',
    amountWithTax: '1000.00',
    amountWithoutTax: '943.40',
    taxAmount: '56.60'
  }],
  totalAmount: '1000.00',
  totalTax: '56.60',
  totalWithoutTax: '943.40',
  special: {},
  transport: {}
};

function remoteUnavailable(message) {
  const error = new Error(message);
  error.statusCode = 503;
  error.code = 'OCR_SERVICE_UNAVAILABLE';
  return error;
}

function providerDisabled() {
  return Object.assign(new Error('OCR 当前未开放，请手工录入并上传原始材料供人工审核'), {
    statusCode: 503,
    code: 'PROVIDER_DISABLED'
  });
}

function assertRemoteConfigured() {
  if (!config.ocrEndpoint || !config.ocrApiKey) {
    throw remoteUnavailable('OCR 服务凭证未配置');
  }
}

function normalizeBlock(block = {}) {
  const text = String(block.text || block.value || block.words || '').trim();
  return {
    text,
    confidence: Number(block.confidence || block.score || 0),
    pos: block.pos || block.position || {},
    corners: block.corners || block.box || block.points || []
  };
}

function normalizeBlocks(value) {
  return (Array.isArray(value) ? value : [])
    .map(normalizeBlock)
    .filter((block) => block.text);
}

function normalizeInvoiceData(source = {}) {
  const buyer = source.buyer || {};
  const seller = source.seller || {};
  return {
    invoiceType: source.invoiceType || source.type || '',
    invoiceCode: source.invoiceCode || '',
    invoiceNumber: source.invoiceNumber || '',
    invoiceDate: source.invoiceDate || '',
    buyer: {
      companyName: buyer.companyName || buyer.name || '',
      taxNumber: buyer.taxNumber || buyer.creditCode || '',
      address: buyer.address || '',
      phone: buyer.phone || '',
      bankName: buyer.bankName || '',
      bankAccount: buyer.bankAccount || ''
    },
    seller: {
      companyName: seller.companyName || seller.name || '',
      taxNumber: seller.taxNumber || seller.creditCode || '',
      address: seller.address || '',
      phone: seller.phone || '',
      bankName: seller.bankName || '',
      bankAccount: seller.bankAccount || ''
    },
    items: Array.isArray(source.items) ? source.items : [],
    totalAmount: source.totalAmount || source.amountWithTax || '',
    totalTax: source.totalTax || '',
    totalWithoutTax: source.totalWithoutTax || '',
    special: source.special || {},
    transport: source.transport || {}
  };
}

function parseInvoiceText(blocks) {
  const rawText = blocks.map((block) => block.text).join('\n');
  const data = normalizeInvoiceData({});
  const taxNumberMatch = rawText.match(/[0-9A-Z]{15,20}/i);
  const totalMatch = rawText.match(/价税合计[^\d]*(\d+(?:\.\d{1,2})?)/);
  data.invoiceType = rawText.includes('专用发票') ? '数电票（专用）'
    : (rawText.includes('普通发票') || rawText.includes('数电票') ? '数电票（普通）' : '');
  data.buyer.taxNumber = taxNumberMatch ? taxNumberMatch[0].toUpperCase() : '';
  data.totalAmount = totalMatch ? totalMatch[1] : '';
  return data;
}

function hasStructuredInvoiceData(source) {
  if (!source || typeof source !== 'object') return false;
  return Boolean(
    source.invoiceType
    || source.type
    || source.buyer
    || source.seller
    || source.items
    || source.totalAmount
    || source.amountWithTax
  );
}

async function postRemote(kind, imageBase64, mimeType) {
  assertRemoteConfigured();
  let response;
  try {
    response = await fetch(config.ocrEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.ocrApiKey}`
      },
      body: JSON.stringify({ kind, imageBase64, mimeType }),
      signal: AbortSignal.timeout(config.ocrTimeoutMs)
    });
  } catch (error) {
    throw remoteUnavailable(`OCR 服务不可用：${error.message}`);
  }
  let data = {};
  try {
    data = await response.json();
  } catch (_) {
    data = {};
  }
  if (!response.ok) {
    const error = remoteUnavailable(data.message || `OCR 请求失败（${response.status}）`);
    error.remoteStatus = response.status;
    throw error;
  }
  return data;
}

async function recognizeDemoLicense() {
  return {
    company: normalizeCompany(DEMO_LICENSE, 'ocr-demo'),
    confidence: 0.98,
    provider: 'demo'
  };
}

async function recognizeRemoteLicense(imageBase64, mimeType) {
  const data = await postRemote('license', imageBase64, mimeType);
  const source = data.company || data.data || data;
  return {
    company: normalizeCompany(source, 'ocr'),
    confidence: Number(data.confidence || source.confidence || 0),
    provider: data.provider || 'remote'
  };
}

function recognizeLicense(imageBase64, mimeType) {
  if (config.ocrProvider === 'disabled') throw providerDisabled();
  return config.ocrProvider === 'remote'
    ? recognizeRemoteLicense(imageBase64, mimeType)
    : recognizeDemoLicense();
}

async function recognizeDemoInvoice() {
  return {
    success: true,
    provider: 'demo',
    confidence: 0.98,
    data: DEMO_INVOICE,
    rawText: '电子发票（普通发票）\n购买方：苏州星河企业管理有限公司\n现代服务*服务费\n价税合计 1000.00',
    blocks: []
  };
}

async function recognizeRemoteInvoice(imageBase64, mimeType) {
  const data = await postRemote('invoice', imageBase64, mimeType);
  const blocks = normalizeBlocks(data.blocks || data.result || data.ocrBlocks);
  const rawText = data.rawText || blocks.map((block) => block.text).join('\n');
  const source = data.data || data.invoice || null;
  const parsed = hasStructuredInvoiceData(source)
    ? normalizeInvoiceData(source)
    : parseInvoiceText(rawText ? [{ text: rawText }] : blocks);
  return {
    success: data.success !== false,
    provider: data.provider || 'remote',
    confidence: Number(data.confidence || parsed.confidence || 0),
    data: parsed,
    rawText,
    blocks
  };
}

function recognizeInvoice(imageBase64, mimeType) {
  if (config.ocrProvider === 'disabled') throw providerDisabled();
  return config.ocrProvider === 'remote'
    ? recognizeRemoteInvoice(imageBase64, mimeType)
    : recognizeDemoInvoice();
}

module.exports = {
  recognizeInvoice,
  recognizeLicense
};
