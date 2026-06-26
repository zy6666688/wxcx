const request = require('./request');

function chooseImage() {
  return new Promise((resolve, reject) => {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success(result) {
        const file = result.tempFiles && result.tempFiles[0];
        if (!file) {
          reject(new Error('未选择图片'));
          return;
        }
        if (file.size > 5 * 1024 * 1024) {
          reject(new Error('图片不能超过 5MB'));
          return;
        }
        resolve(file);
      },
      fail(error) {
        if (error.errMsg && error.errMsg.includes('cancel')) {
          reject(Object.assign(new Error('已取消选择'), { cancelled: true }));
          return;
        }
        reject(new Error(error.errMsg || '选择图片失败'));
      }
    });
  });
}

function readBase64(filePath) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({
      filePath,
      encoding: 'base64',
      success: ({ data }) => resolve(data),
      fail: () => reject(new Error('读取图片失败'))
    });
  });
}

async function recognizeLicense() {
  const file = await chooseImage();
  const imageBase64 = await readBase64(file.tempFilePath);
  return request({
    path: '/v1/licenses/ocr',
    method: 'POST',
    timeout: 20000,
    data: {
      imageBase64,
      mimeType: file.fileType === 'png' ? 'image/png' : 'image/jpeg'
    }
  });
}

function saveToHistory(company) {
  return request({
    path: '/v1/companies/history',
    method: 'POST',
    data: { company }
  });
}

module.exports = {
  recognizeLicense,
  saveToHistory
};
