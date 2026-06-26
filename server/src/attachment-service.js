const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const {
  getDownloadUrl,
  getObjectBuffer,
  putObject
} = require('./file-storage-service');
const { scanFileBuffer } = require('./file-scan-service');

const ALLOWED_MIME_TYPES = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'text/tab-separated-values': '.tsv',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/xml': '.xml',
  'text/xml': '.xml',
  'application/ofd': '.ofd',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/wav': '.wav'
};

const ALLOWED_INVOICE_FILE_MIME_TYPES = {
  'application/pdf': '.pdf',
  'application/ofd': '.ofd',
  'application/xml': '.xml',
  'text/xml': '.xml',
  'application/zip': '.zip'
};

const MAX_ATTACHMENTS_PER_REQUEST = 10;
const MAX_ATTACHMENTS = 10000;
const MAX_INVOICE_FILES = 20000;

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function cleanText(value, maxLength) {
  return String(value || '').trim().slice(0, maxLength);
}

function parseBase64(input) {
  const value = String(input || '').trim();
  if (!value) {
    throw Object.assign(new Error('附件内容不能为空'), { statusCode: 400 });
  }
  const raw = value.replace(/^data:[^;]+;base64,/, '').replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
    throw Object.assign(new Error('附件 Base64 格式不正确'), { statusCode: 400 });
  }
  return Buffer.from(raw, 'base64');
}

function parseUploadBuffer(input = {}) {
  if (Buffer.isBuffer(input.buffer)) return input.buffer;
  return parseBase64(input.contentBase64);
}

function retentionUntil(days = config.fileRetentionDays) {
  const value = Number(days || 0);
  if (!Number.isFinite(value) || value <= 0) return '';
  const date = new Date(Date.now() + value * 24 * 60 * 60 * 1000);
  return date.toISOString();
}

async function getTenantFilePolicy(tenantId) {
  const store = await readBusinessState();
  const settings = (store.tenantSettings || {})[tenantId] || {};
  return {
    fileRetentionDays: Number(settings.fileRetentionDays || config.fileRetentionDays),
    maxAttachmentBytes: Number(
      settings.uploadPolicy?.maxAttachmentBytes || config.maxAttachmentBytes
    )
  };
}

function serializeAttachment(attachment) {
  return {
    id: attachment.id,
    requestId: attachment.requestId || '',
    fileName: attachment.fileName,
    mimeType: attachment.mimeType,
    size: attachment.size,
    source: attachment.source || 'client',
    note: attachment.note || '',
    ocrText: attachment.ocrText || '',
    scanStatus: attachment.scanStatus || '',
    scanMessage: attachment.scanMessage || '',
    retentionUntil: attachment.retentionUntil || '',
    createdAt: attachment.createdAt,
    sha256: attachment.sha256 || '',
    downloadUrl: `/v1/attachments/${encodeURIComponent(attachment.id)}/download`
  };
}

function serializeInvoiceFile(file) {
  return {
    id: file.id,
    requestId: file.invoiceRequestId || '',
    role: file.role,
    fileName: file.originalName,
    mimeType: file.mimeType,
    size: file.size,
    sha256: file.sha256,
    storageProvider: file.storageProvider,
    scanStatus: file.scanStatus || '',
    scanMessage: file.scanMessage || '',
    previewStatus: file.previewStatus || '',
    archiveStatus: file.archiveStatus || '',
    retentionUntil: file.retentionUntil || '',
    createdAt: file.createdAt,
    downloadCount: file.downloadCount || 0,
    lastDownloadedAt: file.lastDownloadedAt || '',
    downloadUrl: getDownloadUrl(file)
  };
}

async function uploadAttachment(identity, input = {}) {
  const mimeType = cleanText(input.mimeType, 80);
  const extension = ALLOWED_MIME_TYPES[mimeType];
  if (!extension) {
    throw Object.assign(new Error('仅支持 Excel、CSV、TSV、Word、PDF、图片、音频、TXT、XML 和 OFD 附件'), { statusCode: 400 });
  }

  const buffer = parseUploadBuffer(input);
  if (!buffer.length) {
    throw Object.assign(new Error('附件内容不能为空'), { statusCode: 400 });
  }
  const policy = await getTenantFilePolicy(identity.tenantId);
  const maxAttachmentBytes = Number.isFinite(policy.maxAttachmentBytes)
    ? policy.maxAttachmentBytes
    : config.maxAttachmentBytes;
  if (buffer.length > maxAttachmentBytes) {
    throw Object.assign(
      new Error(`单个附件不能超过 ${Math.floor(maxAttachmentBytes / 1024 / 1024)}MB`),
      { statusCode: 413 }
    );
  }
  const scan = await scanFileBuffer(buffer, {
    fileName: input.fileName,
    mimeType,
    role: input.role || 'customer_attachment',
    tenantId: identity.tenantId
  });

  const id = createId('attachment');
  const object = await putObject({
    id,
    tenantId: identity.tenantId,
    role: input.role || 'customer_attachment',
    mimeType,
    originalName: input.fileName,
    buffer
  });

  const attachment = await updateBusinessState((store) => {
    const created = {
      id,
      tenantId: identity.tenantId,
      accountId: identity.accountId,
      requestId: cleanText(input.requestId, 80),
      fileName: object.originalName,
      mimeType,
      size: buffer.length,
      storagePath: object.storagePath,
      objectKey: object.objectKey,
      storageProvider: object.storageProvider,
      sha256: object.sha256,
      role: input.role || 'customer_attachment',
      source: cleanText(input.source || 'client', 40),
      note: cleanText(input.note, 200),
      ocrText: cleanText(input.ocrText, 2000),
      scanStatus: scan.scanStatus,
      scanProvider: scan.scanProvider,
      scanMessage: scan.scanMessage,
      scannedAt: scan.scannedAt,
      retentionUntil: retentionUntil(input.retentionDays || policy.fileRetentionDays),
      createdAt: new Date().toISOString()
    };
    store.attachments.unshift(created);
    store.attachments = store.attachments.slice(0, MAX_ATTACHMENTS);
    return created;
  });

  return serializeAttachment(attachment);
}

async function listClientAttachments(identity, options = {}) {
  const store = await readBusinessState();
  return store.attachments
    .filter((item) => item.tenantId === identity.tenantId)
    .filter((item) => !options.requestId || item.requestId === options.requestId)
    .map(serializeAttachment);
}

async function listRequestAttachments(requestId) {
  const store = await readBusinessState();
  return store.attachments
    .filter((item) => item.requestId === requestId)
    .map(serializeAttachment);
}

function bindAttachmentsToRequestInStore(store, request, attachmentIds = []) {
  const ids = [...new Set((Array.isArray(attachmentIds) ? attachmentIds : [])
    .map((id) => String(id || '').trim())
    .filter(Boolean))]
    .slice(0, MAX_ATTACHMENTS_PER_REQUEST);
  const boundIds = [];
  store.attachments.forEach((attachment) => {
    if (!ids.includes(attachment.id)) return;
    if (attachment.tenantId !== request.tenantId || attachment.accountId !== request.accountId) return;
    if (attachment.requestId && attachment.requestId !== request.id) return;
    attachment.requestId = request.id;
    boundIds.push(attachment.id);
  });
  request.attachmentIds = boundIds;
  return boundIds;
}

async function getClientAttachment(identity, attachmentId) {
  const store = await readBusinessState();
  const attachment = store.attachments.find(
    (item) => item.id === attachmentId && item.tenantId === identity.tenantId
  );
  if (!attachment) {
    throw Object.assign(new Error('附件不存在'), { statusCode: 404 });
  }
  return attachment;
}

async function getIssuerAttachment(attachmentId) {
  const store = await readBusinessState();
  const attachment = store.attachments.find((item) => item.id === attachmentId);
  if (!attachment) {
    throw Object.assign(new Error('附件不存在'), { statusCode: 404 });
  }
  return attachment;
}

function assertFormalRole(role) {
  const allowed = [
    'preview_invoice',
    'formal_invoice_pdf',
    'formal_invoice_ofd',
    'formal_invoice_xml',
    'archive_package'
  ];
  if (!allowed.includes(role)) {
    const error = new Error('正式发票文件类型不支持');
    error.statusCode = 400;
    error.code = 'FILE_ROLE_INVALID';
    throw error;
  }
}

async function uploadInvoiceFile(identity, requestId, input = {}) {
  const role = cleanText(input.role || 'formal_invoice_pdf', 80);
  assertFormalRole(role);
  const buffer = parseUploadBuffer(input);
  const id = createId('invoice_file');
  const mimeType = cleanText(input.mimeType || 'application/pdf', 80);
  if (!ALLOWED_INVOICE_FILE_MIME_TYPES[mimeType]) {
    const error = new Error('正式发票文件仅支持 PDF、OFD、XML 和 ZIP');
    error.statusCode = 400;
    error.code = 'FILE_TYPE_INVALID';
    throw error;
  }
  const requestStore = await readBusinessState();
  const requestSnapshot = (requestStore.invoiceRequests || []).find((item) => item.id === requestId);
  if (!requestSnapshot || (!identity.allTenants && requestSnapshot.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  }
  const policy = await getTenantFilePolicy(requestSnapshot.tenantId);
  const maxAttachmentBytes = Number.isFinite(policy.maxAttachmentBytes)
    ? policy.maxAttachmentBytes
    : config.maxAttachmentBytes;
  if (buffer.length > maxAttachmentBytes) {
    throw Object.assign(
      new Error(`单个文件不能超过 ${Math.floor(maxAttachmentBytes / 1024 / 1024)}MB`),
      { statusCode: 413 }
    );
  }
  const scan = await scanFileBuffer(buffer, {
    fileName: input.fileName || `${requestId}.pdf`,
    mimeType,
    role,
    tenantId: requestSnapshot.tenantId
  });
  const object = await putObject({
    id,
    tenantId: requestSnapshot.tenantId,
    role,
    mimeType,
    originalName: input.fileName || `${requestId}.pdf`,
    buffer
  });
  const created = await updateBusinessState((store) => {
    const request = (store.invoiceRequests || []).find((item) => item.id === requestId);
    if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) {
      throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
    }
    store.invoiceFiles = store.invoiceFiles || [];
    const file = {
      id,
      tenantId: request.tenantId,
      accountId: request.accountId,
      invoiceRequestId: request.id,
      role,
      objectKey: object.objectKey,
      storagePath: object.storagePath,
      originalName: object.originalName,
      mimeType: object.mimeType,
      size: object.size,
      sha256: object.sha256,
      storageProvider: object.storageProvider,
      scanStatus: scan.scanStatus,
      scanProvider: scan.scanProvider,
      scanMessage: scan.scanMessage,
      scannedAt: scan.scannedAt,
      previewStatus: ['application/pdf', 'image/jpeg', 'image/png', 'text/xml', 'application/xml'].includes(object.mimeType)
        ? 'available'
        : 'metadata_only',
      archiveStatus: 'active',
      retentionUntil: retentionUntil(input.retentionDays || policy.fileRetentionDays),
      createdBy: identity.accountId,
      createdAt: new Date().toISOString(),
      downloadCount: 0,
      lastDownloadedAt: ''
    };
    store.invoiceFiles.unshift(file);
    store.invoiceFiles = store.invoiceFiles.slice(0, MAX_INVOICE_FILES);
    request.formalInvoiceFileIds = Array.from(new Set([
      ...(request.formalInvoiceFileIds || []),
      file.id
    ]));
    if (!request.formalInvoiceUrl && role.startsWith('formal_invoice_')) {
      request.formalInvoiceUrl = getDownloadUrl(file);
    }
    request.updatedAt = new Date().toISOString();
    return file;
  });
  return serializeInvoiceFile(created);
}

async function listInvoiceFilesForRequest(identity, requestId) {
  const store = await readBusinessState();
  const request = (store.invoiceRequests || []).find((item) => item.id === requestId);
  if (!request || (!identity.allTenants && request.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  }
  return (store.invoiceFiles || [])
    .filter((file) => file.invoiceRequestId === requestId)
    .map(serializeInvoiceFile);
}

async function listClientInvoiceFiles(identity, requestId) {
  const store = await readBusinessState();
  const request = (store.invoiceRequests || []).find((item) => (
    item.id === requestId
    && item.tenantId === identity.tenantId
    && item.accountId === identity.accountId
  ));
  if (!request) throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  return (store.invoiceFiles || [])
    .filter((file) => file.invoiceRequestId === requestId)
    .map(serializeInvoiceFile);
}

async function getInvoiceFileForDownload(identity, fileId, scope = 'client') {
  let selected;
  await updateBusinessState((store) => {
    store.invoiceFiles = store.invoiceFiles || [];
    const file = store.invoiceFiles.find((item) => item.id === fileId);
    if (!file) throw Object.assign(new Error('发票文件不存在'), { statusCode: 404 });
    const request = (store.invoiceRequests || []).find((item) => item.id === file.invoiceRequestId);
    const canAccess = scope === 'issuer'
      ? (identity.allTenants || file.tenantId === identity.tenantId)
      : (
        request
        && file.tenantId === identity.tenantId
        && request.accountId === identity.accountId
      );
    if (!canAccess) throw Object.assign(new Error('发票文件不存在'), { statusCode: 404 });
    file.downloadCount = Number(file.downloadCount || 0) + 1;
    file.lastDownloadedAt = new Date().toISOString();
    if (request) {
      request.auditTrail = request.auditTrail || [];
      request.auditTrail.push({
        id: createId('audit'),
        action: 'invoice_file_downloaded',
        operator: identity.accountId || 'client',
        detail: `${scope === 'issuer' ? '接收端' : '客户端'}下载文件：${file.originalName}`,
        createdAt: new Date().toISOString()
      });
    }
    selected = { ...file };
    return selected;
  });
  return selected;
}

async function getInvoiceFileForPreview(identity, fileId, scope = 'client') {
  let selected;
  await updateBusinessState((store) => {
    store.invoiceFiles = store.invoiceFiles || [];
    const file = store.invoiceFiles.find((item) => item.id === fileId);
    if (!file) throw Object.assign(new Error('发票文件不存在'), { statusCode: 404 });
    const request = (store.invoiceRequests || []).find((item) => item.id === file.invoiceRequestId);
    const canAccess = scope === 'issuer'
      ? (identity.allTenants || file.tenantId === identity.tenantId)
      : (
        request
        && file.tenantId === identity.tenantId
        && request.accountId === identity.accountId
      );
    if (!canAccess) throw Object.assign(new Error('发票文件不存在'), { statusCode: 404 });
    if (request) {
      request.auditTrail = request.auditTrail || [];
      request.auditTrail.push({
        id: createId('audit'),
        action: 'invoice_file_previewed',
        operator: identity.accountId || 'client',
        detail: `${scope === 'issuer' ? '接收端' : '客户端'}预览文件：${file.originalName}`,
        createdAt: new Date().toISOString()
      });
    }
    selected = { ...file };
    return selected;
  });
  return selected;
}

function isPreviewableInvoiceFile(file) {
  return [
    'application/pdf',
    'image/jpeg',
    'image/png',
    'text/plain',
    'text/xml',
    'application/xml'
  ].includes(file.mimeType);
}

async function readStoredFile(file) {
  return getObjectBuffer(file);
}

module.exports = {
  bindAttachmentsToRequestInStore,
  getClientAttachment,
  getIssuerAttachment,
  getInvoiceFileForDownload,
  getInvoiceFileForPreview,
  listClientInvoiceFiles,
  listClientAttachments,
  listInvoiceFilesForRequest,
  listRequestAttachments,
  readStoredFile,
  isPreviewableInvoiceFile,
  uploadInvoiceFile,
  uploadAttachment
};
