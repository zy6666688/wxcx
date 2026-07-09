const request = require('./request');
const apiConfig = require('../config/api');
const authService = require('./auth-service');

async function getInvoiceMenu() {
  return request({
    path: '/v1/invoice-menu',
    method: 'GET'
  });
}

function saveClientItem(item) {
  return request({
    path: item && item.id ? `/v1/client-invoice-menu/items/${encodeURIComponent(item.id)}` : '/v1/client-invoice-menu/items',
    method: item && item.id ? 'PUT' : 'POST',
    data: item || {}
  });
}

function deleteClientItem(itemId) {
  return request({
    path: `/v1/client-invoice-menu/items/${encodeURIComponent(itemId)}`,
    method: 'DELETE'
  });
}

function parseUploadResponse(response) {
  if (typeof response.data === 'object') return response.data;
  try {
    return JSON.parse(response.data || '{}');
  } catch (_) {
    return {};
  }
}

async function importClientItems(file, retried = false) {
  const filePath = typeof file === 'string' ? file : (file.path || file.tempFilePath || '');
  const fileName = typeof file === 'string' ? '' : (file.name || file.fileName || '');
  if (!filePath) throw new Error('请选择要导入的项目文件');
  const session = await authService.ensureSession(retried);
  if (apiConfig.isOfflineMode() || session.offline) throw new Error('无法连接本地后端');
  return new Promise((resolve, reject) => {
    wx.uploadFile({
      url: apiConfig.buildUrl('/v1/client-invoice-menu/import'),
      filePath,
      name: 'file',
      header: { Authorization: `Bearer ${session.token}` },
      formData: { fileName },
      success(response) {
        const data = parseUploadResponse(response);
        if (response.statusCode === 401 && !retried) {
          authService.clearSession();
          importClientItems(file, true).then(resolve, reject);
          return;
        }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(data.displayMessage || data.message || `导入失败（${response.statusCode}）`));
          return;
        }
        resolve(data);
      },
      fail: reject
    });
  });
}

module.exports = {
  deleteClientItem,
  getInvoiceMenu,
  importClientItems,
  saveClientItem
};
