const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');

const SENSITIVE_KEY_PATTERN = /(secret|token|key|password|authorization|bank|account|card|phone|mobile|idcard|cert)/i;
const LONG_NUMBER_PATTERN = /\b(\d{4})\d{6,}(\d{4})\b/g;

function requestId() {
  return `req_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function maskString(value) {
  return String(value).replace(LONG_NUMBER_PATTERN, '$1******$2');
}

function redact(value, key = '') {
  if (value == null) return value;
  if (SENSITIVE_KEY_PATTERN.test(key)) {
    const text = String(value);
    if (text.length <= 8) return '***';
    return `${text.slice(0, 3)}***${text.slice(-3)}`;
  }
  if (typeof value === 'string') return maskString(value);
  if (Array.isArray(value)) return value.map((item) => redact(item, key));
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => [
      childKey,
      redact(childValue, childKey)
    ]));
  }
  return value;
}

function enabled() {
  return process.env.STRUCTURED_LOGS === '1' || config.nodeEnv === 'production';
}

function fileLoggingEnabled() {
  if (process.env.LOG_TO_FILE === '0') return false;
  return enabled() || process.env.LOG_TO_FILE === '1' || config.nodeEnv === 'staging';
}

function pruneOldLogs() {
  if (!fileLoggingEnabled()) return;
  try {
    fs.mkdirSync(config.logDir, { recursive: true });
    const cutoff = Date.now() - Math.max(1, Number(config.logRetentionDays || 30)) * 24 * 60 * 60 * 1000;
    fs.readdirSync(config.logDir)
      .filter((name) => /^invoice-api-\d{4}-\d{2}-\d{2}\.log$/.test(name))
      .forEach((name) => {
        const filePath = path.join(config.logDir, name);
        const stat = fs.statSync(filePath);
        if (stat.mtimeMs < cutoff) fs.rmSync(filePath, { force: true });
      });
  } catch (_) {
    // Logging must not break request handling.
  }
}

function appendLogLine(line) {
  if (!fileLoggingEnabled()) return;
  try {
    fs.mkdirSync(config.logDir, { recursive: true });
    const dateKey = new Date().toISOString().slice(0, 10);
    fs.appendFileSync(path.join(config.logDir, `invoice-api-${dateKey}.log`), `${line}\n`, 'utf8');
    if (Math.random() < 0.01) pruneOldLogs();
  } catch (_) {
    // Logging must not break request handling.
  }
}

function createRequestContext(request) {
  const id = request.headers['x-request-id'] || requestId();
  return {
    requestId: id,
    method: request.method,
    route: String(request.url || '').split('?')[0],
    startedAt: Date.now()
  };
}

function writeLog(level, payload) {
  if (!enabled() && !fileLoggingEnabled()) return;
  const safePayload = redact(payload);
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    ...safePayload
  });
  if (enabled()) {
    if (level === 'error') console.error(line);
    else console.log(line);
  }
  appendLogLine(line);
}

function logRequestFinished(context, details = {}) {
  writeLog('info', {
    event: 'request_finished',
    requestId: context.requestId,
    method: context.method,
    route: context.route,
    statusCode: details.statusCode,
    errorCode: details.errorCode || '',
    durationMs: Date.now() - context.startedAt
  });
}

function logRequestError(context, error) {
  writeLog('error', {
    event: 'request_error',
    requestId: context.requestId,
    method: context.method,
    route: context.route,
    errorCode: error.code || '',
    message: error.message
  });
}

module.exports = {
  createRequestContext,
  logRequestError,
  logRequestFinished,
  pruneOldLogs,
  redact
};
