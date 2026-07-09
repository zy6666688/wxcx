'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const config = require('../config');
const { EMPTY_STORE } = require('../store');
const sqliteStore = require('./sqlite-store');
const postgresStore = require('./postgres-store');
const {
  APPEND_ONLY_TABLES,
  collectionRows,
  expectedCounts
} = require('./normalized-store-schema');
const fileStorage = require('../file-storage-service');
const { scanFileBuffer } = require('../file-scan-service');

function storedEntityCount(store) {
  return Object.values(store || {}).reduce((sum, value) => {
    if (Array.isArray(value)) return sum + value.length;
    if (value && typeof value === 'object') return sum + Object.keys(value).length;
    return sum;
  }, 0);
}

async function moveReferencedFiles(store) {
  const files = [
    ...(store.attachments || []),
    ...(store.invoiceFiles || [])
  ];
  const migrated = [];
  for (const file of files) {
    if (!file.objectKey || file.storageProvider === 's3') continue;
    const buffer = await fileStorage.getObjectBuffer(file);
    const actualSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    if (file.sha256 && file.sha256 !== actualSha256) {
      throw Object.assign(new Error(`文件哈希不一致：${file.id}`), { code: 'MIGRATION_FILE_HASH_MISMATCH' });
    }
    const scan = await scanFileBuffer(buffer, {
      tenantId: file.tenantId,
      fileId: file.id,
      role: file.role,
      fileName: file.originalName,
      mimeType: file.mimeType
    });
    const uploaded = await fileStorage.putObject({
      id: file.id,
      tenantId: file.tenantId,
      role: file.role,
      originalName: file.originalName,
      mimeType: file.mimeType,
      buffer
    });
    Object.assign(file, uploaded, scan);
    migrated.push({ id: file.id, objectKey: file.objectKey, bytes: buffer.length, sha256: actualSha256 });
  }
  return migrated;
}

function appendOnlySourceContained(source, target) {
  const sourceRows = collectionRows(source);
  const targetRows = collectionRows(target);
  return [...APPEND_ONLY_TABLES].every((table) => {
    const targetKeys = new Set((targetRows.get(table) || []).map((row) => row.entityKey));
    return (sourceRows.get(table) || []).every((row) => targetKeys.has(row.entityKey));
  });
}

async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw Object.assign(new Error('生产运行环境禁止导入 SQLite；请在停机迁移阶段完成后再切换 NODE_ENV=production'), {
      code: 'PRODUCTION_DATA_IMPORT_FORBIDDEN'
    });
  }
  if (config.storageBackend !== 'postgres' || !config.databaseUrl) {
    throw new Error('迁移目标必须配置 STORAGE_BACKEND=postgres 和 DATABASE_URL');
  }
  if (config.fileStorageProvider !== 's3') {
    throw new Error('迁移目标必须配置 FILE_STORAGE_PROVIDER=s3');
  }
  if (!fs.existsSync(config.sqliteFile)) {
    throw new Error(`SQLite 源文件不存在：${config.sqliteFile}`);
  }

  await postgresStore.migratePostgres();
  const existingTarget = await postgresStore.readPostgresStore(EMPTY_STORE);
  const existingCount = storedEntityCount(existingTarget);
  if (existingCount > 0 && process.env.ALLOW_NONEMPTY_POSTGRES_IMPORT !== '1') {
    throw Object.assign(new Error(`PostgreSQL 目标非空（${existingCount} 条），拒绝覆盖`), {
      code: 'POSTGRES_IMPORT_TARGET_NOT_EMPTY'
    });
  }

  const source = await sqliteStore.readSqliteStore(EMPTY_STORE);
  const sourceCounts = expectedCounts(source);
  const migratedFiles = await moveReferencedFiles(source);
  await postgresStore.writePostgresStore(source);
  const target = await postgresStore.readPostgresStore(EMPTY_STORE);
  const targetCounts = expectedCounts(target);
  const verification = await postgresStore.verifyPostgresStore(EMPTY_STORE);
  const appendOnlyCountKeys = new Set(['userConsents', 'auditEvents']);
  const countsMatch = Object.entries(sourceCounts).every(([key, count]) => (
    appendOnlyCountKeys.has(key) ? targetCounts[key] >= count : targetCounts[key] === count
  ));
  const appendOnlyComplete = appendOnlySourceContained(source, target);
  const result = {
    ok: countsMatch && appendOnlyComplete && verification.ok,
    source: { backend: 'sqlite', file: config.sqliteFile, counts: sourceCounts },
    target: { backend: 'postgres', counts: targetCounts, coreStoreMode: config.coreStoreMode },
    referencedFiles: { migrated: migratedFiles.length, items: migratedFiles },
    countsMatch,
    appendOnlyComplete,
    verification
  };
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  sqliteStore.closeSqliteStore();
  await postgresStore.closePostgresStore().catch(() => {});
});
