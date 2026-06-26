const config = require('./config');
const { appendBusinessEvent } = require('./repositories/business-repository');

const MODES = ['disabled', 'warn', 'required'];

function normalizedMode() {
  const mode = String(config.fileScanMode || 'disabled').toLowerCase();
  return MODES.includes(mode) ? mode : 'required';
}

function scanSkipped(reason) {
  return {
    scanStatus: 'skipped',
    scanProvider: '',
    scanMessage: reason,
    scannedAt: ''
  };
}

function scanResult(status, message, provider = 'clamav-http') {
  return {
    scanStatus: status,
    scanProvider: provider,
    scanMessage: message,
    scannedAt: new Date().toISOString()
  };
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

async function recordScanEvent(metadata, result) {
  try {
    await appendBusinessEvent('fileScanEvents', {
      id: createId('scan_event'),
      tenantId: String(metadata.tenantId || ''),
      fileId: String(metadata.fileId || ''),
      role: String(metadata.role || ''),
      fileName: String(metadata.fileName || metadata.originalName || ''),
      mimeType: String(metadata.mimeType || ''),
      scanStatus: result.scanStatus,
      scanProvider: result.scanProvider,
      scanMessage: result.scanMessage,
      scannedAt: result.scannedAt || new Date().toISOString(),
      createdAt: new Date().toISOString()
    }, 20000);
  } catch (_) {
    // Scanning result controls upload; audit persistence is best-effort.
  }
}

async function callClamAv(buffer, metadata = {}) {
  const response = await fetch(config.clamAvUrl, {
    method: 'POST',
    headers: {
      'Content-Type': metadata.mimeType || 'application/octet-stream',
      'X-File-Name': encodeURIComponent(metadata.fileName || metadata.originalName || 'upload.bin')
    },
    body: buffer
  });
  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch (_) {
    data = { message: text };
  }
  if (!response.ok) {
    const error = new Error(data.message || `病毒扫描服务异常：${response.status}`);
    error.statusCode = 503;
    error.code = 'FILE_SCAN_UNAVAILABLE';
    throw error;
  }
  const clean = data.clean !== false && data.ok !== false && data.status !== 'infected';
  if (!clean) {
    const error = new Error(data.message || '文件病毒扫描未通过');
    error.statusCode = 400;
    error.code = 'FILE_SCAN_REJECTED';
    throw error;
  }
  return scanResult('clean', data.message || '文件病毒扫描通过');
}

async function scanFileBuffer(buffer, metadata = {}) {
  const mode = normalizedMode();
  if (mode === 'disabled') {
    const result = scanSkipped('FILE_SCAN_MODE=disabled');
    await recordScanEvent(metadata, result);
    return result;
  }
  if (!config.clamAvUrl) {
    if (mode === 'required') {
      const error = new Error('文件扫描服务未配置，准生产/生产上传已被阻断');
      error.statusCode = 503;
      error.code = 'FILE_SCAN_NOT_CONFIGURED';
      await recordScanEvent(metadata, scanResult('blocked', error.message, ''));
      throw error;
    }
    const result = scanSkipped('CLAMAV_URL 未配置');
    await recordScanEvent(metadata, result);
    return result;
  }
  try {
    const result = await callClamAv(buffer, metadata);
    await recordScanEvent(metadata, result);
    return result;
  } catch (error) {
    const result = scanResult(mode === 'required' ? 'blocked' : 'warning', error.message);
    await recordScanEvent(metadata, result);
    if (mode === 'required') throw error;
    return result;
  }
}

module.exports = {
  scanFileBuffer
};
