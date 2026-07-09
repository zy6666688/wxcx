const request = require('./request');
const apiConfig = require('../config/api');
const authService = require('./auth-service');
const { formatErrorMessage } = require('../utils/error-message');

function createNetworkError(error) {
  const networkError = new Error(
    formatErrorMessage(
      'BACKEND_UNAVAILABLE',
      `无法连接本地后端。${apiConfig.getConnectionHint()}`
    )
  );
  networkError.code = 'BACKEND_UNAVAILABLE';
  networkError.originalMessage = String(error && error.errMsg || '');
  return networkError;
}

function parseUploadResponse(response) {
  if (typeof response.data === 'object') return response.data;
  try {
    return JSON.parse(response.data || '{}');
  } catch (_) {
    return {};
  }
}

function listBatches() {
  return request({ path: '/v1/batches', method: 'GET' });
}

async function downloadImportTemplate(retried = false) {
  const session = await authService.ensureSession(retried);
  if (apiConfig.isOfflineMode() || session.offline) throw createNetworkError({ errMsg: 'offline mode' });
  return new Promise((resolve, reject) => {
    wx.downloadFile({
      url: apiConfig.buildUrl('/v1/batches/import-template'),
      header: {
        Authorization: `Bearer ${session.token}`
      },
      success(response) {
        if (response.statusCode === 401 && !retried) {
          authService.clearSession();
          downloadImportTemplate(true).then(resolve, reject);
          return;
        }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          const error = new Error(`模板下载失败：${response.statusCode}`);
          error.statusCode = response.statusCode;
          reject(error);
          return;
        }
        resolve(response.tempFilePath);
      },
      fail(error) {
        reject(createNetworkError(error));
      }
    });
  });
}

async function importBatchFile(file, options = {}, retried = false) {
  const filePath = typeof file === 'string' ? file : (file.path || file.tempFilePath || '');
  const fileName = typeof file === 'string' ? (options.fileName || '') : (file.name || file.fileName || '');
  if (!filePath) throw new Error('请选择要导入的 Excel/CSV 文件');
  const session = await authService.ensureSession(retried);
  if (apiConfig.isOfflineMode() || session.offline) throw createNetworkError({ errMsg: 'offline mode' });
  return new Promise((resolve, reject) => {
    wx.uploadFile({
      url: apiConfig.buildUrl('/v1/batches/import'),
      filePath,
      name: 'file',
      header: {
        Authorization: `Bearer ${session.token}`
      },
      formData: {
        fileName,
        batchName: options.batchName || ''
      },
      success(response) {
        const data = parseUploadResponse(response);
        if (response.statusCode === 401 && !retried) {
          authService.clearSession();
          importBatchFile(file, options, true).then(resolve, reject);
          return;
        }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          const code = data.code || `HTTP_${response.statusCode}`;
          const rawMessage = data.message || `上传失败（${response.statusCode}）`;
          const error = new Error(data.displayMessage || formatErrorMessage(code, rawMessage));
          error.code = code;
          error.rawMessage = rawMessage;
          error.statusCode = response.statusCode;
          reject(error);
          return;
        }
        resolve(data);
      },
      fail(error) {
        reject(createNetworkError(error));
      }
    });
  });
}

function getBatch(batchId) {
  return request({ path: `/v1/batches/${batchId}`, method: 'GET' });
}

function updateTask(batchId, taskId, task) {
  return request({
    path: `/v1/batches/${batchId}/tasks/${taskId}`,
    method: 'PATCH',
    data: task
  });
}

function bulkUpdateTasks(batchId, input) {
  return request({
    path: `/v1/batches/${batchId}/tasks/bulk`,
    method: 'PATCH',
    data: input
  });
}

function confirmBatch(batchId) {
  return request({
    path: `/v1/batches/${batchId}/confirm`,
    method: 'POST',
    data: {},
    header: { 'Idempotency-Key': `batch-confirm-${batchId}` }
  });
}

module.exports = {
  bulkUpdateTasks,
  confirmBatch,
  downloadImportTemplate,
  getBatch,
  importBatchFile,
  listBatches,
  updateTask
};
