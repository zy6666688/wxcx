const request = require('./request');
const apiConfig = require('../config/api');
const authService = require('./auth-service');
const { formatErrorMessage } = require('../utils/error-message');

function createNetworkError(error) {
  const networkError = new Error(
    formatErrorMessage(
      'BACKEND_UNAVAILABLE',
      `无法连接本地后端（${apiConfig.baseUrl}）。请双击“一键启动Demo.cmd”，等待后端就绪后再点击重新连接。`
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

function createDemoBatch() {
  return request({ path: '/v1/batches/demo', method: 'POST', data: {} });
}

async function importBatchFile(file, options = {}, retried = false) {
  const filePath = typeof file === 'string' ? file : (file.path || file.tempFilePath || '');
  const fileName = typeof file === 'string' ? (options.fileName || '') : (file.name || file.fileName || '');
  if (!filePath) throw new Error('请选择要导入的 Excel/CSV 文件');
  const session = await authService.ensureSession(retried);
  return new Promise((resolve, reject) => {
    wx.uploadFile({
      url: `${apiConfig.baseUrl}/v1/batches/import`,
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

function confirmBatch(batchId, paymentOrderId) {
  return request({
    path: `/v1/batches/${batchId}/confirm`,
    method: 'POST',
    data: { paymentOrderId }
  });
}

module.exports = {
  confirmBatch,
  createDemoBatch,
  getBatch,
  importBatchFile,
  listBatches,
  updateTask
};
