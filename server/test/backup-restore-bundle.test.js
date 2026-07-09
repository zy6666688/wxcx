const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

process.env.S3_ENDPOINT = 'http://127.0.0.1:9000';
process.env.S3_ACCESS_KEY_ID = 'test-access';
process.env.S3_SECRET_ACCESS_KEY = 'test-secret';
process.env.S3_SERVER_SIDE_ENCRYPTION = 'AES256';

const backupOps = require('../src/ops/backup-production');
const restoreOps = require('../src/ops/restore-production');
const { runS3Probe } = require('../src/ops/test-s3');
const { REQUIRED_COLUMNS, inspectConnection, verifyCurrentStoreReadOnly } = require('../src/ops/test-postgres');
const { prepareBackupSource, verifyBackup } = restoreOps;

async function run() {
  const uri = 's3://offsite-backups/invoices/production-20260714T120000Z';
  assert.throws(() => restoreOps.s3Target('s3://offsite-backups/../production'), /无效路径段/);
  const dump = Buffer.from('verified-postgres-dump');
  const manifest = Buffer.from(JSON.stringify({
    ok: true,
    backupUri: uri,
    startedAt: '2026-07-14T12:00:00.000Z',
    finishedAt: '2026-07-14T12:02:00.000Z',
    durationMs: 120000,
    rpo: {
      ok: true,
      targetMinutes: 15,
      observedLagMinutes: 2,
      recoveryPointAt: '2026-07-14T12:00:00.000Z',
      evidenceRef: 'cos://evidence/pitr-20260714.json'
    },
    steps: [
      { name: 'postgres_dump', ok: true, sha256: crypto.createHash('sha256').update(dump).digest('hex') },
      { name: 'object_mirror', ok: true, target: 'offsite-backups/invoices/production-20260714T120000Z/objects', objectCount: 2, totalBytes: 42, inventorySha256: crypto.createHash('sha256').update('objects').digest('hex') }
    ]
  }));
  const requested = [];
  const execute = (_command, args) => {
    const source = args[args.indexOf('cp') + 1];
    const mount = args[args.indexOf('-v') + 1];
    const backupRoot = mount.slice(0, -':/backup'.length);
    const file = path.basename(source);
    requested.push(source);
    fs.writeFileSync(path.join(backupRoot, file), file === 'manifest.json' ? manifest : dump);
    return { ok: true, status: 0, stdout: '', stderr: '' };
  };

  const prepared = await prepareBackupSource(uri, execute);
  try {
    assert.deepEqual(requested, [
      'source/offsite-backups/invoices/production-20260714T120000Z/manifest.json',
      'source/offsite-backups/invoices/production-20260714T120000Z/postgres.dump'
    ]);
    assert.equal(prepared.actualHash, crypto.createHash('sha256').update(dump).digest('hex'));
    await fsp.writeFile(path.join(prepared.backupRoot, 'postgres.dump'), 'tampered');
    await assert.rejects(() => verifyBackup(prepared.backupRoot), /hash 校验失败/);
  } finally {
    await fsp.rm(prepared.backupRoot, { recursive: true, force: true });
  }

  const tamperedEvidenceRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'backup-rpo-'));
  try {
    const tamperedManifest = JSON.parse(manifest.toString('utf8'));
    tamperedManifest.rpo.observedLagMinutes = 1;
    await fsp.writeFile(path.join(tamperedEvidenceRoot, 'manifest.json'), JSON.stringify(tamperedManifest));
    await fsp.writeFile(path.join(tamperedEvidenceRoot, 'postgres.dump'), dump);
    await assert.rejects(() => verifyBackup(tamperedEvidenceRoot), /RPO 证据/);
  } finally {
    await fsp.rm(tamperedEvidenceRoot, { recursive: true, force: true });
  }

  const digest = `registry.example.com/ops/postgres@sha256:${'a'.repeat(64)}`;
  assert.equal(backupOps.toolImage('POSTGRES_TOOL_IMAGE', '', { NODE_ENV: 'production', POSTGRES_TOOL_IMAGE: digest }), digest);
  assert.throws(
    () => backupOps.toolImage('POSTGRES_TOOL_IMAGE', '', { NODE_ENV: 'production', POSTGRES_TOOL_IMAGE: 'postgres:16-alpine' }),
    /sha256/
  );
  assert.equal(restoreOps.toolImage('POSTGRES_TOOL_IMAGE', '', { NODE_ENV: 'production', POSTGRES_TOOL_IMAGE: digest }), digest);
  const backupStorage = backupOps.backupObjectStorage('invoice-backup-guangzhou', {
    NODE_ENV: 'production',
    BACKUP_S3_ENDPOINT: 'https://cos.ap-guangzhou.myqcloud.com',
    BACKUP_S3_BUCKET: 'invoice-backup-guangzhou',
    BACKUP_S3_ACCESS_KEY_ID: 'backup-access',
    BACKUP_S3_SECRET_ACCESS_KEY: 'backup-secret'
  });
  assert.equal(backupStorage.bucket, 'invoice-backup-guangzhou');
  assert.throws(() => backupOps.backupObjectStorage('invoice-backup-guangzhou', {
    NODE_ENV: 'production',
    BACKUP_S3_ENDPOINT: 'https://cos.ap-shanghai.myqcloud.com',
    BACKUP_S3_BUCKET: 'invoice-backup-guangzhou',
    BACKUP_S3_ACCESS_KEY_ID: 'backup-access',
    BACKUP_S3_SECRET_ACCESS_KEY: 'backup-secret'
  }), /广州 COS/);
  assert.equal(restoreOps.backupObjectStorage('invoice-backup-guangzhou', {
    NODE_ENV: 'production',
    BACKUP_S3_ENDPOINT: 'https://cos.ap-guangzhou.myqcloud.com',
    BACKUP_S3_BUCKET: 'invoice-backup-guangzhou',
    BACKUP_S3_ACCESS_KEY_ID: 'backup-access',
    BACKUP_S3_SECRET_ACCESS_KEY: 'backup-secret'
  }).bucket, 'invoice-backup-guangzhou');

  const temporaryDirectory = await fsp.mkdtemp(path.join(os.tmpdir(), 'pg-ca-'));
  try {
    const ca = path.join(temporaryDirectory, 'ca.pem');
    await fsp.writeFile(ca, 'test-ca');
    const tls = restoreOps.postgresTls(`postgresql://user:pass@db.example.com:5432/invoice_restore?sslmode=verify-full&sslrootcert=${encodeURIComponent(ca)}`, { NODE_ENV: 'production' });
    assert.equal(tls.verifyFull, true);
    assert.equal(tls.caFile, path.resolve(ca));
    assert.ok(restoreOps.postgresDockerSecurityArgs(tls).includes('PGSSLMODE=verify-full'));
    assert.throws(
      () => restoreOps.postgresTls('postgresql://user:pass@db.example.com:5432/invoice_restore', { NODE_ENV: 'production' }),
      /verify-full/
    );
  } finally {
    await fsp.rm(temporaryDirectory, { recursive: true, force: true });
  }

  const isolated = restoreOps.restoreObjectStorage({
    NODE_ENV: 'production',
    RESTORE_S3_ENDPOINT: 'https://cos.example.com',
    RESTORE_S3_BUCKET: 'invoice-restore-drill',
    RESTORE_S3_ACCESS_KEY_ID: 'restore-access',
    RESTORE_S3_SECRET_ACCESS_KEY: 'restore-secret'
  });
  assert.equal(isolated.bucket, 'invoice-restore-drill');
  assert.throws(() => restoreOps.restoreObjectStorage({
    NODE_ENV: 'production',
    RESTORE_S3_ENDPOINT: 'https://cos.example.com',
    RESTORE_S3_BUCKET: 'invoice-restore-drill',
    RESTORE_S3_ACCESS_KEY_ID: 'test-access',
    RESTORE_S3_SECRET_ACCESS_KEY: 'restore-secret'
  }), /独立于生产对象存储的凭证/);
  assert.throws(() => restoreOps.restoreObjectStorage({
    NODE_ENV: 'production',
    RESTORE_S3_ENDPOINT: 'https://cos.ap-guangzhou.myqcloud.com',
    RESTORE_S3_BUCKET: 'invoice-restore-drill',
    RESTORE_S3_ACCESS_KEY_ID: 'restore-access',
    RESTORE_S3_SECRET_ACCESS_KEY: 'backup-secret',
    BACKUP_S3_ACCESS_KEY_ID: 'backup-access',
    BACKUP_S3_SECRET_ACCESS_KEY: 'backup-secret'
  }), /独立于备份对象存储的凭证/);

  let stored;
  let deleted = false;
  const successfulProbe = await runS3Probe({
    async putObject(input) { stored = input.buffer; return { storageProvider: 's3', objectKey: 'readiness/probe' }; },
    async getObjectBuffer() { if (deleted) throw new Error('not found'); return stored; },
    async getObjectMetadata() { return { serverSideEncryption: 'AES256' }; },
    async getUnsignedObjectStatus() { return 403; },
    async deleteObject() { deleted = true; }
  });
  assert.equal(successfulProbe.ok, true);
  assert.deepEqual(successfulProbe.cleanup, { attempted: true, deleteOk: true, verifiedAbsent: true, error: '' });

  deleted = false;
  const failedProbe = await runS3Probe({
    async putObject(input) { stored = input.buffer; return { storageProvider: 's3', objectKey: 'readiness/failing-probe' }; },
    async getObjectBuffer() { if (deleted) throw new Error('not found'); return stored; },
    async getObjectMetadata() { throw new Error('metadata unavailable'); },
    async getUnsignedObjectStatus() { return 403; },
    async deleteObject() { deleted = true; }
  });
  assert.equal(failedProbe.ok, false);
  assert.equal(failedProbe.probeError, 'metadata unavailable');
  assert.equal(failedProbe.cleanup.verifiedAbsent, true);
  let uncertainUploadCleanup = false;
  const uncertainUpload = await runS3Probe({
    async putObject() { throw new Error('upload response lost'); },
    async getObjectBuffer() { throw new Error('not found'); },
    async getObjectMetadata() { return { serverSideEncryption: 'AES256' }; },
    async getUnsignedObjectStatus() { return 403; },
    async deleteObject(file) { uncertainUploadCleanup = file.objectKey.startsWith('readiness/preview_invoice/'); }
  });
  assert.equal(uncertainUpload.ok, false);
  assert.equal(uncertainUploadCleanup, true);
  assert.equal(uncertainUpload.cleanup.deleteOk, true);

  const schemaRows = Object.entries(REQUIRED_COLUMNS).flatMap(([table, columns]) => columns.map((column) => ({ table_name: table, column_name: column })));
  const connection = await inspectConnection({
    async query(sql) {
      if (sql.includes('SELECT 1::int')) return { rows: [{ value: 1 }] };
      if (sql.includes('pg_stat_ssl')) return { rows: [{ ssl: true, version: 'TLSv1.3', cipher: 'TLS_AES_256_GCM_SHA384' }] };
      return { rows: schemaRows };
    }
  });
  assert.equal(connection.selectOneOk, true);
  assert.equal(connection.schema.ok, true);
  assert.equal(connection.tls.enabled, true);
  const statements = [];
  const readOnlyVerification = await verifyCurrentStoreReadOnly({
    async query(sql) {
      statements.push(sql);
      if (sql.includes('normalized_store_meta')) return { rows: [{ normalized_meta_count: 1, app_state_count: 0, orphan_item_count: 0, orphan_check_count: 0, request_projection_mismatch_count: 0, item_projection_mismatch_count: 0, automation_projection_mismatch_count: 0, file_projection_mismatch_count: 0 }] };
      return { rows: [] };
    }
  });
  assert.equal(readOnlyVerification.ok, true);
  assert.equal(statements[0], 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(statements.at(-1), 'COMMIT');

  const opsWorkflow = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/ops-sample-only-production.yml'), 'utf8');
  assert.match(opsWorkflow, /group:\s*production-sample-only-data-plane/);
  assert.match(opsWorkflow, /BACKUP_S3_ENDPOINT:\s*https:\/\/cos\.ap-guangzhou\.myqcloud\.com/);
  assert.match(opsWorkflow, /RESTORE_S3_BUCKET/);
  assert.match(opsWorkflow, /PITR_LATEST_RECOVERY_POINT_AT/);
  assert.doesNotMatch(opsWorkflow, /docker\.sock/);

  console.log('远程备份包测试通过：下载、hash、固定工具镜像、TLS CA 与隔离恢复对象存储均正常。');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
