const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Client } = require('pg');
const config = require('../config');
const { recordOpsReport } = require('../ops-report-service');
const { postgresClientOptions } = require('../db/postgres-client-options');
const { databaseFingerprint } = require('./assert-empty-production');
const { objectStorageTargetFingerprints } = require('../file-storage-service');

const DEFAULT_POSTGRES_TOOL_IMAGE = 'postgres:16-alpine';
const DEFAULT_MC_TOOL_IMAGE = 'minio/mc:RELEASE.2025-04-16T18-13-26Z';
const DIGEST_IMAGE_PATTERN = /^[a-z0-9][a-z0-9._/-]*(?::[a-z0-9._-]+)?@sha256:[a-f0-9]{64}$/i;

function timestamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function runDocker(args, env = {}) {
  const result = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 100 * 1024 * 1024, env: { ...process.env, ...env } });
  return { ok: result.status === 0, status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function runDockerBinary(args, env = {}) {
  const result = spawnSync('docker', args, { encoding: null, maxBuffer: 100 * 1024 * 1024, env: { ...process.env, ...env } });
  return { ok: result.status === 0, status: result.status, stdout: result.stdout || Buffer.alloc(0), stderr: String(result.stderr || '') };
}

function toolImage(name, fallback = '', environment = process.env) {
  const value = String(environment[name] || fallback).trim();
  if (!value) throw new Error(`${name} 未配置`);
  if (String(environment.NODE_ENV || config.nodeEnv) === 'production' && !DIGEST_IMAGE_PATTERN.test(value)) {
    throw new Error(`生产环境 ${name} 必须固定为 image@sha256:<64hex>`);
  }
  return value;
}

function postgresTls(databaseUrl, environment = process.env) {
  const url = new URL(databaseUrl);
  const verifyFull = url.searchParams.get('sslmode') === 'verify-full';
  const configuredCa = String(url.searchParams.get('sslrootcert') || environment.PGSSLROOTCERT || '').trim();
  const caFile = configuredCa ? path.resolve(configuredCa) : '';
  const production = String(environment.NODE_ENV || config.nodeEnv) === 'production';
  if (production && !verifyFull) throw new Error('生产 pg_dump 要求 DATABASE_URL 使用 sslmode=verify-full');
  if (production && (!caFile || !fs.existsSync(caFile))) {
    throw new Error('生产 pg_dump 要求挂载有效 PGSSLROOTCERT CA 文件');
  }
  return { verifyFull, caFile };
}

function postgresDockerSecurityArgs(tls) {
  if (!tls.verifyFull || !tls.caFile) return [];
  return [
    '-e', 'PGSSLMODE=verify-full',
    '-e', 'PGSSLROOTCERT=/certs/postgres-ca.pem',
    '-v', `${tls.caFile}:/certs/postgres-ca.pem:ro`
  ];
}

function databaseArgs(databaseUrl) {
  const url = new URL(databaseUrl);
  return {
    host: ['127.0.0.1', 'localhost'].includes(url.hostname) ? 'host.docker.internal' : url.hostname,
    port: url.port || '5432',
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, '')
  };
}

function storageHost(endpointText, accessKeyId, secretAccessKey) {
  const endpoint = new URL(endpointText);
  if (['127.0.0.1', 'localhost'].includes(endpoint.hostname)) endpoint.hostname = 'host.docker.internal';
  endpoint.username = accessKeyId;
  endpoint.password = secretAccessKey;
  return endpoint.toString();
}

function sourceStorageHost() {
  return storageHost(config.s3Endpoint, config.s3AccessKeyId, config.s3SecretAccessKey);
}

function backupObjectStorage(targetBucket, environment = process.env) {
  const production = String(environment.NODE_ENV || config.nodeEnv) === 'production';
  const endpoint = String(environment.BACKUP_S3_ENDPOINT || '').trim();
  const bucket = String(environment.BACKUP_S3_BUCKET || targetBucket || '').trim();
  const accessKeyId = String(environment.BACKUP_S3_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = String(environment.BACKUP_S3_SECRET_ACCESS_KEY || '').trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error('备份对象存储必须配置独立 BACKUP_S3_ENDPOINT/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY');
  }
  const parsedEndpoint = new URL(endpoint);
  if (!/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(bucket)) throw new Error('BACKUP_S3_BUCKET 无效');
  if (production && parsedEndpoint.href !== 'https://cos.ap-guangzhou.myqcloud.com/') {
    throw new Error('生产备份对象存储必须使用广州 COS 官方端点');
  }
  if (bucket !== targetBucket) throw new Error('BACKUP_S3_BUCKET 必须与 S3_BACKUP_URI 的 Bucket 一致');
  if (bucket === config.s3Bucket) throw new Error('备份 Bucket 必须独立于生产 Bucket');
  if (accessKeyId === config.s3AccessKeyId || secretAccessKey === config.s3SecretAccessKey) {
    throw new Error('备份 COS 必须使用独立于生产对象存储的凭证');
  }
  return {
    bucket,
    endpoint: parsedEndpoint.origin,
    host: storageHost(endpoint, accessKeyId, secretAccessKey)
  };
}

async function sha256(file) {
  return crypto.createHash('sha256').update(await fsp.readFile(file)).digest('hex');
}

function productionTargetFingerprints(settings = config) {
  if (settings.storageBackend !== 'postgres' || settings.fileStorageProvider !== 's3') {
    throw new Error('生产备份只允许绑定 PostgreSQL 与 S3/COS 目标');
  }
  return {
    databaseFingerprint: databaseFingerprint(settings.databaseUrl),
    ...objectStorageTargetFingerprints('', settings)
  };
}

function parseObjectVersionStat(stdout) {
  const records = String(stdout || '').split(/\r?\n/).filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch (_) { return null; }
  }).filter(Boolean);
  const record = records.findLast((item) => item.status === 'success') || records.at(-1) || {};
  const versionId = String(record.versionID || record.versionId || record.version_id || '').trim();
  if (!versionId || versionId.length > 512 || /[\0\r\n]/.test(versionId)) {
    throw new Error('备份 manifest 未取得 COS 对象 VersionId；必须启用版本控制');
  }
  return { versionId, etag: String(record.etag || record.ETag || '').replace(/^"|"$/g, '') };
}

function objectInventory(stdout, root, mcImage) {
  const rows = String(stdout || '').split(/\r?\n/).filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch (_) { return null; }
  }).filter((row) => row && (row.type === 'file' || row.key || row.name))
    .filter((row) => !String(row.key || row.name || '').startsWith('restore-drill/'));
  let ok = true;
  const entries = rows.map((row) => {
    const key = String(row.key || row.name || '').replace(/^\/+/, '');
    const content = runDockerBinary([
      'run', '--rm', '-e', 'MC_HOST_source', mcImage,
      'cat', `source/${String(root).replace(/\/+$/, '')}/${key}`
    ], { MC_HOST_source: sourceStorageHost() });
    if (!content.ok) ok = false;
    return `${key}:${Number(row.size || 0)}:${crypto.createHash('sha256').update(content.stdout).digest('hex')}`;
  }).sort();
  return {
    ok,
    objectCount: entries.length,
    totalBytes: rows.reduce((sum, row) => sum + Number(row.size || 0), 0),
    inventorySha256: crypto.createHash('sha256').update(entries.join('\n')).digest('hex')
  };
}

async function databaseSnapshot(databaseUrl) {
  const client = new Client(postgresClientOptions(databaseUrl));
  await client.connect();
  try {
    const migrations = await client.query('SELECT version FROM schema_migrations ORDER BY version');
    const summary = await client.query(`
      SELECT
        (SELECT count(*)::int FROM invoice_requests) AS request_count,
        (SELECT COALESCE(sum(total_amount), 0)::text FROM invoice_requests) AS request_total,
        (SELECT count(*)::int FROM invoice_requests WHERE formal_invoice_number IS NOT NULL) AS formal_number_count,
        (SELECT count(*)::int FROM invoice_files) AS file_count,
        (SELECT count(*)::int FROM invoice_request_events) AS audit_event_count,
        (SELECT count(*)::int FROM automation_jobs) AS automation_job_count
    `);
    return { migrations: migrations.rows.map((row) => row.version), ...summary.rows[0] };
  } finally {
    await client.end();
  }
}

async function run() {
  const startedMs = Date.now();
  const startedAt = new Date().toISOString();
  const stamp = timestamp();
  const backupRoot = path.resolve(config.backupDir, `production-${stamp}`);
  await fsp.mkdir(backupRoot, { recursive: true });
  const postgresImage = toolImage('POSTGRES_TOOL_IMAGE', DEFAULT_POSTGRES_TOOL_IMAGE);
  const mcImage = toolImage('MINIO_MC_TOOL_IMAGE', DEFAULT_MC_TOOL_IMAGE);
  const manifest = {
    schemaVersion: 2,
    artifactKind: 'sample_only_production_backup',
    backupId: `backup_${stamp}_${crypto.randomBytes(8).toString('hex')}`,
    productionTarget: productionTargetFingerprints(),
    ok: true,
    startedAt,
    finishedAt: '',
    generatedAt: '',
    durationMs: 0,
    backupRoot,
    storageBackend: config.storageBackend,
    fileStorageProvider: config.fileStorageProvider,
    toolImages: { postgres: postgresImage, mc: mcImage },
    steps: []
  };

  if (config.storageBackend === 'postgres' && config.databaseUrl) {
    const db = databaseArgs(config.databaseUrl);
    const tls = postgresTls(config.databaseUrl);
    const dumpFile = path.join(backupRoot, 'postgres.dump');
    const result = runDocker([
      'run', '--rm', '--add-host', 'host.docker.internal:host-gateway', '-e', 'PGPASSWORD',
      ...postgresDockerSecurityArgs(tls),
      '-v', `${backupRoot}:/backup`, postgresImage,
      'pg_dump', '--format=custom', '--file=/backup/postgres.dump', '-h', db.host, '-p', db.port, '-U', db.user, '-d', db.database
    ], { PGPASSWORD: db.password });
    const exists = result.ok && await fsp.stat(dumpFile).then(() => true).catch(() => false);
    manifest.steps.push({ name: 'postgres_dump', ok: result.ok && exists, dumpFile: 'postgres.dump', sha256: exists ? await sha256(dumpFile) : '', status: result.status, stderr: result.stderr });
    if (!result.ok || !exists) manifest.ok = false;
    const snapshot = await databaseSnapshot(config.databaseUrl).catch((error) => ({ error: error.message }));
    manifest.steps.push({ name: 'database_snapshot', ok: !snapshot.error, snapshot });
    if (snapshot.error) manifest.ok = false;
  } else {
    manifest.steps.push({ name: 'postgres_dump', ok: false, reason: 'PostgreSQL 未配置' });
    manifest.ok = false;
  }

  const backupUri = String(process.env.S3_BACKUP_URI || '').trim();
  let remoteBundleTarget = '';
  if (config.fileStorageProvider === 's3' && config.s3Bucket && /^s3:\/\//i.test(backupUri)) {
    const target = backupUri.replace(/^s3:\/\//i, '').replace(/\/+$/, '');
    if (!target || target.startsWith('/')) throw new Error('S3_BACKUP_URI 缺少备份 Bucket');
    if (/[\\\0\r\n]/.test(target) || target.split('/').some((part) => !part || part === '.' || part === '..')) {
      throw new Error('S3_BACKUP_URI 包含无效路径段');
    }
    const targetBucket = target.split('/')[0];
    if (targetBucket === config.s3Bucket) throw new Error('S3_BACKUP_URI 必须使用独立备份 Bucket');
    const backupStorage = backupObjectStorage(targetBucket);
    remoteBundleTarget = `${target}/production-${stamp}`;
    manifest.backupUri = `s3://${remoteBundleTarget}`;
    manifest.backupStorage = { bucket: backupStorage.bucket, endpoint: backupStorage.endpoint };
    manifest.artifacts = { manifest: 'manifest.json', databaseDump: 'postgres.dump', objects: 'objects/' };
    const inventoryResult = runDocker([
      'run', '--rm', '-e', 'MC_HOST_source', mcImage,
      'ls', '--recursive', '--json', `source/${config.s3Bucket}`
    ], { MC_HOST_source: sourceStorageHost() });
    const inventory = objectInventory(inventoryResult.stdout, config.s3Bucket, mcImage);
    const result = runDocker([
      'run', '--rm', '-e', 'MC_HOST_source', '-e', 'MC_HOST_backup', mcImage,
      'mirror', '--overwrite', '--exclude', 'restore-drill/*', `source/${config.s3Bucket}`, `backup/${remoteBundleTarget}/objects`
    ], { MC_HOST_source: sourceStorageHost(), MC_HOST_backup: backupStorage.host });
    manifest.steps.push({ name: 'object_mirror', sourceBucket: config.s3Bucket, target: `${remoteBundleTarget}/objects`, ...inventory, ok: result.ok && inventoryResult.ok && inventory.ok, status: result.status, stderr: result.stderr || inventoryResult.stderr });
    if (!result.ok || !inventoryResult.ok || !inventory.ok) manifest.ok = false;
    const dumpUpload = runDocker([
      'run', '--rm', '-e', 'MC_HOST_backup', '-v', `${backupRoot}:/backup:ro`, mcImage,
      'cp', '/backup/postgres.dump', `backup/${remoteBundleTarget}/postgres.dump`
    ], { MC_HOST_backup: backupStorage.host });
    manifest.steps.push({ name: 'database_dump_upload', ok: dumpUpload.ok, target: `${remoteBundleTarget}/postgres.dump`, status: dumpUpload.status, stderr: dumpUpload.stderr });
    if (!dumpUpload.ok) manifest.ok = false;
  } else {
    manifest.steps.push({ name: 'object_mirror', ok: false, reason: 'S3_BACKUP_URI 或 S3 未配置' });
    manifest.ok = false;
  }

  manifest.finishedAt = new Date().toISOString();
  manifest.generatedAt = manifest.finishedAt;
  manifest.durationMs = Date.now() - startedMs;
  const rpoTargetMinutes = Number(process.env.RPO_TARGET_MINUTES || 15);
  const recoveryPointAt = String(process.env.PITR_LATEST_RECOVERY_POINT_AT || '').trim();
  const recoveryPointMs = Date.parse(recoveryPointAt);
  const finishedMs = Date.parse(manifest.finishedAt);
  const observedLagMinutes = Number.isFinite(recoveryPointMs)
    ? Math.max(0, (finishedMs - recoveryPointMs) / 60000)
    : null;
  manifest.rpo = {
    targetMinutes: rpoTargetMinutes,
    recoveryPointAt,
    observedLagMinutes,
    evidenceRef: String(process.env.PITR_EVIDENCE_REF || '').trim(),
    ok: Number.isFinite(rpoTargetMinutes) && rpoTargetMinutes > 0 && rpoTargetMinutes <= 15
      && recoveryPointMs <= finishedMs
      && observedLagMinutes !== null && observedLagMinutes <= rpoTargetMinutes
      && Boolean(String(process.env.PITR_EVIDENCE_REF || '').trim())
  };
  if (config.nodeEnv === 'production' && !manifest.rpo.ok) manifest.ok = false;
  const manifestFile = path.join(backupRoot, 'manifest.json');
  const manifestBuffer = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  const manifestSha256 = crypto.createHash('sha256').update(manifestBuffer).digest('hex');
  await fsp.writeFile(manifestFile, manifestBuffer);
  let manifestDelivery = { ok: false, versionId: '', etag: '', status: null, stderr: 'remote target missing' };
  if (remoteBundleTarget) {
    const backupStorage = backupObjectStorage(remoteBundleTarget.split('/')[0]);
    const manifestUpload = runDocker([
      'run', '--rm', '-e', 'MC_HOST_backup', '-v', `${backupRoot}:/backup:ro`, mcImage,
      'cp', '/backup/manifest.json', `backup/${remoteBundleTarget}/manifest.json`
    ], { MC_HOST_backup: backupStorage.host });
    if (manifestUpload.ok) {
      const stat = runDocker([
        'run', '--rm', '-e', 'MC_HOST_backup', mcImage,
        'stat', '--json', `backup/${remoteBundleTarget}/manifest.json`
      ], { MC_HOST_backup: backupStorage.host });
      try {
        const version = stat.ok ? parseObjectVersionStat(stat.stdout) : { versionId: '', etag: '' };
        manifestDelivery = { ok: stat.ok && Boolean(version.versionId), ...version, status: stat.status, stderr: stat.stderr };
      } catch (error) {
        manifestDelivery = { ok: false, versionId: '', etag: '', status: stat.status, stderr: error.message };
      }
    } else {
      manifestDelivery = { ok: false, versionId: '', etag: '', status: manifestUpload.status, stderr: manifestUpload.stderr };
    }
  }
  const report = {
    ...manifest,
    ok: manifest.ok && manifestDelivery.ok,
    manifestSha256,
    manifestObjectUri: manifest.backupUri ? `${manifest.backupUri}/manifest.json` : '',
    backupObjectVersionId: manifestDelivery.versionId,
    manifestObjectEtag: manifestDelivery.etag,
    steps: [
      ...manifest.steps,
      {
        name: 'manifest_upload',
        ok: manifestDelivery.ok,
        target: remoteBundleTarget ? `${remoteBundleTarget}/manifest.json` : '',
        versionId: manifestDelivery.versionId,
        etag: manifestDelivery.etag,
        status: manifestDelivery.status,
        stderr: manifestDelivery.stderr
      }
    ]
  };
  const recorded = await recordOpsReport({ accountId: 'backup-script' }, {
    type: 'backup',
    status: report.ok ? 'pass' : 'fail',
    summary: report.ok ? '生产备份完成' : '生产备份失败',
    detail: report
  });
  console.log(JSON.stringify({ ...report, opsReportId: recorded.report.id }, null, 2));
  if (!report.ok) process.exitCode = 1;
}

if (require.main === module) {
  run().catch((error) => {
    console.error(JSON.stringify({ ok: false, code: error.code || 'BACKUP_FAILED', message: error.message }, null, 2));
    process.exitCode = 1;
  });
}

module.exports = {
  backupObjectStorage,
  DIGEST_IMAGE_PATTERN,
  parseObjectVersionStat,
  postgresDockerSecurityArgs,
  postgresTls,
  productionTargetFingerprints,
  toolImage
};
