const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-file-scan-required-${Date.now()}`);
process.env.NODE_ENV = 'production';
process.env.STORAGE_BACKEND = 'json';
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.FILE_SCAN_MODE = 'required';
process.env.CLAMAV_TIMEOUT_MS = '100';
process.env.PRODUCT_MODE = 'full';
process.env.FILE_STORAGE_PROVIDER = 'local';
process.env.LOCAL_STORAGE_DIR = path.join(temporaryDirectory, 'objects');

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

async function close(server) {
  await new Promise((resolve) => server.close(resolve));
}

async function run() {
  const scanner = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      response.setHeader('Content-Type', 'application/json');
      if (body === 'timeout') {
        setTimeout(() => response.end(JSON.stringify({ ok: true, clean: true })), 300);
      } else if (body.includes('EICAR')) {
        response.statusCode = 400;
        response.end(JSON.stringify({ ok: false, clean: false, status: 'infected', message: 'FOUND\u0000' }));
      } else {
        response.end(JSON.stringify({ ok: true, clean: true, status: 'clean', message: 'stream: OK\u0000' }));
      }
    });
  });
  const port = await listen(scanner);
  process.env.CLAMAV_URL = `http://127.0.0.1:${port}/scan`;
  const { scanFileBuffer } = require('../src/file-scan-service');
  const { uploadAttachment } = require('../src/attachment-service');
  try {
    const clean = await scanFileBuffer(Buffer.from('clean'), { fileName: 'clean.txt' });
    assert.equal(clean.scanStatus, 'clean');
    assert.equal(clean.scanMessage, 'stream: OK');
    await assert.rejects(
      () => scanFileBuffer(Buffer.from('EICAR'), { fileName: 'eicar.txt' }),
      (error) => error.code === 'FILE_SCAN_REJECTED'
    );
    await assert.rejects(
      () => scanFileBuffer(Buffer.from('timeout'), { fileName: 'slow.txt' }),
      (error) => error.code === 'FILE_SCAN_TIMEOUT'
    );
    const identity = { tenantId: 'file-type-tenant', accountId: 'file-type-account' };
    await assert.rejects(
      () => uploadAttachment(identity, { role: 'formal_invoice_pdf' }),
      (error) => error.code === 'CLIENT_ATTACHMENT_ROLE_FORBIDDEN'
    );
    await assert.rejects(
      () => uploadAttachment(identity, {
        fileName: 'fake.pdf', mimeType: 'application/pdf', contentBase64: Buffer.from('not a pdf').toString('base64')
      }),
      (error) => error.code === 'FILE_CONTENT_TYPE_MISMATCH'
    );
    await assert.rejects(
      () => uploadAttachment(identity, {
        fileName: 'fake.jpg', mimeType: 'image/jpeg', contentBase64: Buffer.from('not a jpeg').toString('base64')
      }),
      (error) => error.code === 'FILE_CONTENT_TYPE_MISMATCH'
    );
    await assert.rejects(
      () => uploadAttachment(identity, {
        fileName: 'fake.ofd', mimeType: 'application/ofd', contentBase64: Buffer.from('PK\x03\x04not-an-ofd').toString('base64')
      }),
      (error) => error.code === 'FILE_CONTENT_TYPE_MISMATCH'
    );
    await assert.rejects(
      () => uploadAttachment(identity, {
        fileName: 'fake.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        contentBase64: Buffer.from('PK\x03\x04not-an-xlsx').toString('base64')
      }),
      (error) => error.code === 'FILE_CONTENT_TYPE_MISMATCH'
    );
    const pdf = await uploadAttachment(identity, {
      fileName: 'real.pdf', mimeType: 'application/pdf', contentBase64: Buffer.from('%PDF-1.4\ntest').toString('base64')
    });
    assert.equal(pdf.mimeType, 'application/pdf');
    const png = await uploadAttachment(identity, {
      fileName: 'real.png',
      mimeType: 'image/png',
      contentBase64: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('test')]).toString('base64')
    });
    assert.equal(png.mimeType, 'image/png');
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([['样票附件']]), 'Sheet1');
    const xlsx = await uploadAttachment(identity, {
      fileName: 'real.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      contentBase64: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }).toString('base64')
    });
    assert.equal(xlsx.mimeType, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    await close(scanner);
    await assert.rejects(
      () => scanFileBuffer(Buffer.from('clean'), { fileName: 'offline.txt' }),
      (error) => error.code === 'FILE_SCAN_UNAVAILABLE'
    );
    console.log('文件扫描 required 模式测试通过：干净文件放行，EICAR、超时和服务不可用均阻断。');
  } finally {
    if (scanner.listening) await close(scanner);
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
