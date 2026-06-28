const MAX_BODY_BYTES = 16 * 1024 * 1024;

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Admin-Key, X-Agent-Token',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS'
  });
  response.end(JSON.stringify(data));
}

function readBodyBuffer(request, options = {}) {
  const limit = Number(options.limit || MAX_BODY_BYTES);
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('上传内容过大'), { statusCode: 413 }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

async function readJson(request, options = {}) {
  const buffer = await readBodyBuffer(request, options);
  if (!buffer.length) return {};
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch (error) {
    throw Object.assign(new Error('JSON 格式不正确'), { statusCode: 400 });
  }
}

async function readText(request, options = {}) {
  return (await readBodyBuffer(request, options)).toString('utf8');
}

function parseContentDisposition(value) {
  const result = {};
  String(value || '').split(';').forEach((part) => {
    const [rawKey, ...rawValue] = part.trim().split('=');
    const key = String(rawKey || '').trim().toLowerCase();
    if (!key) return;
    let fieldValue = rawValue.join('=').trim();
    if (fieldValue.startsWith('"') && fieldValue.endsWith('"')) {
      fieldValue = fieldValue.slice(1, -1).replace(/\\"/g, '"');
    }
    result[key] = fieldValue;
  });
  return result;
}

function headerMap(rawHeaders) {
  return Object.fromEntries(
    String(rawHeaders || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const index = line.indexOf(':');
        if (index < 0) return ['', ''];
        return [
          line.slice(0, index).trim().toLowerCase(),
          line.slice(index + 1).trim()
        ];
      })
      .filter(([key]) => key)
  );
}

function parseMultipartBuffer(buffer, boundary) {
  const delimiter = Buffer.from(`--${boundary}`);
  const parts = [];
  let cursor = 0;
  while (cursor < buffer.length) {
    const start = buffer.indexOf(delimiter, cursor);
    if (start < 0) break;
    const bodyStart = start + delimiter.length;
    if (buffer.slice(bodyStart, bodyStart + 2).toString('latin1') === '--') break;
    let partStart = bodyStart;
    if (buffer.slice(partStart, partStart + 2).toString('latin1') === '\r\n') partStart += 2;
    const next = buffer.indexOf(delimiter, partStart);
    if (next < 0) break;
    let partEnd = next;
    if (buffer.slice(partEnd - 2, partEnd).toString('latin1') === '\r\n') partEnd -= 2;
    parts.push(buffer.slice(partStart, partEnd));
    cursor = next;
  }

  const fields = {};
  const files = {};
  parts.forEach((part) => {
    const separator = Buffer.from('\r\n\r\n');
    const headerEnd = part.indexOf(separator);
    if (headerEnd < 0) return;
    const headers = headerMap(part.slice(0, headerEnd).toString('latin1'));
    const disposition = parseContentDisposition(headers['content-disposition']);
    const name = disposition.name;
    if (!name) return;
    const content = part.slice(headerEnd + separator.length);
    if (disposition.filename) {
      files[name] = {
        fieldName: name,
        fileName: disposition.filename,
        mimeType: headers['content-type'] || 'application/octet-stream',
        buffer: content
      };
      return;
    }
    fields[name] = content.toString('utf8');
  });
  return { fields, files };
}

async function readMultipart(request, options = {}) {
  const contentType = String(request.headers['content-type'] || '');
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!match) {
    throw Object.assign(new Error('multipart/form-data 缺少 boundary'), { statusCode: 400 });
  }
  const buffer = await readBodyBuffer(request, options);
  return parseMultipartBuffer(buffer, match[1] || match[2]);
}

function isMultipartRequest(request) {
  return /^multipart\/form-data/i.test(String(request.headers['content-type'] || ''));
}

async function readUploadInput(request, options = {}) {
  if (!isMultipartRequest(request)) return readJson(request, options);
  const form = await readMultipart(request, options);
  const file = form.files.file || form.files.attachment || form.files.invoiceFile;
  if (!file) {
    throw Object.assign(new Error('请上传文件字段 file'), { statusCode: 400 });
  }
  return {
    ...form.fields,
    fileName: form.fields.fileName || file.fileName,
    mimeType: form.fields.mimeType || file.mimeType,
    buffer: file.buffer
  };
}

function sendBuffer(response, statusCode, buffer, headers = {}) {
  response.writeHead(statusCode, {
    'Access-Control-Allow-Origin': '*',
    'Content-Length': buffer.length,
    ...headers
  });
  response.end(buffer);
}

module.exports = {
  isMultipartRequest,
  readBodyBuffer,
  readJson,
  readMultipart,
  readText,
  readUploadInput,
  sendBuffer,
  sendJson
};
