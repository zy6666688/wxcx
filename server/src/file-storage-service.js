const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const config = require('./config');

const ROLE_EXTENSIONS = {
  customer_attachment: '',
  business_license_ocr: '',
  invoice_ocr_source: '',
  preview_invoice: '',
  formal_invoice_pdf: '.pdf',
  formal_invoice_ofd: '.ofd',
  formal_invoice_xml: '.xml',
  archive_package: '.zip'
};

const MIME_EXTENSIONS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'application/ofd': '.ofd',
  'application/xml': '.xml',
  'text/xml': '.xml',
  'application/zip': '.zip'
};

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function cleanSegment(value, fallback = 'default') {
  const normalized = String(value || fallback)
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 120);
  return normalized || fallback;
}

function cleanFileName(value) {
  const normalized = String(value || 'file')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .trim();
  return (normalized || 'file').slice(0, 160);
}

function extensionFor(role, mimeType, originalName) {
  const roleExtension = ROLE_EXTENSIONS[role];
  const byMime = MIME_EXTENSIONS[mimeType] || '';
  const byName = path.extname(cleanFileName(originalName)).slice(0, 12);
  return roleExtension || byMime || byName || '.bin';
}

function ensureRole(role) {
  if (!Object.prototype.hasOwnProperty.call(ROLE_EXTENSIONS, role)) {
    const error = new Error('不支持的文件角色');
    error.statusCode = 400;
    error.code = 'FILE_ROLE_INVALID';
    throw error;
  }
}

function ensureProviderReady() {
  if (config.fileStorageProvider === 'local') return;
  if (config.fileStorageProvider === 's3') {
    const missing = [
      ['S3_ENDPOINT', config.s3Endpoint],
      ['S3_BUCKET', config.s3Bucket],
      ['S3_ACCESS_KEY_ID', config.s3AccessKeyId],
      ['S3_SECRET_ACCESS_KEY', config.s3SecretAccessKey]
    ].filter(([, value]) => !String(value || '').trim()).map(([name]) => name);
    if (missing.length) {
      const error = new Error(`对象存储配置缺失：${missing.join(', ')}`);
      error.statusCode = 503;
      error.code = 'OBJECT_STORAGE_NOT_CONFIGURED';
      throw error;
    }
    return;
  }
  const error = new Error(`不支持的文件存储方式：${config.fileStorageProvider}`);
  error.statusCode = 503;
  error.code = 'OBJECT_STORAGE_PROVIDER_INVALID';
  throw error;
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hmac(key, value, encoding) {
  return crypto.createHmac('sha256', key).update(value).digest(encoding);
}

function encodeObjectKey(objectKey) {
  return String(objectKey || '')
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function s3ObjectUrl(objectKey) {
  const endpoint = String(config.s3Endpoint || '').replace(/\/+$/, '');
  return new URL(`${endpoint}/${encodeURIComponent(config.s3Bucket)}/${encodeObjectKey(objectKey)}`);
}

function signS3Request(method, url, payloadHash, extraHeaders = {}) {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = config.s3Region || 'us-east-1';
  const service = 's3';
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const headers = {
    host: url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...extraHeaders
  };
  const signedHeaderNames = Object.keys(headers)
    .map((key) => key.toLowerCase())
    .sort();
  const canonicalHeaders = signedHeaderNames
    .map((name) => `${name}:${String(headers[name] || headers[Object.keys(headers).find((key) => key.toLowerCase() === name)]).trim()}\n`)
    .join('');
  const canonicalRequest = [
    method,
    url.pathname,
    url.search ? url.search.slice(1) : '',
    canonicalHeaders,
    signedHeaderNames.join(';'),
    payloadHash
  ].join('\n');
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest)
  ].join('\n');
  const signingKey = hmac(
    hmac(
      hmac(
        hmac(`AWS4${config.s3SecretAccessKey}`, dateStamp),
        region
      ),
      service
    ),
    'aws4_request'
  );
  const signature = hmac(signingKey, stringToSign, 'hex');
  return {
    ...headers,
    Authorization: `AWS4-HMAC-SHA256 Credential=${config.s3AccessKeyId}/${credentialScope}, SignedHeaders=${signedHeaderNames.join(';')}, Signature=${signature}`
  };
}

async function putS3Object(objectKey, buffer, mimeType) {
  const url = s3ObjectUrl(objectKey);
  const payloadHash = sha256Hex(buffer);
  const headers = signS3Request('PUT', url, payloadHash, {
    'content-type': mimeType || 'application/octet-stream'
  });
  const response = await fetch(url, { method: 'PUT', headers, body: buffer });
  if (!response.ok) {
    const error = new Error(`对象存储上传失败：${response.status} ${await response.text()}`);
    error.statusCode = 503;
    error.code = 'OBJECT_STORAGE_UPLOAD_FAILED';
    throw error;
  }
}

async function getS3Object(objectKey) {
  const url = s3ObjectUrl(objectKey);
  const payloadHash = sha256Hex('');
  const headers = signS3Request('GET', url, payloadHash);
  const response = await fetch(url, { method: 'GET', headers });
  if (!response.ok) {
    const error = new Error(`对象存储下载失败：${response.status} ${await response.text()}`);
    error.statusCode = 503;
    error.code = 'OBJECT_STORAGE_DOWNLOAD_FAILED';
    throw error;
  }
  return Buffer.from(await response.arrayBuffer());
}

async function putObject(input = {}) {
  const role = String(input.role || 'customer_attachment').trim();
  ensureRole(role);
  ensureProviderReady();
  const buffer = Buffer.isBuffer(input.buffer) ? input.buffer : Buffer.from(input.buffer || '');
  const id = input.id || createId('file');
  const tenantId = cleanSegment(input.tenantId);
  const date = new Date().toISOString().slice(0, 10);
  const extension = extensionFor(role, input.mimeType, input.originalName);
  const objectKey = [
    tenantId,
    cleanSegment(role),
    date,
    `${cleanSegment(id)}${extension}`
  ].join('/');
  const storagePath = path.join(config.localStorageDir, ...objectKey.split('/'));
  if (config.fileStorageProvider === 'local') {
    await fs.mkdir(path.dirname(storagePath), { recursive: true });
    await fs.writeFile(storagePath, buffer);
  } else if (config.fileStorageProvider === 's3') {
    await putS3Object(objectKey, buffer, input.mimeType);
  }
  return {
    id,
    objectKey,
    storagePath: config.fileStorageProvider === 'local' ? storagePath : '',
    storageProvider: config.fileStorageProvider,
    originalName: cleanFileName(input.originalName),
    mimeType: String(input.mimeType || 'application/octet-stream'),
    size: buffer.length,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex')
  };
}

async function getObjectBuffer(file) {
  if (file.storageProvider === 's3') {
    ensureProviderReady();
    return getS3Object(file.objectKey);
  }
  const storagePath = file.storagePath || path.join(config.localStorageDir, ...String(file.objectKey || '').split('/'));
  return fs.readFile(storagePath);
}

function getDownloadUrl(file) {
  return `/v1/invoice-files/${encodeURIComponent(file.id)}/download`;
}

module.exports = {
  MIME_EXTENSIONS,
  ROLE_EXTENSIONS,
  getDownloadUrl,
  getObjectBuffer,
  putObject
};
