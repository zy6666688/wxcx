const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('pg');
const config = require('../config');
const { recordOpsReport } = require('../ops-report-service');
const { postgresClientOptions } = require('../db/postgres-client-options');
const { readBusinessState } = require('../repositories/business-repository');

const DEFAULT_POSTGRES_TOOL_IMAGE = 'postgres:16-alpine';
const DEFAULT_MC_TOOL_IMAGE = 'minio/mc:RELEASE.2025-04-16T18-13-26Z';
const DIGEST_IMAGE_PATTERN = /^[a-z0-9][a-z0-9._/-]*(?::[a-z0-9._-]+)?@sha256:[a-f0-9]{64}$/i;

function db(urlText) {
  const url = new URL(urlText);
  return {
    host: ['127.0.0.1', 'localhost'].includes(url.hostname) ? 'host.docker.internal' : url.hostname,
    port: url.port || '5432',
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, '')
  };
}

function run(command, args, env = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 100 * 1024 * 1024, env: { ...process.env, ...env } });
  return { ok: result.status === 0, status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function runBinary(command, args, env = {}) {
  const result = spawnSync(command, args, { encoding: null, maxBuffer: 100 * 1024 * 1024, env: { ...process.env, ...env } });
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
  const configuredCa = String(url.searchParams.get('sslrootcert') || environment.RESTORE_PGSSLROOTCERT || environment.PGSSLROOTCERT || '').trim();
  const caFile = configuredCa ? path.resolve(configuredCa) : '';
  const production = String(environment.NODE_ENV || config.nodeEnv) === 'production';
  if (production && !verifyFull) throw new Error('生产 pg_restore 要求 RESTORE_DATABASE_URL 使用 sslmode=verify-full');
  if (production && (!caFile || !fs.existsSync(caFile))) {
    throw new Error('生产 pg_restore 要求挂载有效 RESTORE_PGSSLROOTCERT CA 文件');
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

function storageHost(endpointText, accessKeyId, secretAccessKey) {
  const endpoint = new URL(endpointText);
  if (['127.0.0.1', 'localhost'].includes(endpoint.hostname)) endpoint.hostname = 'host.docker.internal';
  endpoint.username = accessKeyId;
  endpoint.password = secretAccessKey;
  return endpoint.toString();
}

function backupObjectStorage(expectedBucket = '', environment = process.env) {
  const endpoint = String(environment.BACKUP_S3_ENDPOINT || '').trim();
  const bucket = String(environment.BACKUP_S3_BUCKET || expectedBucket || '').trim();
  const accessKeyId = String(environment.BACKUP_S3_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = String(environment.BACKUP_S3_SECRET_ACCESS_KEY || '').trim();
  const production = String(environment.NODE_ENV || config.nodeEnv) === 'production';
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    if (!production && config.s3Endpoint && config.s3AccessKeyId && config.s3SecretAccessKey) {
      return {
        bucket: expectedBucket,
        endpoint: new URL(config.s3Endpoint).origin,
        host: storageHost(config.s3Endpoint, config.s3AccessKeyId, config.s3SecretAccessKey)
      };
    }
    throw new Error('远程恢复必须配置独立 BACKUP_S3_ENDPOINT/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY');
  }
  const parsedEndpoint = new URL(endpoint);
  if (production && parsedEndpoint.href !== 'https://cos.ap-guangzhou.myqcloud.com/') {
    throw new Error('生产远程恢复源必须使用广州 COS 官方端点');
  }
  if (expectedBucket && bucket !== expectedBucket) throw new Error('BACKUP_S3_BUCKET 与 RESTORE_BACKUP_URI 不一致');
  if (bucket === config.s3Bucket || accessKeyId === config.s3AccessKeyId || secretAccessKey === config.s3SecretAccessKey) {
    throw new Error('备份 COS Bucket 和凭证必须独立于生产对象存储');
  }
  return { bucket, endpoint: parsedEndpoint.origin, host: storageHost(endpoint, accessKeyId, secretAccessKey) };
}

function restoreObjectStorage(environment = process.env) {
  const endpoint = String(environment.RESTORE_S3_ENDPOINT || '').trim();
  const bucket = String(environment.RESTORE_S3_BUCKET || '').trim();
  const accessKeyId = String(environment.RESTORE_S3_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = String(environment.RESTORE_S3_SECRET_ACCESS_KEY || '').trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error('恢复对象必须配置独立 RESTORE_S3_ENDPOINT/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY');
  }
  if (!/^[a-z0-9][a-z0-9._-]{1,62}$/i.test(bucket)) throw new Error('RESTORE_S3_BUCKET 无效');
  const parsedEndpoint = new URL(endpoint);
  if (String(environment.NODE_ENV || config.nodeEnv) === 'production' && parsedEndpoint.protocol !== 'https:') {
    throw new Error('生产 RESTORE_S3_ENDPOINT 必须使用 HTTPS');
  }
  if (bucket === config.s3Bucket) throw new Error('RESTORE_S3_BUCKET 禁止指向生产 Bucket');
  if (accessKeyId === config.s3AccessKeyId || secretAccessKey === config.s3SecretAccessKey) {
    throw new Error('RESTORE S3 必须使用独立于生产对象存储的凭证');
  }
  if (accessKeyId === String(environment.BACKUP_S3_ACCESS_KEY_ID || '').trim()
    || secretAccessKey === String(environment.BACKUP_S3_SECRET_ACCESS_KEY || '').trim()) {
    throw new Error('RESTORE S3 必须使用独立于备份对象存储的凭证');
  }
  return { bucket, endpoint: parsedEndpoint.origin, host: storageHost(endpoint, accessKeyId, secretAccessKey) };
}

function s3Target(uri) {
  const value = String(uri || '').trim();
  if (!/^s3:\/\//i.test(value)) throw new Error('备份 URI 必须使用 s3://bucket/prefix 格式');
  const target = value.replace(/^s3:\/\//i, '').replace(/\/+$/, '');
  if (!target || target.startsWith('/')) throw new Error('备份 URI 缺少 Bucket');
  if (/[\\\0\r\n]/.test(target) || target.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('备份 URI 包含无效路径段');
  }
  return target;
}

async function materializeRemoteBackup(uri, backupRoot, execute = run, mcImage = toolImage('MINIO_MC_TOOL_IMAGE', DEFAULT_MC_TOOL_IMAGE), options = {}) {
  const target = s3Target(uri);
  const sourceStorage = backupObjectStorage(target.split('/')[0]);
  await fsp.mkdir(backupRoot, { recursive: true });
  for (const file of ['manifest.json', 'postgres.dump']) {
    const versionArgs = file === 'manifest.json' && options.manifestObjectVersionId
      ? ['--version-id', String(options.manifestObjectVersionId)]
      : [];
    const result = execute('docker', [
      'run', '--rm', '-e', 'MC_HOST_source', '-v', `${backupRoot}:/backup`, mcImage,
      'cp', ...versionArgs, `source/${target}/${file}`, `/backup/${file}`
    ], { MC_HOST_source: sourceStorage.host });
    if (!result.ok) throw new Error(`远程备份下载失败：${file} ${result.stderr || ''}`.trim());
  }
}

async function verifyBackup(backupRoot, options = {}) {
  let manifest;
  const manifestBytes = await fsp.readFile(path.join(backupRoot, 'manifest.json')).catch((error) => {
    throw new Error(`manifest.json 无效：${error.message}`);
  });
  const manifestSha256 = crypto.createHash('sha256').update(manifestBytes).digest('hex');
  const expectedManifestSha256 = String(options.expectedManifestSha256 || '').toLowerCase();
  if (expectedManifestSha256 && (!/^[a-f0-9]{64}$/.test(expectedManifestSha256) || manifestSha256 !== expectedManifestSha256)) {
    throw new Error('manifest.json 与外部 SHA-256 锚不一致');
  }
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'));
  } catch (error) {
    throw new Error(`manifest.json 无效：${error.message}`);
  }
  if (!manifest || manifest.ok !== true || !Array.isArray(manifest.steps)) throw new Error('manifest.json 未标记为可恢复备份');
  if (options.requireProductionBinding) {
    const target = manifest.productionTarget || {};
    if (manifest.schemaVersion !== 2
      || manifest.artifactKind !== 'sample_only_production_backup'
      || !String(manifest.backupId || '').trim()
      || !/^[a-f0-9]{64}$/i.test(target.databaseFingerprint || '')
      || !/^[a-f0-9]{64}$/i.test(target.bucketFingerprint || '')
      || !/^[a-f0-9]{64}$/i.test(target.prefixFingerprint || '')) {
      throw new Error('manifest.json 缺少生产数据库/COS 指纹或备份身份');
    }
  }
  const startedMs = Date.parse(manifest.startedAt || '');
  const finishedMs = Date.parse(manifest.finishedAt || '');
  const durationMs = Number(manifest.durationMs);
  if (!Number.isFinite(startedMs) || !Number.isFinite(finishedMs) || finishedMs < startedMs || !Number.isFinite(durationMs)
    || Math.abs((finishedMs - startedMs) - durationMs) > 1000) {
    throw new Error('manifest.json 缺少可验证的备份起止时间');
  }
  const rpo = manifest.rpo || {};
  const recoveryPointMs = Date.parse(rpo.recoveryPointAt || '');
  const targetMinutes = Number(rpo.targetMinutes);
  const observedLagMinutes = Number(rpo.observedLagMinutes);
  const calculatedLagMinutes = (finishedMs - recoveryPointMs) / 60000;
  if (rpo.ok !== true || !Number.isFinite(recoveryPointMs) || recoveryPointMs > finishedMs
    || !Number.isFinite(targetMinutes) || targetMinutes <= 0 || targetMinutes > 15
    || !Number.isFinite(observedLagMinutes) || Math.abs(calculatedLagMinutes - observedLagMinutes) > 0.01
    || observedLagMinutes > targetMinutes || !String(rpo.evidenceRef || '').trim()) {
    throw new Error('manifest.json 缺少通过的 RPO 证据');
  }
  const dumpFile = path.join(backupRoot, 'postgres.dump');
  const actualHash = crypto.createHash('sha256').update(await fsp.readFile(dumpFile)).digest('hex');
  const expectedHash = (manifest.steps.find((step) => step.name === 'postgres_dump') || {}).sha256;
  if (!expectedHash || expectedHash !== actualHash) throw new Error('postgres.dump hash 校验失败');
  const objectStep = manifest.steps.find((step) => step.name === 'object_mirror' && step.ok);
  if (!objectStep || !objectStep.target || !Number.isFinite(objectStep.objectCount) || !Number.isFinite(objectStep.totalBytes) || !/^[a-f0-9]{64}$/i.test(objectStep.inventorySha256 || '')) {
    throw new Error('manifest.json 缺少可验证的对象镜像引用');
  }
  return { manifest, manifestSha256, dumpFile, actualHash, objectStep };
}

async function prepareBackupSource(source, execute = run, localDirectory = '', mcImage = toolImage('MINIO_MC_TOOL_IMAGE', DEFAULT_MC_TOOL_IMAGE), options = {}) {
  const remote = /^s3:\/\//i.test(source);
  const temporary = remote && !localDirectory;
  const backupRoot = remote
    ? (localDirectory ? path.resolve(localDirectory) : await fsp.mkdtemp(path.join(os.tmpdir(), 'invoice-restore-')))
    : path.resolve(source);
  try {
    if (remote) await materializeRemoteBackup(source, backupRoot, execute, mcImage, options);
    const verified = await verifyBackup(backupRoot, options);
    if (remote) {
      const target = s3Target(source);
      if (verified.manifest.backupUri && s3Target(verified.manifest.backupUri) !== target) throw new Error('manifest.json 的 backupUri 与恢复来源不一致');
      if (verified.objectStep.target !== `${target}/objects`) throw new Error('manifest.json 的对象镜像引用与恢复来源不一致');
    }
    if (options.expectedBackupId && String(verified.manifest.backupId || '') !== String(options.expectedBackupId)) {
      throw new Error('manifest.json 的 backupId 与外部恢复参数不一致');
    }
    return { backupRoot, temporary, ...verified };
  } catch (error) {
    if (temporary) await fsp.rm(backupRoot, { recursive: true, force: true });
    throw error;
  }
}

function findRecordedBackupReport(store = {}, expected = {}, settings = config) {
  const reports = Array.isArray(store.opsRunReports) ? store.opsRunReports : [];
  const report = reports.find((item) => item
    && item.id === expected.reportId
    && item.type === 'backup'
    && item.status === 'pass'
    && item.createdBy === 'backup-script');
  if (!report) throw new Error('恢复来源未找到已成功登记的生产备份报告');
  const { validateBackupOpsReport } = require('../production-readiness-service');
  const validated = validateBackupOpsReport(report, settings);
  const detail = report.detail || {};
  if (!validated.valid
    || String(detail.backupId || '') !== String(expected.backupId || '')
    || String(detail.backupUri || '') !== String(expected.backupUri || '')
    || String(detail.manifestSha256 || '').toLowerCase() !== String(expected.manifestSha256 || '').toLowerCase()
    || String(detail.backupObjectVersionId || '') !== String(expected.manifestObjectVersionId || '')) {
    throw new Error('恢复来源与已登记备份的 URI、版本、哈希或生产目标不一致');
  }
  return report;
}

function objectInventory(stdout, root, options = {}) {
  const alias = String(options.alias || 'source');
  const host = String(options.host || backupObjectStorage(String(root || '').split('/')[0]).host);
  const mcImage = String(options.mcImage || toolImage('MINIO_MC_TOOL_IMAGE', DEFAULT_MC_TOOL_IMAGE));
  const rows = String(stdout || '').split(/\r?\n/).filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch (_) { return null; }
  }).filter((row) => row && (row.type === 'file' || row.key || row.name));
  let ok = true;
  const entries = rows.map((row) => {
    const key = String(row.key || row.name || '').replace(/^\/+/, '');
    const content = runBinary('docker', [
      'run', '--rm', '-e', `MC_HOST_${alias}`, mcImage,
      'cat', `${alias}/${String(root).replace(/\/+$/, '')}/${key}`
    ], { [`MC_HOST_${alias}`]: host });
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
  const client = new Client(postgresClientOptions(databaseUrl, { caEnvName: 'RESTORE_PGSSLROOTCERT' }));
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

async function main() {
  const startedMs = Date.now();
  const startedAt = new Date().toISOString();
  const postgresImage = toolImage('POSTGRES_TOOL_IMAGE', DEFAULT_POSTGRES_TOOL_IMAGE);
  const mcImage = toolImage('MINIO_MC_TOOL_IMAGE', DEFAULT_MC_TOOL_IMAGE);
  const remoteBackupUri = String(process.env.RESTORE_BACKUP_URI || '').trim();
  const localBackupDirectory = String(process.env.RESTORE_BACKUP_DIR || '').trim();
  const backupSource = remoteBackupUri || localBackupDirectory;
  const restoreUrl = String(process.env.RESTORE_DATABASE_URL || '');
  if (!backupSource || !restoreUrl) throw new Error('RESTORE_BACKUP_URI/RESTORE_BACKUP_DIR 和 RESTORE_DATABASE_URL 必须配置');
  const productionRestore = String(process.env.NODE_ENV || config.nodeEnv) === 'production';
  const expectedBackup = {
    reportId: String(process.env.RESTORE_BACKUP_REPORT_ID || '').trim(),
    backupId: String(process.env.RESTORE_BACKUP_ID || '').trim(),
    backupUri: remoteBackupUri,
    manifestSha256: String(process.env.RESTORE_BACKUP_MANIFEST_SHA256 || '').trim().toLowerCase(),
    manifestObjectVersionId: String(process.env.RESTORE_BACKUP_VERSION_ID || '').trim()
  };
  if (productionRestore && (!expectedBackup.reportId
    || !expectedBackup.backupId
    || !/^[a-f0-9]{64}$/.test(expectedBackup.manifestSha256)
    || !expectedBackup.manifestObjectVersionId
    || /[\0\r\n]/.test(expectedBackup.manifestObjectVersionId))) {
    throw new Error('生产恢复必须提供已登记备份的 reportId、backupId、外部 manifest SHA-256 和 COS VersionId');
  }
  const backupStorage = /^s3:\/\//i.test(backupSource)
    ? backupObjectStorage(s3Target(backupSource).split('/')[0])
    : null;
  if (process.env.RESTORE_CONFIRM_ISOLATED !== '1') throw new Error('必须设置 RESTORE_CONFIRM_ISOLATED=1 确认目标为隔离临时环境');
  const target = db(restoreUrl);
  const source = config.databaseUrl ? db(config.databaseUrl) : null;
  if (source && target.host === source.host && target.port === source.port && target.user === source.user && target.database === source.database) {
    throw new Error('禁止将恢复演练直接指向生产 DATABASE_URL');
  }
  if (!/(restore|drill|temp|tmp)/i.test(target.database)) throw new Error('恢复目标数据库名必须明确包含 restore、drill、temp 或 tmp');
  const targetTls = postgresTls(restoreUrl);
  const restoreStorage = restoreObjectStorage();
  const backupBucket = /^s3:\/\//i.test(backupSource) ? s3Target(backupSource).split('/')[0] : '';
  if (restoreStorage.bucket === backupBucket) throw new Error('RESTORE_S3_BUCKET 必须独立于备份 Bucket');
  const materializeDirectory = remoteBackupUri && localBackupDirectory && !/^s3:\/\//i.test(localBackupDirectory) ? localBackupDirectory : '';
  const prepared = await prepareBackupSource(backupSource, run, materializeDirectory, mcImage, {
    expectedBackupId: expectedBackup.backupId,
    expectedManifestSha256: expectedBackup.manifestSha256,
    manifestObjectVersionId: expectedBackup.manifestObjectVersionId,
    requireProductionBinding: productionRestore
  });
  try {
    const { backupRoot, manifest, manifestSha256, actualHash } = prepared;
    const sourceBackupReport = productionRestore
      ? findRecordedBackupReport(await readBusinessState(), expectedBackup)
      : null;
    const restored = run('docker', [
      'run', '--rm', '--add-host', 'host.docker.internal:host-gateway', '-e', 'PGPASSWORD',
      ...postgresDockerSecurityArgs(targetTls),
      '-v', `${backupRoot}:/backup:ro`, postgresImage,
      'pg_restore', '--exit-on-error', '--no-owner', '-h', target.host, '-p', target.port, '-U', target.user, '-d', target.database, '/backup/postgres.dump'
    ], { PGPASSWORD: target.password });
    const verified = restored.ok ? run(process.execPath, ['src/db/verify.js'], {
      STORAGE_BACKEND: 'postgres',
      DATABASE_URL: restoreUrl,
      PGSSLROOTCERT: targetTls.caFile
    }) : { ok: false, stderr: 'restore failed' };
    const expectedSnapshot = (manifest.steps.find((step) => step.name === 'database_snapshot') || {}).snapshot;
    const actualSnapshot = restored.ok ? await databaseSnapshot(restoreUrl).catch((error) => ({ error: error.message })) : { error: 'restore failed' };
    const databaseReconciled = Boolean(expectedSnapshot && !actualSnapshot.error && JSON.stringify(expectedSnapshot) === JSON.stringify(actualSnapshot));
    const objectStep = manifest.steps.find((step) => step.name === 'object_mirror' && step.ok);
    const restorePrefix = String(process.env.RESTORE_OBJECT_PREFIX || `restore-drill/${Date.now()}`).replace(/^\/+|\/+$/g, '');
    const objectRestore = objectStep
      ? run('docker', [
        'run', '--rm', '-e', 'MC_HOST_source', '-e', 'MC_HOST_restore', mcImage,
        'mirror', '--overwrite', `source/${objectStep.target}`, `restore/${restoreStorage.bucket}/${restorePrefix}`
      ], { MC_HOST_source: backupStorage.host, MC_HOST_restore: restoreStorage.host })
      : { ok: false, skipped: true, stderr: 'object backup metadata missing' };
    const restoredInventoryResult = objectRestore.ok ? run('docker', [
      'run', '--rm', '-e', 'MC_HOST_restore', mcImage,
      'ls', '--recursive', '--json', `restore/${restoreStorage.bucket}/${restorePrefix}`
    ], { MC_HOST_restore: restoreStorage.host }) : { ok: false, stdout: '', stderr: 'object restore failed' };
    const restoredInventory = objectInventory(restoredInventoryResult.stdout, `${restoreStorage.bucket}/${restorePrefix}`, {
      alias: 'restore',
      host: restoreStorage.host,
      mcImage
    });
    const objectsReconciled = Boolean(objectStep
      && restoredInventoryResult.ok
      && restoredInventory.ok
      && restoredInventory.objectCount === objectStep.objectCount
      && restoredInventory.totalBytes === objectStep.totalBytes
      && restoredInventory.inventorySha256 === objectStep.inventorySha256);
    const finishedAt = new Date().toISOString();
    const durationMs = Date.now() - startedMs;
    const rtoTargetMinutes = Number(process.env.RTO_TARGET_MINUTES || 120);
    const rto = {
      targetMinutes: rtoTargetMinutes,
      observedMinutes: durationMs / 60000,
      ok: Number.isFinite(rtoTargetMinutes) && rtoTargetMinutes > 0 && rtoTargetMinutes <= 120 && durationMs <= rtoTargetMinutes * 60000
    };
    const report = {
      ok: Boolean(restored.ok && verified.ok && databaseReconciled && objectRestore.ok && objectsReconciled && rto.ok),
      type: 'restore_drill',
      startedAt,
      finishedAt,
      generatedAt: finishedAt,
      durationMs,
      rto,
      sourceRpo: manifest.rpo,
      sourceBackupReportId: sourceBackupReport?.id || expectedBackup.reportId,
      sourceBackupId: manifest.backupId || expectedBackup.backupId,
      sourceBackupUri: remoteBackupUri,
      sourceManifestObjectUri: remoteBackupUri ? `${remoteBackupUri.replace(/\/+$/, '')}/manifest.json` : '',
      sourceBackupManifestSha256: manifestSha256,
      externalManifestSha256: expectedBackup.manifestSha256,
      sourceBackupObjectVersionId: expectedBackup.manifestObjectVersionId,
      sourceProductionTarget: manifest.productionTarget || {},
      sourceBackupBucket: remoteBackupUri ? s3Target(remoteBackupUri).split('/')[0] : '',
      sourceBackupEndpoint: backupStorage?.endpoint || '',
      toolImages: { postgres: postgresImage, mc: mcImage },
      backupRoot,
      restoredDatabase: target.database,
      restoredObjectBucket: restoreStorage.bucket,
      restoredObjectEndpoint: restoreStorage.endpoint,
      restoredObjectPrefix: restorePrefix,
      dumpSha256: actualHash,
      restore: restored,
      verification: verified,
      databaseReconciliation: { ok: databaseReconciled, expected: expectedSnapshot, actual: actualSnapshot },
      objectRestore,
      objectReconciliation: {
        ok: objectsReconciled,
        expected: {
          objectCount: objectStep && objectStep.objectCount,
          totalBytes: objectStep && objectStep.totalBytes,
          inventorySha256: objectStep && objectStep.inventorySha256
        },
        actual: restoredInventory
      }
    };
    const recorded = await recordOpsReport({ accountId: 'restore-script' }, {
      type: 'restore_drill',
      status: report.ok ? 'pass' : 'fail',
      summary: report.ok ? '隔离恢复演练通过' : '隔离恢复演练失败',
      detail: report
    });
    console.log(JSON.stringify({ ...report, opsReportId: recorded.report.id }, null, 2));
    if (!report.ok) process.exitCode = 1;
  } finally {
    if (prepared.temporary) await fsp.rm(prepared.backupRoot, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(JSON.stringify({ ok: false, code: error.code || 'RESTORE_FAILED', message: error.message }, null, 2));
    process.exitCode = 1;
  });
}

module.exports = {
  backupObjectStorage,
  DIGEST_IMAGE_PATTERN,
  findRecordedBackupReport,
  materializeRemoteBackup,
  postgresDockerSecurityArgs,
  postgresTls,
  prepareBackupSource,
  restoreObjectStorage,
  s3Target,
  toolImage,
  verifyBackup
};
