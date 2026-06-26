const { spawnSync } = require('node:child_process');
const fsp = require('node:fs/promises');
const path = require('node:path');
const config = require('../config');
const { recordOpsReport } = require('../ops-report-service');

function timestamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    ...options
  });
  return {
    command,
    args,
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    ok: result.status === 0
  };
}

async function run() {
  const backupRoot = path.resolve(config.backupDir, `production-${timestamp()}`);
  await fsp.mkdir(backupRoot, { recursive: true });
  const manifest = {
    ok: true,
    generatedAt: new Date().toISOString(),
    backupRoot,
    storageBackend: config.storageBackend,
    fileStorageProvider: config.fileStorageProvider,
    steps: []
  };

  if (config.storageBackend === 'postgres' && config.databaseUrl) {
    const dumpFile = path.join(backupRoot, 'postgres.dump');
    const pgDump = runCommand('pg_dump', ['--format=custom', '--file', dumpFile, config.databaseUrl]);
    manifest.steps.push({ name: 'postgres_dump', dumpFile, ...pgDump });
    if (!pgDump.ok) manifest.ok = false;
  } else {
    manifest.steps.push({
      name: 'postgres_dump',
      skipped: true,
      reason: 'STORAGE_BACKEND 不是 postgres 或 DATABASE_URL 未配置'
    });
  }

  if (config.fileStorageProvider === 's3' && config.s3Bucket) {
    const target = process.env.S3_BACKUP_URI || '';
    if (target) {
      const s3Sync = runCommand('aws', ['s3', 'sync', `s3://${config.s3Bucket}`, target, '--exact-timestamps']);
      manifest.steps.push({ name: 's3_sync', source: `s3://${config.s3Bucket}`, target, ...s3Sync });
      if (!s3Sync.ok) manifest.ok = false;
    } else {
      manifest.steps.push({
        name: 's3_sync',
        skipped: true,
        reason: 'S3_BACKUP_URI 未配置'
      });
    }
  } else {
    manifest.steps.push({
      name: 's3_sync',
      skipped: true,
      reason: 'FILE_STORAGE_PROVIDER 不是 s3 或 S3_BUCKET 未配置'
    });
  }

  await fsp.writeFile(path.join(backupRoot, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  await recordOpsReport({ accountId: 'backup-script' }, {
    type: 'backup',
    status: manifest.ok ? 'pass' : 'fail',
    summary: manifest.ok ? '生产备份脚本执行完成' : '生产备份脚本执行失败，请检查 manifest 步骤',
    detail: manifest
  }).catch(() => {});
  console.log(JSON.stringify(manifest, null, 2));
  if (!manifest.ok) process.exitCode = 1;
}

run().catch((error) => {
  console.error(JSON.stringify({
    ok: false,
    code: error.code || 'BACKUP_FAILED',
    message: error.message
  }, null, 2));
  process.exitCode = 1;
});
