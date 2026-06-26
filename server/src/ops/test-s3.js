const crypto = require('node:crypto');
const config = require('../config');
const { getObjectBuffer, putObject } = require('../file-storage-service');

async function main() {
  if (config.fileStorageProvider !== 's3') {
    const skipped = {
      ok: true,
      skipped: true,
      reason: 'FILE_STORAGE_PROVIDER 不是 s3'
    };
    console.log(JSON.stringify(skipped, null, 2));
    if (process.env.REQUIRE_EXTERNAL_TESTS === '1') process.exitCode = 1;
    return;
  }

  const buffer = Buffer.from(`s3-readiness-${Date.now()}`, 'utf8');
  const file = await putObject({
    tenantId: 'readiness',
    role: 'formal_invoice_pdf',
    mimeType: 'application/pdf',
    originalName: 'readiness.pdf',
    buffer
  });
  const downloaded = await getObjectBuffer(file);
  const expectedHash = crypto.createHash('sha256').update(buffer).digest('hex');
  const actualHash = crypto.createHash('sha256').update(downloaded).digest('hex');
  const result = {
    ok: expectedHash === actualHash,
    provider: file.storageProvider,
    objectKey: file.objectKey,
    sha256: actualHash
  };
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
