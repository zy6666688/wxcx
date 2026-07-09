const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const config = require('./config');

const ROLE_EXTENSIONS = {
  customer_attachment: '',
  business_license_ocr: '',
  invoice_ocr_source: '',
  preview_invoice: '',
  automation_login_evidence: '',
  automation_precheck_evidence: '',
  automation_result_evidence: '',
  automation_red_confirmation_evidence: '',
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
  const url = new URL(endpoint);
  if (config.s3ForcePathStyle) {
    url.pathname = `/${encodeURIComponent(config.s3Bucket)}/${encodeObjectKey(objectKey)}`;
  } else {
    url.hostname = `${config.s3Bucket}.${url.hostname}`;
    url.pathname = `/${encodeObjectKey(objectKey)}`;
  }
  return url;
}

function encodeQueryValue(value) {
  return encodeURIComponent(String(value || ''))
    .replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function s3BucketUrl(query = {}) {
  const endpoint = String(config.s3Endpoint || '').replace(/\/+$/, '');
  const url = new URL(endpoint);
  if (config.s3ForcePathStyle) {
    url.pathname = `/${encodeURIComponent(config.s3Bucket)}`;
  } else {
    url.hostname = `${config.s3Bucket}.${url.hostname}`;
    url.pathname = '/';
  }
  const canonicalQuery = Object.entries(query)
    .filter(([, value]) => value !== undefined && value !== null && String(value) !== '')
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${encodeQueryValue(key)}=${encodeQueryValue(value)}`)
    .join('&');
  url.search = canonicalQuery;
  return url;
}

function decodeXmlText(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function xmlValue(xml, name) {
  const match = String(xml || '').match(new RegExp(`<${name}>([\\s\\S]*?)<\\/${name}>`, 'i'));
  return match ? decodeXmlText(match[1]) : '';
}

function parseListObjectsV2(xml) {
  const contents = [...String(xml || '').matchAll(/<Contents>([\s\S]*?)<\/Contents>/gi)].map((match) => {
    const encodedKey = xmlValue(match[1], 'Key');
    let key = encodedKey;
    try { key = decodeURIComponent(encodedKey); } catch (_) { /* Keep the original key for a fail-closed inventory. */ }
    return {
      key,
      size: Number(xmlValue(match[1], 'Size') || 0),
      etag: xmlValue(match[1], 'ETag').replace(/^"|"$/g, '')
    };
  });
  const encodedToken = xmlValue(xml, 'NextContinuationToken');
  let nextContinuationToken = encodedToken;
  try { nextContinuationToken = decodeURIComponent(encodedToken); } catch (_) { /* Keep the opaque token unchanged. */ }
  return {
    contents,
    truncated: /^true$/i.test(xmlValue(xml, 'IsTruncated')),
    nextContinuationToken
  };
}

async function listS3Objects(prefix = '') {
  ensureProviderReady();
  if (config.fileStorageProvider !== 's3') {
    throw Object.assign(new Error('对象清单仅支持 S3/COS 存储'), { code: 'OBJECT_STORAGE_LIST_UNSUPPORTED' });
  }
  const objects = [];
  let continuationToken = '';
  do {
    const url = s3BucketUrl({
      ...(continuationToken ? { 'continuation-token': continuationToken } : {}),
      'encoding-type': 'url',
      'list-type': '2',
      'max-keys': '1000',
      ...(prefix ? { prefix } : {})
    });
    const headers = signS3Request('GET', url, sha256Hex(''));
    const response = await fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(15000) });
    const body = await response.text();
    if (!response.ok) {
      throw Object.assign(new Error(`对象存储清单读取失败：${response.status}`), {
        statusCode: 503,
        code: 'OBJECT_STORAGE_LIST_FAILED'
      });
    }
    const page = parseListObjectsV2(body);
    objects.push(...page.contents);
    if (objects.length > 100000) {
      throw Object.assign(new Error('对象存储清单超过安全上限'), { code: 'OBJECT_STORAGE_LIST_TOO_LARGE' });
    }
    continuationToken = page.truncated ? page.nextContinuationToken : '';
    if (page.truncated && !continuationToken) {
      throw Object.assign(new Error('对象存储分页响应缺少 continuation token'), { code: 'OBJECT_STORAGE_LIST_INVALID' });
    }
  } while (continuationToken);
  return objects.sort((left, right) => left.key.localeCompare(right.key));
}

async function getObjectInventory(prefix = '') {
  const objects = await listS3Objects(prefix);
  const entries = objects.map((item) => `${item.key}:${item.size}:${item.etag}`);
  const target = objectStorageTargetFingerprints(prefix);
  return {
    objectCount: objects.length,
    inventorySha256: sha256Hex(entries.join('\n')),
    capturedAt: new Date().toISOString(),
    ...target
  };
}

async function probeObjectStorageAccess(options = {}) {
  const timeoutMs = Math.max(500, Math.min(Number(options.timeoutMs || 2500), 5000));
  const fetchImpl = options.fetchImpl || fetch;
  try {
    ensureProviderReady();
    if (config.fileStorageProvider !== 's3') {
      return { ok: false, code: 'OBJECT_STORAGE_RUNTIME_PROVIDER_INVALID' };
    }
    const url = s3BucketUrl({ 'list-type': '2', 'max-keys': '1' });
    const headers = signS3Request('GET', url, sha256Hex(''));
    const response = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs)
    });
    const body = await response.text();
    if (!response.ok || !/<ListBucketResult(?:\s|>)/i.test(body)) {
      return {
        ok: false,
        code: 'OBJECT_STORAGE_RUNTIME_PROBE_FAILED',
        statusCode: response.status
      };
    }
    return {
      ok: true,
      provider: 's3',
      statusCode: response.status,
      checkedAt: new Date().toISOString()
    };
  } catch (error) {
    return {
      ok: false,
      code: error.code || (error.name === 'TimeoutError'
        ? 'OBJECT_STORAGE_RUNTIME_TIMEOUT'
        : 'OBJECT_STORAGE_RUNTIME_UNAVAILABLE'),
      message: error.message
    };
  }
}

function objectStorageTargetFingerprints(prefix = '', settings = config) {
  const endpoint = new URL(String(settings.s3Endpoint || ''));
  const bucket = String(settings.s3Bucket || '').trim();
  const region = String(settings.s3Region || '').trim();
  if (!bucket || !region || !['http:', 'https:'].includes(endpoint.protocol)) {
    throw Object.assign(new Error('S3/COS target is incomplete'), {
      code: 'OBJECT_STORAGE_TARGET_INVALID'
    });
  }
  return {
    bucketFingerprint: sha256Hex(`${endpoint.origin}\0${bucket}\0${region}`),
    prefixFingerprint: sha256Hex(String(prefix || ''))
  };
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
    'content-type': mimeType || 'application/octet-stream',
    ...(config.s3ServerSideEncryption ? { 'x-amz-server-side-encryption': config.s3ServerSideEncryption } : {})
  });
  const response = await fetch(url, { method: 'PUT', headers, body: buffer });
  if (!response.ok) {
    const error = new Error(`对象存储上传失败：${response.status} ${await response.text()}`);
    error.statusCode = 503;
    error.code = 'OBJECT_STORAGE_UPLOAD_FAILED';
    throw error;
  }
}

async function deleteS3Object(objectKey) {
  const url = s3ObjectUrl(objectKey);
  const headers = signS3Request('DELETE', url, sha256Hex(''));
  const response = await fetch(url, { method: 'DELETE', headers });
  if (!response.ok && response.status !== 404) {
    const error = new Error(`对象存储删除失败：${response.status} ${await response.text()}`);
    error.statusCode = 503;
    error.code = 'OBJECT_STORAGE_DELETE_FAILED';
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

async function headS3Object(objectKey) {
  const url = s3ObjectUrl(objectKey);
  const headers = signS3Request('HEAD', url, sha256Hex(''));
  const response = await fetch(url, { method: 'HEAD', headers });
  if (!response.ok) {
    const error = new Error(`对象存储元数据读取失败：${response.status}`);
    error.statusCode = 503;
    error.code = 'OBJECT_STORAGE_METADATA_FAILED';
    throw error;
  }
  return {
    serverSideEncryption: response.headers.get('x-amz-server-side-encryption')
      || response.headers.get('x-cos-server-side-encryption')
      || ''
  };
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

async function deleteObject(file) {
  if (file.storageProvider === 's3') {
    ensureProviderReady();
    return deleteS3Object(file.objectKey);
  }
  const storagePath = file.storagePath || path.join(config.localStorageDir, ...String(file.objectKey || '').split('/'));
  await fs.rm(storagePath, { force: true });
}

async function getUnsignedObjectStatus(file) {
  if (file.storageProvider !== 's3') return 0;
  return fetch(s3ObjectUrl(file.objectKey), { method: 'GET' }).then((response) => response.status).catch(() => 0);
}

async function getObjectMetadata(file) {
  if (file.storageProvider !== 's3') return { serverSideEncryption: '' };
  ensureProviderReady();
  return headS3Object(file.objectKey);
}

function getDownloadUrl(file) {
  return `/v1/invoice-files/${encodeURIComponent(file.id)}/download`;
}

module.exports = {
  MIME_EXTENSIONS,
  ROLE_EXTENSIONS,
  deleteObject,
  getDownloadUrl,
  getObjectInventory,
  getObjectBuffer,
  getObjectMetadata,
  getUnsignedObjectStatus,
  objectStorageTargetFingerprints,
  parseListObjectsV2,
  probeObjectStorageAccess,
  putObject
};
