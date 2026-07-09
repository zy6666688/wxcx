const config = require('./config');
const { assertRealIssuanceAllowed } = require('./product-mode');
const { appendAuditEventInStore } = require('./audit-event-service');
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
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'application/pdf': '.pdf',
  'application/ofd': '.ofd',
  'application/xml': '.xml',
  'text/xml': '.xml',
  'application/zip': '.zip'
};
const CLIENT_ATTACHMENT_ROLES = new Set([
  'customer_attachment',
  'business_license_ocr',
  'invoice_ocr_source'
]);

function assertClientAttachmentRole(role) {
  if (CLIENT_ATTACHMENT_ROLES.has(role)) return;
  if (role.startsWith('formal_invoice_') || role.startsWith('automation_') || role === 'archive_package') {
    assertRealIssuanceAllowed();
  }
  throw Object.assign(new Error('客户端附件角色不允许'), {
    statusCode: 400,
    code: 'CLIENT_ATTACHMENT_ROLE_FORBIDDEN'
  });
}

function startsWithBytes(buffer, bytes) {
  return buffer.length >= bytes.length && bytes.every((value, index) => buffer[index] === value);
}

function isTextContent(buffer) {
  if (!buffer.length || buffer.includes(0)) return false;
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
  let controls = 0;
  for (const value of sample) {
    if (value < 32 && ![9, 10, 13].includes(value)) controls += 1;
  }
  return controls / sample.length < 0.01;
}

function zipEntryNames(buffer) {
  const endSignature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const minimumEnd = Math.max(0, buffer.length - 22 - 0xffff);
  let endOffset = -1;
  for (let index = buffer.length - 22; index >= minimumEnd; index -= 1) {
    if (buffer.subarray(index, index + 4).equals(endSignature)) {
      endOffset = index;
      break;
    }
  }
  if (endOffset < 0 || endOffset + 22 > buffer.length) return [];
  const commentLength = buffer.readUInt16LE(endOffset + 20);
  if (endOffset + 22 + commentLength !== buffer.length) return [];
  const entryCount = buffer.readUInt16LE(endOffset + 10);
  const directorySize = buffer.readUInt32LE(endOffset + 12);
  const directoryOffset = buffer.readUInt32LE(endOffset + 16);
  if (directoryOffset + directorySize > endOffset) return [];
  const names = [];
  const signature = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  let offset = directoryOffset;
  for (let index = 0; index < entryCount; index += 1) {
    const entry = offset;
    if (entry + 46 > endOffset || !buffer.subarray(entry, entry + 4).equals(signature)) return [];
    const nameLength = buffer.readUInt16LE(entry + 28);
    const extraLength = buffer.readUInt16LE(entry + 30);
    const entryCommentLength = buffer.readUInt16LE(entry + 32);
    const end = entry + 46 + nameLength + extraLength + entryCommentLength;
    if (end > endOffset) return [];
    names.push(buffer.subarray(entry + 46, entry + 46 + nameLength).toString('utf8').replace(/\\/g, '/'));
    offset = end;
  }
  return offset === directoryOffset + directorySize ? names : [];
}

function contentMatchesMimeType(buffer, mimeType) {
  const zip = startsWithBytes(buffer, [0x50, 0x4b, 0x03, 0x04])
    || startsWithBytes(buffer, [0x50, 0x4b, 0x05, 0x06])
    || startsWithBytes(buffer, [0x50, 0x4b, 0x07, 0x08]);
  const ole = startsWithBytes(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  if (mimeType === 'image/jpeg') return startsWithBytes(buffer, [0xff, 0xd8, 0xff]);
  if (mimeType === 'image/png') return startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (mimeType === 'application/pdf') return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  if (mimeType === 'application/zip') return zip;
  if (mimeType === 'application/ofd') {
    return zip && zipEntryNames(buffer).some((name) => name.toLowerCase() === 'ofd.xml');
  }
  if (mimeType === 'application/vnd.ms-excel' || mimeType === 'application/msword') return ole;
  if (mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    const names = zip ? zipEntryNames(buffer).map((name) => name.toLowerCase()) : [];
    return names.includes('[content_types].xml') && names.some((name) => name.startsWith('xl/'));
  }
  if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    const names = zip ? zipEntryNames(buffer).map((name) => name.toLowerCase()) : [];
    return names.includes('[content_types].xml') && names.some((name) => name.startsWith('word/'));
  }
  if (mimeType === 'application/xml' || mimeType === 'text/xml') {
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '').trimStart();
    return isTextContent(buffer) && text.startsWith('<');
  }
  if (['text/plain', 'text/csv', 'text/tab-separated-values'].includes(mimeType)) return isTextContent(buffer);
  if (mimeType === 'audio/mpeg') {
    return buffer.subarray(0, 3).toString('ascii') === 'ID3'
      || (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0);
  }
  if (mimeType === 'audio/mp4' || mimeType === 'audio/x-m4a') {
    return buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  if (mimeType === 'audio/aac') {
    return buffer.subarray(0, 4).toString('ascii') === 'ADIF'
      || (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0);
  }
  if (mimeType === 'audio/wav') {
    return buffer.length >= 12
      && buffer.subarray(0, 4).toString('ascii') === 'RIFF'
      && buffer.subarray(8, 12).toString('ascii') === 'WAVE';
  }
  return false;
}

function assertFileContentType(buffer, mimeType) {
  if (contentMatchesMimeType(buffer, mimeType)) return;
  throw Object.assign(new Error('文件内容与声明类型不匹配'), {
    statusCode: 400,
    code: 'FILE_CONTENT_TYPE_MISMATCH'
  });
}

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
  const role = cleanText(input.role || 'customer_attachment', 80);
  assertClientAttachmentRole(role);
  const mimeType = cleanText(input.mimeType, 80);
  const extension = ALLOWED_MIME_TYPES[mimeType];
  if (!extension) {
    throw Object.assign(new Error('仅支持 Excel、CSV、TSV、Word、PDF、图片、音频、TXT、XML 和 OFD 附件'), { statusCode: 400 });
  }

  const buffer = parseUploadBuffer(input);
  if (!buffer.length) {
    throw Object.assign(new Error('附件内容不能为空'), { statusCode: 400 });
  }
  assertFileContentType(buffer, mimeType);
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
    role,
    tenantId: identity.tenantId
  });

  const id = createId('attachment');
  const object = await putObject({
    id,
    tenantId: identity.tenantId,
    role,
    mimeType,
    originalName: input.fileName,
    buffer
  });

  const attachment = await updateBusinessState((store) => {
    const created = {
      id,
      tenantId: identity.tenantId,
      accountId: identity.accountId,
      requestId: '',
      fileName: object.originalName,
      mimeType,
      size: buffer.length,
      storagePath: object.storagePath,
      objectKey: object.objectKey,
      storageProvider: object.storageProvider,
      sha256: object.sha256,
      role,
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
    appendAuditEventInStore(store, {
      tenantId: created.tenantId,
      accountId: identity.accountId,
      actorRole: (identity.roles || [])[0] || 'tenant_owner',
      action: 'attachment_uploaded',
      targetType: 'attachment',
      targetId: created.id,
      requestId: identity.requestId,
      metadata: {
        role: created.role,
        mimeType: created.mimeType,
        size: created.size,
        sha256: created.sha256,
        scanStatus: created.scanStatus,
        storageProvider: created.storageProvider
      }
    });
    return created;
  });

  return serializeAttachment(attachment);
}

async function listClientAttachments(identity, options = {}) {
  const store = await readBusinessState();
  if (options.requestId && !(store.invoiceRequests || []).some((item) => (
    item.id === options.requestId
    && item.tenantId === identity.tenantId
    && item.accountId === identity.accountId
  ))) return [];
  return store.attachments
    .filter((item) => item.tenantId === identity.tenantId && item.accountId === identity.accountId)
    .filter((item) => !options.requestId || item.requestId === options.requestId)
    .map(serializeAttachment);
}

async function listRequestAttachments(requestId) {
  const store = await readBusinessState();
  const request = (store.invoiceRequests || []).find((item) => item.id === requestId);
  if (!request) return [];
  return store.attachments
    .filter((item) => (
      item.requestId === request.id
      && item.tenantId === request.tenantId
      && item.accountId === request.accountId
    ))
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
  return updateBusinessState((store) => {
    const attachment = store.attachments.find(
      (item) => item.id === attachmentId
        && item.tenantId === identity.tenantId
        && item.accountId === identity.accountId
    );
    if (!attachment) {
      throw Object.assign(new Error('附件不存在'), { statusCode: 404 });
    }
    appendAuditEventInStore(store, {
      tenantId: attachment.tenantId,
      accountId: identity.accountId,
      actorRole: (identity.roles || [])[0] || 'tenant_owner',
      action: 'attachment_downloaded',
      targetType: 'attachment',
      targetId: attachment.id,
      requestId: identity.requestId,
      metadata: { scope: 'client', role: attachment.role || '', sha256: attachment.sha256 || '' }
    });
    return { ...attachment };
  });
}

async function getIssuerAttachment(identity, attachmentId) {
  return updateBusinessState((store) => {
    const attachment = store.attachments.find((item) => (
      item.id === attachmentId
      && (identity.allTenants || item.tenantId === identity.tenantId)
    ));
    if (!attachment) {
      throw Object.assign(new Error('附件不存在'), { statusCode: 404 });
    }
    appendAuditEventInStore(store, {
      tenantId: attachment.tenantId,
      accountId: identity.accountId,
      actorRole: (identity.roles || [])[0] || 'issuer',
      action: 'attachment_downloaded',
      targetType: 'attachment',
      targetId: attachment.id,
      requestId: identity.requestId,
      metadata: { scope: 'issuer', role: attachment.role || '', sha256: attachment.sha256 || '' }
    });
    return { ...attachment };
  });
}

function assertFormalRole(role) {
  const allowed = [
    'automation_login_evidence',
    'automation_precheck_evidence',
    'automation_result_evidence',
    'automation_red_confirmation_evidence',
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
  if (role.startsWith('formal_invoice_') || role === 'archive_package') assertRealIssuanceAllowed();
  const buffer = parseUploadBuffer(input);
  const id = createId('invoice_file');
  const mimeType = cleanText(input.mimeType || 'application/pdf', 80);
  if (!ALLOWED_INVOICE_FILE_MIME_TYPES[mimeType]) {
    const error = new Error('正式发票文件仅支持 PDF、OFD、XML 和 ZIP');
    error.statusCode = 400;
    error.code = 'FILE_TYPE_INVALID';
    throw error;
  }
  assertFileContentType(buffer, mimeType);
  const requestStore = await readBusinessState();
  const requestSnapshot = (requestStore.invoiceRequests || []).find((item) => item.id === requestId);
  if (!requestSnapshot || (!identity.allTenants && requestSnapshot.tenantId !== identity.tenantId)) {
    throw Object.assign(new Error('开票申请不存在'), { statusCode: 404 });
  }
  if (role !== 'preview_invoice') assertRealIssuanceAllowed(requestSnapshot);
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
    if (role !== 'preview_invoice') assertRealIssuanceAllowed(request);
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
    if (role.startsWith('formal_invoice_') || role === 'archive_package') {
      request.formalInvoiceFileIds = Array.from(new Set([
        ...(request.formalInvoiceFileIds || []),
        file.id
      ]));
    }
    if (!request.formalInvoiceUrl && role.startsWith('formal_invoice_')) {
      request.formalInvoiceUrl = getDownloadUrl(file);
    }
    request.updatedAt = new Date().toISOString();
    appendAuditEventInStore(store, {
      tenantId: file.tenantId,
      accountId: identity.accountId,
      actorRole: (identity.roles || [])[0] || 'issuer',
      action: 'invoice_file_uploaded',
      targetType: 'invoice_file',
      targetId: file.id,
      requestId: identity.requestId,
      metadata: {
        invoiceRequestId: request.id,
        role: file.role,
        mimeType: file.mimeType,
        size: file.size,
        sha256: file.sha256,
        scanStatus: file.scanStatus
      }
    });
    return file;
  }, {
    directScope: {
      tenantId: requestSnapshot.tenantId,
      requestId,
      readCollections: ['invoiceRequests', 'invoiceFiles'],
      writeCollections: ['invoiceRequests', 'invoiceFiles', 'auditEvents']
    }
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
    .filter((file) => file.invoiceRequestId === requestId
      && !file.role.startsWith('automation_')
      && (!file.automationPending || request.status === 'issued'))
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
        && !file.role.startsWith('automation_')
        && (!file.automationPending || request.status === 'issued')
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
    appendAuditEventInStore(store, {
      tenantId: file.tenantId,
      accountId: identity.accountId,
      actorRole: (identity.roles || [])[0] || (scope === 'issuer' ? 'issuer' : 'tenant_owner'),
      action: 'invoice_file_downloaded',
      targetType: 'invoice_file',
      targetId: file.id,
      requestId: identity.requestId,
      metadata: { invoiceRequestId: file.invoiceRequestId, role: file.role, scope, sha256: file.sha256 }
    });
    selected = { ...file };
    return selected;
  }, identity.allTenants ? {} : {
    directScope: {
      tenantId: identity.tenantId,
      readCollections: ['invoiceRequests', 'invoiceFiles'],
      writeCollections: ['invoiceRequests', 'invoiceFiles', 'auditEvents']
    }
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
        && !file.role.startsWith('automation_')
        && (!file.automationPending || request.status === 'issued')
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
    appendAuditEventInStore(store, {
      tenantId: file.tenantId,
      accountId: identity.accountId,
      actorRole: (identity.roles || [])[0] || (scope === 'issuer' ? 'issuer' : 'tenant_owner'),
      action: 'invoice_file_previewed',
      targetType: 'invoice_file',
      targetId: file.id,
      requestId: identity.requestId,
      metadata: { invoiceRequestId: file.invoiceRequestId, role: file.role, scope, sha256: file.sha256 }
    });
    selected = { ...file };
    return selected;
  }, identity.allTenants ? {} : {
    directScope: {
      tenantId: identity.tenantId,
      readCollections: ['invoiceRequests', 'invoiceFiles'],
      writeCollections: ['invoiceRequests', 'auditEvents']
    }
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
