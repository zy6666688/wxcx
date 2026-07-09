const crypto = require('node:crypto');
const config = require('../config');
const storage = require('../file-storage-service');

async function runS3Probe(dependencies = storage) {
  const buffer = Buffer.from(`s3-readiness-${Date.now()}`, 'utf8');
  const probeId = `readiness_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
  let file = {
    id: probeId,
    storageProvider: 's3',
    objectKey: `readiness/preview_invoice/${new Date().toISOString().slice(0, 10)}/${probeId}.pdf`
  };
  let uploadAttempted = false;
  let actualHash = '';
  let anonymousStatus = 0;
  let metadata = {};
  let probeError = '';
  const cleanup = { attempted: false, deleteOk: false, verifiedAbsent: false, error: '' };
  try {
    uploadAttempted = true;
    file = await dependencies.putObject({
      id: probeId,
      tenantId: 'readiness',
      role: 'preview_invoice',
      mimeType: 'application/pdf',
      originalName: 'readiness.pdf',
      buffer
    });
    const downloaded = await dependencies.getObjectBuffer(file);
    metadata = await dependencies.getObjectMetadata(file);
    anonymousStatus = await dependencies.getUnsignedObjectStatus(file);
    actualHash = crypto.createHash('sha256').update(downloaded).digest('hex');
  } catch (error) {
    probeError = error.message;
  } finally {
    if (uploadAttempted) {
      cleanup.attempted = true;
      try {
        await dependencies.deleteObject(file);
        cleanup.deleteOk = true;
        try {
          await dependencies.getObjectBuffer(file);
        } catch (_) {
          cleanup.verifiedAbsent = true;
        }
      } catch (error) {
        cleanup.error = error.message;
      }
    }
  }
  const expectedHash = crypto.createHash('sha256').update(buffer).digest('hex');
  return {
    ok: !probeError
      && expectedHash === actualHash
      && ![200, 206].includes(anonymousStatus)
      && cleanup.deleteOk
      && cleanup.verifiedAbsent
      && String(metadata.serverSideEncryption).toLowerCase() === String(config.s3ServerSideEncryption).toLowerCase(),
    provider: file.storageProvider,
    objectKey: file.objectKey,
    sha256: actualHash,
    anonymousStatus,
    serverSideEncryption: metadata.serverSideEncryption,
    cleanup,
    probeError
  };
}

async function main() {
  if (config.fileStorageProvider !== 's3') {
    const skipped = {
      ok: true,
      skipped: true,
      reason: 'FILE_STORAGE_PROVIDER is not s3'
    };
    console.log(JSON.stringify(skipped, null, 2));
    if (process.env.REQUIRE_EXTERNAL_TESTS === '1') process.exitCode = 1;
    return;
  }

  const result = await runS3Probe();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { runS3Probe };
