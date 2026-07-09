'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const config = require('./config');
const { createTaxReportingRecord, currentTaxPeriod } = require('./tax-reporting-service');
const { assertRealIssuanceAllowed } = require('./product-mode');

const SUCCESS_STATUSES = new Set(['done', 'success', 'completed']);

function cleanText(value, maxLength = 500) {
  return String(value || '').trim().slice(0, maxLength);
}

function parseArgs(value) {
  const text = cleanText(value, 2000);
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return text.split(/\s+/).filter(Boolean);
  }
}

function commandName(command) {
  return path.basename(String(command || ''));
}

function getTaxControlReportStatus() {
  const enabled = Boolean(config.taxControlReportEnabled);
  const hasCommand = Boolean(cleanText(config.taxControlReportCommand, 2000));
  return {
    configured: enabled && hasCommand,
    enabled,
    status: enabled && hasCommand ? 'configured' : enabled ? 'misconfigured' : 'not_configured',
    command: enabled && hasCommand ? commandName(config.taxControlReportCommand) : '',
    timeoutMs: config.taxControlReportTimeoutMs
  };
}

function runDeviceCommand(payload) {
  if (!config.taxControlReportEnabled || !config.taxControlReportCommand) {
    const error = new Error('真实税控盘抄报未配置：请设置 TAX_CONTROL_REPORT_ENABLED=1 和 TAX_CONTROL_REPORT_COMMAND');
    error.statusCode = 503;
    error.code = 'TAX_CONTROL_REPORT_NOT_CONFIGURED';
    throw error;
  }
  return new Promise((resolve, reject) => {
    const child = spawn(config.taxControlReportCommand, parseArgs(config.taxControlReportArgs), {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      const error = new Error('真实税控盘抄报超时');
      error.statusCode = 504;
      error.code = 'TAX_CONTROL_REPORT_TIMEOUT';
      reject(error);
    }, config.taxControlReportTimeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (error) => {
      clearTimeout(timer);
      error.statusCode = 503;
      error.code = 'TAX_CONTROL_REPORT_COMMAND_FAILED';
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const error = new Error(cleanText(stderr, 500) || `真实税控盘抄报命令退出：${code}`);
        error.statusCode = 502;
        error.code = 'TAX_CONTROL_REPORT_COMMAND_FAILED';
        reject(error);
        return;
      }
      try {
        const result = JSON.parse(stdout || '{}');
        if (!result || typeof result !== 'object' || Array.isArray(result)) {
          throw new Error('invalid result');
        }
        resolve(result);
      } catch {
        const error = new Error('真实税控盘抄报命令未返回 JSON');
        error.statusCode = 502;
        error.code = 'TAX_CONTROL_REPORT_OUTPUT_INVALID';
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

async function runTaxControlAutoReport(identity = {}, input = {}) {
  assertRealIssuanceAllowed();
  const payload = {
    type: cleanText(input.type || 'clear_card', 40),
    period: cleanText(input.period || currentTaxPeriod(), 20),
    operator: cleanText(input.operator || identity.displayName || identity.accountId, 120),
    tenantId: cleanText(identity.tenantId, 80),
    accountId: cleanText(identity.accountId, 120),
    executionId: cleanText(input.executionId || identity.requestId, 120)
      || `tax_report_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    requestedAt: new Date().toISOString(),
    detail: input.detail && typeof input.detail === 'object' && !Array.isArray(input.detail) ? input.detail : {}
  };
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(payload.period)) {
    const error = new Error('所属期间格式必须为 YYYY-MM');
    error.statusCode = 400;
    error.code = 'TAX_REPORTING_PERIOD_INVALID';
    throw error;
  }
  let result;
  try {
    result = await runDeviceCommand(payload);
    const resultStatus = cleanText(result.status, 40).toLowerCase();
    if (!(result.success === true || (result.success !== false && SUCCESS_STATUSES.has(resultStatus)))) {
      const error = new Error(cleanText(result.reason || result.message, 500) || '税控设备未确认抄报成功');
      error.statusCode = 502;
      error.code = cleanText(result.code, 80) || 'TAX_CONTROL_REPORT_REJECTED';
      throw error;
    }
    if (result.period && cleanText(result.period, 20) !== payload.period) {
      const error = new Error(`税控设备返回期间 ${cleanText(result.period, 20)}，与请求期间 ${payload.period} 不一致`);
      error.statusCode = 502;
      error.code = 'TAX_CONTROL_REPORT_PERIOD_MISMATCH';
      throw error;
    }
  } catch (error) {
    if (error.code !== 'TAX_CONTROL_REPORT_NOT_CONFIGURED') {
      try {
        await createTaxReportingRecord(identity, {
          type: payload.type,
          period: payload.period,
          status: 'failed',
          operator: payload.operator || '税控设备桥',
          reason: cleanText(error.message, 500) || '真实自动抄报失败',
          detail: {
            automated: true,
            executionId: payload.executionId,
            deviceBridge: commandName(config.taxControlReportCommand),
            errorCode: cleanText(error.code, 80)
          }
        });
      } catch (_) {
        // Preserve the original device error even when failure logging is unavailable.
      }
    }
    throw error;
  }
  const recordInput = {
    type: payload.type,
    period: payload.period,
    status: 'done',
    operator: cleanText(result.operator || payload.operator, 120),
    reason: cleanText(result.reason || result.message || '真实税控盘自动抄报完成', 500),
    evidenceAttachmentId: cleanText(result.evidenceAttachmentId, 120),
    detail: {
      ...(result.detail && typeof result.detail === 'object' && !Array.isArray(result.detail) ? result.detail : {}),
      deviceBridge: commandName(config.taxControlReportCommand),
      executionId: payload.executionId,
      receiptId: cleanText(result.receiptId || result.receiptNo, 120),
      automated: true
    }
  };
  return {
    bridge: {
      configured: true,
      command: commandName(config.taxControlReportCommand),
      timeoutMs: config.taxControlReportTimeoutMs
    },
    ...(await createTaxReportingRecord(identity, recordInput))
  };
}

module.exports = {
  getTaxControlReportStatus,
  runTaxControlAutoReport
};
