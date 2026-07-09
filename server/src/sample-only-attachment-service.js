'use strict';

const config = require('./config');
const { appendAuditEventInStore } = require('./audit-event-service');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { getObjectBuffer, putObject } = require('./file-storage-service');
const { scanFileBuffer } = require('./file-scan-service');
const { isProductionSampleOnly } = require('./product-mode');

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'application/pdf',
  'text/plain',
  'text/csv',
  'text/tab-separated-values',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
]);
const ALLOWED_ROLES = new Set([
  'customer_attachment'
]);
const MAX_ATTACHMENTS_PER_REQUEST = 10;
const MAX_ATTACHMENTS = 10000;

function createId() {
  return `attachment_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function cleanText(value, maxLength) {
  return String(value || '').trim().slice(0, maxLength);
}

function parseBase64(input) {
  const value = String(input || '').trim();
  if (!value) throw Object.assign(new Error('附件内容不能为空'), { statusCode: 400 });
  const raw = value.replace(/^data:[^;]+;base64,/, '').replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
    throw Object.assign(new Error('附件 Base64 格式不正确'), {
      statusCode: 400,
      code: 'ATTACHMENT_BASE64_INVALID'
    });
  }
  return Buffer.from(raw, 'base64');
}

function parseUploadBuffer(input = {}) {
  return Buffer.isBuffer(input.buffer) ? input.buffer : parseBase64(input.contentBase64);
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
    if (offset + 46 > endOffset || !buffer.subarray(offset, offset + 4).equals(signature)) return [];
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentSize = buffer.readUInt16LE(offset + 32);
    const end = offset + 46 + nameLength + extraLength + commentSize;
    if (end > endOffset) return [];
    names.push(buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8').replace(/\\/g, '/'));
    offset = end;
  }
  return offset === directoryOffset + directorySize ? names : [];
}

function contentMatchesMimeType(buffer, mimeType) {
  if (mimeType === 'image/jpeg') return startsWithBytes(buffer, [0xff, 0xd8, 0xff]);
  if (mimeType === 'image/png') return startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (mimeType === 'application/pdf') return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  if (['text/plain', 'text/csv', 'text/tab-separated-values'].includes(mimeType)) return isTextContent(buffer);
  const ole = startsWithBytes(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  if (mimeType === 'application/vnd.ms-excel' || mimeType === 'application/msword') return ole;
  const zip = startsWithBytes(buffer, [0x50, 0x4b, 0x03, 0x04])
    || startsWithBytes(buffer, [0x50, 0x4b, 0x05, 0x06])
    || startsWithBytes(buffer, [0x50, 0x4b, 0x07, 0x08]);
  const names = zip ? zipEntryNames(buffer).map((name) => name.toLowerCase()) : [];
  if (mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    return names.includes('[content_types].xml') && names.some((name) => name.startsWith('xl/'));
  }
  if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return names.includes('[content_types].xml') && names.some((name) => name.startsWith('word/'));
  }
  return false;
}

function assertUploadAllowed(input, buffer) {
  const role = cleanText(input.role || 'customer_attachment', 80);
  if (!ALLOWED_ROLES.has(role)) {
    throw Object.assign(new Error('样票版不允许该附件角色'), {
      statusCode: 400,
      code: 'CLIENT_ATTACHMENT_ROLE_FORBIDDEN'
    });
  }
  const mimeType = cleanText(input.mimeType, 80);
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw Object.assign(new Error('样票版仅支持图片、PDF、Office 和文本业务附件'), {
      statusCode: 400,
      code: 'ATTACHMENT_TYPE_FORBIDDEN'
    });
  }
  if (!buffer.length || !contentMatchesMimeType(buffer, mimeType)) {
    throw Object.assign(new Error('文件内容与声明类型不匹配'), {
      statusCode: 400,
      code: 'FILE_CONTENT_TYPE_MISMATCH'
    });
  }
  return { role, mimeType };
}

function retentionUntil(days = config.fileRetentionDays) {
  const value = Number(days || 0);
  return Number.isFinite(value) && value > 0
    ? new Date(Date.now() + value * 86400000).toISOString()
    : '';
}

async function tenantPolicy(tenantId) {
  const store = await readBusinessState();
  const settings = (store.tenantSettings || {})[tenantId] || {};
  const configuredMax = Number(settings.uploadPolicy?.maxAttachmentBytes || config.maxAttachmentBytes);
  return {
    retentionDays: Number(settings.fileRetentionDays || config.fileRetentionDays),
    maxBytes: Number.isFinite(configuredMax) && configuredMax > 0 ? configuredMax : 10 * 1024 * 1024
  };
}

function assertScanned(attachment) {
  if (!isProductionSampleOnly() || attachment.scanStatus === 'clean') return;
  throw Object.assign(new Error('附件尚未通过病毒扫描'), {
    statusCode: 409,
    code: 'ATTACHMENT_SCAN_REQUIRED'
  });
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

async function uploadAttachment(identity, input = {}) {
  const buffer = parseUploadBuffer(input);
  const { role, mimeType } = assertUploadAllowed(input, buffer);
  const policy = await tenantPolicy(identity.tenantId);
  if (buffer.length > policy.maxBytes) {
    throw Object.assign(new Error('附件超过租户上传大小限制'), { statusCode: 413, code: 'ATTACHMENT_TOO_LARGE' });
  }
  const scan = await scanFileBuffer(buffer, {
    fileName: input.fileName,
    mimeType,
    role,
    tenantId: identity.tenantId
  });
  const id = createId();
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
      retentionUntil: retentionUntil(input.retentionDays || policy.retentionDays),
      createdAt: new Date().toISOString()
    };
    store.attachments = Array.isArray(store.attachments) ? store.attachments : [];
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
  return (store.attachments || [])
    .filter((item) => item.tenantId === identity.tenantId && item.accountId === identity.accountId)
    .filter((item) => !options.requestId || item.requestId === options.requestId)
    .filter((item) => !isProductionSampleOnly() || item.scanStatus === 'clean')
    .map(serializeAttachment);
}

async function listRequestAttachments(requestId) {
  const store = await readBusinessState();
  const request = (store.invoiceRequests || []).find((item) => item.id === requestId);
  if (!request) return [];
  return (store.attachments || [])
    .filter((item) => item.requestId === request.id
      && item.tenantId === request.tenantId
      && item.accountId === request.accountId)
    .filter((item) => !isProductionSampleOnly() || item.scanStatus === 'clean')
    .map(serializeAttachment);
}

function bindAttachmentsToRequestInStore(store, request, attachmentIds = []) {
  const ids = [...new Set((Array.isArray(attachmentIds) ? attachmentIds : [])
    .map((id) => String(id || '').trim())
    .filter(Boolean))]
    .slice(0, MAX_ATTACHMENTS_PER_REQUEST);
  const boundIds = [];
  (store.attachments || []).forEach((attachment) => {
    if (!ids.includes(attachment.id)) return;
    if (attachment.tenantId !== request.tenantId || attachment.accountId !== request.accountId) return;
    if (attachment.requestId && attachment.requestId !== request.id) return;
    assertScanned(attachment);
    attachment.requestId = request.id;
    boundIds.push(attachment.id);
  });
  request.attachmentIds = boundIds;
  return boundIds;
}

function findAttachment(store, identity, attachmentId, issuer) {
  const attachment = (store.attachments || []).find((item) => item.id === attachmentId
    && (issuer
      ? (identity.allTenants || item.tenantId === identity.tenantId)
      : (item.tenantId === identity.tenantId && item.accountId === identity.accountId)));
  if (!attachment) throw Object.assign(new Error('附件不存在'), { statusCode: 404, code: 'ATTACHMENT_NOT_FOUND' });
  assertScanned(attachment);
  return attachment;
}

async function readAttachment(identity, attachmentId, issuer) {
  return updateBusinessState((store) => {
    const attachment = findAttachment(store, identity, attachmentId, issuer);
    appendAuditEventInStore(store, {
      tenantId: attachment.tenantId,
      accountId: identity.accountId,
      actorRole: (identity.roles || [])[0] || (issuer ? 'issuer' : 'tenant_owner'),
      action: 'attachment_downloaded',
      targetType: 'attachment',
      targetId: attachment.id,
      requestId: identity.requestId,
      metadata: { scope: issuer ? 'issuer' : 'client', role: attachment.role || '', sha256: attachment.sha256 || '' }
    });
    return { ...attachment };
  });
}

function getClientAttachment(identity, attachmentId) {
  return readAttachment(identity, attachmentId, false);
}

function getIssuerAttachment(identity, attachmentId) {
  return readAttachment(identity, attachmentId, true);
}

function readStoredFile(file) {
  assertScanned(file);
  return getObjectBuffer(file);
}

module.exports = {
  assertUploadAllowed,
  bindAttachmentsToRequestInStore,
  getClientAttachment,
  getIssuerAttachment,
  listClientAttachments,
  listRequestAttachments,
  readStoredFile,
  uploadAttachment
};
