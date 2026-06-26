const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-file-scan-required-${Date.now()}`);
process.env.NODE_ENV = 'production';
process.env.STORAGE_BACKEND = 'json';
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.FILE_SCAN_MODE = 'required';
process.env.CLAMAV_URL = '';

const { scanFileBuffer } = require('../src/file-scan-service');

async function run() {
  try {
    await assert.rejects(
      () => scanFileBuffer(Buffer.from('pdf'), { fileName: 'invoice.pdf', mimeType: 'application/pdf' }),
      (error) => error.code === 'FILE_SCAN_NOT_CONFIGURED'
    );
    console.log('文件扫描 required 模式测试通过：未配置扫描服务时会阻断上传。');
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
