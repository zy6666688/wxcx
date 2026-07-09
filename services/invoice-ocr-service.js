/**
 * 发票 OCR 服务
 * 使用微信内置 VisionKit OCR，免费、不上传图片、自建字段解析
 *
 * 票据类型现已统一从 invoice-types-config.js 读取关键词
 */

'use strict';

const request = require('./request');
const {
  KEYWORD_FIELD_MAP,
  getAreaByY,
  identifyInvoiceType,
  parseInvoiceFields
} = require('./invoice-ocr-parser');

// ── VisionKit OCR ─────────────────────────────────────────────────────────────

let _session = null;

/**
 * 获取或创建 VisionKit 会话
 */
function getSession() {
  if (_session && _session._destroyed) {
    _session = null;
  }
  if (_session) return Promise.resolve(_session);

  return new Promise((resolve, reject) => {
    const session = wx.createVKSession({ mode: 'ocr', lang: 'zh_Hans' });

    session.on('init', () => resolve(session));
    session.on('error', (e) => {
      if (_session === session) _session = null;
      reject(new Error(`VisionKit 初始化失败: ${e.message}`));
    });

    session.start({});

    setTimeout(() => {
      if (_session === null) _session = session;
    }, 50);
  });
}

/**
 * 识别图片中的文字
 * @param {string} filePath - 微信临时文件路径
 * @returns {Promise<Array>} 文字块列表 [{text, pos}]
 */
function runOcr(filePath) {
  return new Promise((resolve, reject) => {
    getSession()
      .then((session) => {
        const listenTimer = setTimeout(() => {
          reject(new Error('OCR 识别超时，请重试'));
        }, 15000);

        session.on('detect', (result) => {
          clearTimeout(listenTimer);
          const blocks = (result.result || []).map((item) => ({
            text: (item.text || '').trim(),
            pos: item.pos || {},
            corners: item.corners || []
          }));
          resolve(blocks);
        });

        session.on('error', (e) => {
          clearTimeout(listenTimer);
          reject(new Error(`识别失败: ${e.message}`));
        });

        session.runOCRAction({ argument: { image: { path: filePath } } });
      })
      .catch(reject);
  });
}

// ── 公开接口 ───────────────────────────────────────────────────────────────────

/**
 * 选择票据图片并识别
 * @returns {Promise<Object>} 解析后的结构化数据
 */
async function recognizeInvoice() {
  const file = await chooseInvoiceImage();
  try {
    return await recognizeInvoiceByBackend(file);
  } catch (error) {
    if (!shouldFallbackToVisionKit(error)) throw error;
    return recognizeInvoiceByVisionKit(file);
  }
}

async function recognizeInvoiceByBackend(file) {
  const imageBase64 = await readFileBase64(file.tempFilePath);
  wx.showLoading({ title: '识别票据中...' });
  try {
    return await request({
      path: '/v1/invoices/ocr',
      method: 'POST',
      timeout: 45000,
      data: {
        imageBase64,
        mimeType: file.fileType === 'png' ? 'image/png' : 'image/jpeg'
      }
    });
  } finally {
    wx.hideLoading();
  }
}

function shouldFallbackToVisionKit(error) {
  const code = String(error && error.code || '');
  const message = String(error && error.message || '');
  return [
    'BACKEND_UNAVAILABLE',
    'OCR_SERVICE_UNAVAILABLE',
    'SERVICE_UNAVAILABLE',
    'NOT_FOUND',
    'HTTP_404',
    'HTTP_503'
  ].includes(code) || /OCR 服务|超时|timeout|无法连接本地后端/.test(message);
}

async function recognizeInvoiceByVisionKit(file) {
  wx.showLoading({ title: '识别票据中...' });

  let blocks;
  try {
    blocks = await runOcr(file.tempFilePath);
  } catch (ocrError) {
    wx.hideLoading();
    if (ocrError.message.includes('createVKSession') || ocrError.message.includes('初始化失败')) {
      wx.showModal({
        title: '识别功能暂不可用',
        content: '当前微信版本可能不支持此功能。建议升级微信至最新版本，或手动填写信息。',
        showCancel: false
      });
    }
    throw ocrError;
  }

  wx.hideLoading();

  const parsed = parseInvoiceFields(blocks);

  if (!parsed.success) {
    wx.showModal({
      title: '识别结果不完整',
      content: `${parsed.error || '未能识别出内容'}。\n\n建议重拍（确保图片清晰、平整）或手动填写。`,
      showCancel: true,
      confirmText: '重试识别',
      cancelText: '手动填写',
      success: (res) => {
        if (res.confirm) wx.nextTick(() => recognizeInvoice());
      }
    });
    return { success: false, partial: parsed, blocks };
  }

  return { success: true, data: parsed, blocks };
}

function readFileBase64(filePath) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({
      filePath,
      encoding: 'base64',
      success: ({ data }) => resolve(data),
      fail: () => reject(new Error('读取图片失败'))
    });
  });
}

/**
 * 选择票据图片
 */
function chooseInvoiceImage() {
  return new Promise((resolve, reject) => {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['camera', 'album'],
      sizeType: ['compressed'],
      camera: 'back',
      success(res) {
        const file = res.tempFiles?.[0];
        if (!file) { reject(new Error('未选择图片')); return; }
        if (file.size > 5 * 1024 * 1024) {
          wx.showToast({ title: '图片过大，请重拍', icon: 'none' });
          reject(new Error('图片不能超过 5MB')); return;
        }
        resolve(file);
      },
      fail(error) {
        if (error.errMsg?.includes('cancel')) {
          reject(Object.assign(new Error('已取消'), { cancelled: true }));
        } else {
          reject(new Error(error.errMsg || '选择图片失败'));
        }
      }
    });
  });
}

module.exports = {
  recognizeInvoice,
  runOcr,
  parseInvoiceFields,
  identifyInvoiceType,
  getAreaByY,
  KEYWORD_FIELD_MAP
};
