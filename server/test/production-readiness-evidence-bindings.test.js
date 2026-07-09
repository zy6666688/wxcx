'use strict';

const assert = require('node:assert/strict');
const {
  currentProductionTargetFingerprints,
  validateBackupOpsReport,
  validateBootstrapTargetBinding,
  validateRestoreOpsReport
} = require('../src/production-readiness-service');

const sha = (letter) => letter.repeat(64);
const productionTarget = {
  storageBackend: 'postgres',
  databaseUrl: 'postgresql://invoice:secret@pg.internal:5432/invoice_prod?sslmode=verify-full',
  fileStorageProvider: 's3',
  s3Endpoint: 'https://cos.ap-shanghai.myqcloud.com',
  s3Bucket: 'invoice-production',
  s3Region: 'ap-shanghai'
};

function backupReport() {
  const target = currentProductionTargetFingerprints(productionTarget);
  return {
    id: 'ops_backup_20260721',
    type: 'backup',
    status: 'pass',
    createdBy: 'backup-script',
    detail: {
      ok: true,
      backupId: 'backup_20260721',
      backupUri: 's3://invoice-backup/invoices/production-20260721T120000Z',
      manifestObjectUri: 's3://invoice-backup/invoices/production-20260721T120000Z/manifest.json',
      manifestSha256: sha('c'),
      backupObjectVersionId: 'cos-version-20260721',
      productionTarget: {
        databaseFingerprint: target.databaseFingerprint,
        bucketFingerprint: target.bucketFingerprint,
        prefixFingerprint: target.prefixFingerprint
      },
      backupStorage: {
        bucket: 'invoice-backup',
        endpoint: 'https://cos.ap-guangzhou.myqcloud.com'
      },
      finishedAt: '2026-07-21T12:10:00.000Z',
      rpo: {
        ok: true,
        targetMinutes: 15,
        observedLagMinutes: 10,
        recoveryPointAt: '2026-07-21T12:00:00.000Z',
        evidenceRef: 'cos://invoice-evidence/pitr-20260721.json'
      },
      steps: [
        { name: 'postgres_dump', ok: true, sha256: sha('a') },
        { name: 'object_mirror', ok: true, inventorySha256: sha('b') }
      ]
    }
  };
}

function restoreReport() {
  const target = currentProductionTargetFingerprints(productionTarget);
  return {
    createdBy: 'restore-script',
    detail: {
      ok: true,
      sourceBackupReportId: 'ops_backup_20260721',
      sourceBackupId: 'backup_20260721',
      sourceBackupUri: 's3://invoice-backup/invoices/production-20260721T120000Z',
      sourceManifestObjectUri: 's3://invoice-backup/invoices/production-20260721T120000Z/manifest.json',
      sourceBackupManifestSha256: sha('c'),
      externalManifestSha256: sha('c'),
      sourceBackupObjectVersionId: 'cos-version-20260721',
      sourceProductionTarget: {
        databaseFingerprint: target.databaseFingerprint,
        bucketFingerprint: target.bucketFingerprint,
        prefixFingerprint: target.prefixFingerprint
      },
      sourceBackupBucket: 'invoice-backup',
      sourceBackupEndpoint: 'https://cos.ap-guangzhou.myqcloud.com',
      sourceRpo: {
        ok: true,
        targetMinutes: 15,
        observedLagMinutes: 10,
        recoveryPointAt: '2026-07-21T12:00:00.000Z',
        evidenceRef: 'cos://invoice-evidence/pitr-20260721.json'
      },
      durationMs: 42 * 60000,
      rto: { ok: true, targetMinutes: 120, observedMinutes: 42 },
      dumpSha256: sha('a'),
      restoredDatabase: 'invoice_restore_drill',
      restoredObjectBucket: 'invoice-restore-drill',
      restoredObjectEndpoint: 'https://cos.ap-guangzhou.myqcloud.com',
      restoredObjectPrefix: 'restore-drill/20260721',
      databaseReconciliation: { ok: true },
      objectReconciliation: { ok: true }
    }
  };
}

function run() {
  const backup = backupReport();
  assert.equal(validateBackupOpsReport(backup, productionTarget).valid, true);
  assert.equal(validateBackupOpsReport({
    ...backup,
    detail: { ...backup.detail, rpo: { ...backup.detail.rpo, targetMinutes: 16 } }
  }, productionTarget).valid, false);
  assert.equal(validateBackupOpsReport({
    ...backup,
    detail: { ...backup.detail, rpo: { ...backup.detail.rpo, observedLagMinutes: 16 } }
  }, productionTarget).valid, false);
  assert.equal(validateBackupOpsReport({
    ...backup,
    detail: { ...backup.detail, rpo: { ...backup.detail.rpo, evidenceRef: '' } }
  }, productionTarget).valid, false);
  assert.equal(validateBackupOpsReport({
    ...backup,
    detail: {
      ...backup.detail,
      backupUri: 's3://invoice-production/invoices/run',
      backupStorage: { ...backup.detail.backupStorage, bucket: 'invoice-production' }
    }
  }, productionTarget).valid, false);

  const restore = restoreReport();
  const reports = [backup];
  assert.equal(validateRestoreOpsReport(restore, productionTarget, reports).valid, true);
  assert.equal(validateRestoreOpsReport({
    ...restore,
    detail: { ...restore.detail, rto: { ...restore.detail.rto, targetMinutes: 121 } }
  }, productionTarget, reports).valid, false);
  assert.equal(validateRestoreOpsReport({
    ...restore,
    detail: { ...restore.detail, rto: { ...restore.detail.rto, observedMinutes: 121 } }
  }, productionTarget, reports).valid, false);
  assert.equal(validateRestoreOpsReport({
    ...restore,
    detail: { ...restore.detail, restoredObjectBucket: 'invoice-production' }
  }, productionTarget, reports).valid, false);
  assert.equal(validateRestoreOpsReport({
    ...restore,
    detail: { ...restore.detail, restoredObjectBucket: 'invoice-backup' }
  }, productionTarget, reports).valid, false);
  assert.equal(validateRestoreOpsReport({
    ...restore,
    detail: { ...restore.detail, restoredObjectEndpoint: 'http://restore.internal' }
  }, productionTarget, reports).valid, false);
  assert.equal(validateRestoreOpsReport({
    ...restore,
    detail: { ...restore.detail, externalManifestSha256: sha('f') }
  }, productionTarget, reports).valid, false);
  assert.equal(validateRestoreOpsReport({
    ...restore,
    detail: { ...restore.detail, sourceBackupObjectVersionId: 'different-version' }
  }, productionTarget, reports).valid, false);
  assert.equal(validateRestoreOpsReport(restore, productionTarget, []).valid, false);

  const current = currentProductionTargetFingerprints(productionTarget);
  assert.equal(current.valid, true);
  assert.equal(JSON.stringify(current).includes('secret'), false);
  assert.equal(JSON.stringify(current).includes('invoice-production'), false);
  const approval = {
    validation: {
      bootstrapStatus: {
        valid: true,
        databaseFingerprint: current.databaseFingerprint,
        bucketFingerprint: current.bucketFingerprint,
        prefixFingerprint: current.prefixFingerprint
      }
    }
  };
  assert.equal(validateBootstrapTargetBinding(approval, productionTarget).valid, true);
  for (const key of ['databaseFingerprint', 'bucketFingerprint', 'prefixFingerprint']) {
    assert.equal(validateBootstrapTargetBinding({
      validation: { bootstrapStatus: { ...approval.validation.bootstrapStatus, [key]: sha('f') } }
    }, productionTarget).valid, false);
  }

  console.log('生产灾备证据绑定测试通过：RPO/RTO、隔离 Bucket 与空库目标指纹均为硬门禁。');
}

run();
