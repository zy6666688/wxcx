'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const {
  assertEmptyTableCounts,
  databaseFingerprint,
  validateObjectInventory
} = require('../src/ops/assert-empty-production');
const { parseListObjectsV2 } = require('../src/file-storage-service');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'data-disposition-'));
const databaseFile = path.join(root, 'store.sqlite');
const objectsDirectory = path.join(root, 'objects');
const outputFile = path.join(root, 'controlled', 'manifest.json');
const script = path.join(__dirname, '..', 'scripts', 'create-data-disposition-manifest.js');
const database = new DatabaseSync(databaseFile);
database.exec(`
  CREATE TABLE invoice_requests(entity_key TEXT PRIMARY KEY, payload TEXT NOT NULL);
  CREATE TABLE schema_migrations(version TEXT PRIMARY KEY);
  INSERT INTO invoice_requests VALUES ('request-test-1', '{}');
  INSERT INTO schema_migrations VALUES ('001');
`);
database.close();
fs.mkdirSync(objectsDirectory, { recursive: true });
fs.writeFileSync(path.join(objectsDirectory, 'formal-test.pdf'), 'not-a-production-file', 'utf8');

const before = crypto.createHash('sha256').update(fs.readFileSync(databaseFile)).digest('hex');
const result = spawnSync(process.execPath, [
  script,
  `--db=${databaseFile}`,
  `--objects=${objectsDirectory}`,
  `--output=${outputFile}`,
  '--reviewed-by=test-reviewer',
  '--reviewed-at=2026-07-15T00:00:00.000Z'
], { encoding: 'utf8' });
assert.equal(result.status, 0, result.stderr);
const manifest = JSON.parse(fs.readFileSync(outputFile, 'utf8'));
assert.equal(manifest.sourceDbSha256, before);
assert.equal(manifest.migrationPolicy, 'none');
assert.equal(manifest.records.length, 2);
assert.deepEqual(manifest.records.map((item) => [item.recordType, item.recordId]), [
  ['object_file', 'formal-test.pdf'],
  ['sqlite:invoice_requests', 'request-test-1']
]);
manifest.records.forEach((item) => {
  assert.equal(item.sourceDbSha256, before);
  assert.equal(item.disposition, 'exclude_test');
  assert.equal(item.reviewedBy, 'test-reviewer');
  assert.equal(item.reviewedAt, '2026-07-15T00:00:00.000Z');
});
const after = crypto.createHash('sha256').update(fs.readFileSync(databaseFile)).digest('hex');
assert.equal(after, before);

const dryRunOutput = path.join(root, 'dry-run.json');
const dryRun = spawnSync(process.execPath, [
  script,
  `--db=${databaseFile}`,
  `--objects=${objectsDirectory}`,
  `--output=${dryRunOutput}`,
  '--reviewed-by=test-reviewer',
  '--dry-run'
], { encoding: 'utf8' });
assert.equal(dryRun.status, 0, dryRun.stderr);
assert.equal(fs.existsSync(dryRunOutput), false);

const existingOutput = spawnSync(process.execPath, [
  script,
  `--db=${databaseFile}`,
  `--objects=${objectsDirectory}`,
  `--output=${outputFile}`,
  '--reviewed-by=test-reviewer'
], { encoding: 'utf8' });
assert.notEqual(existingOutput.status, 0);
assert.match(existingOutput.stderr, /拒绝覆盖/);

const repositoryOutput = path.join(__dirname, 'forbidden-data-disposition.json');
const repositoryWrite = spawnSync(process.execPath, [
  script,
  `--db=${databaseFile}`,
  `--objects=${objectsDirectory}`,
  `--output=${repositoryOutput}`,
  '--reviewed-by=test-reviewer'
], { encoding: 'utf8' });
assert.notEqual(repositoryWrite.status, 0);
assert.match(repositoryWrite.stderr, /禁止写入代码仓库/);
assert.equal(fs.existsSync(repositoryOutput), false);

fs.writeFileSync(`${databaseFile}-wal`, 'uncheckpointed-write', 'utf8');
const walBlocked = spawnSync(process.execPath, [
  script,
  `--db=${databaseFile}`,
  `--objects=${objectsDirectory}`,
  `--output=${path.join(root, 'wal-blocked.json')}`,
  '--reviewed-by=test-reviewer',
  '--dry-run'
], { encoding: 'utf8' });
assert.notEqual(walBlocked.status, 0);
assert.match(walBlocked.stderr, /未归档 WAL/);
fs.rmSync(`${databaseFile}-wal`, { force: true });

for (const importScript of ['import-json.js', 'import-app-state.js']) {
  const blockedImport = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'db', importScript), databaseFile], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      STORAGE_BACKEND: 'sqlite',
      SQLITE_DB_FILE: databaseFile,
      DATA_FILE: databaseFile
    }
  });
  assert.notEqual(blockedImport.status, 0);
  assert.match(`${blockedImport.stdout}\n${blockedImport.stderr}`, /PRODUCTION_DATA_IMPORT_FORBIDDEN|生产环境禁止导入/);
}

assert.doesNotThrow(() => assertEmptyTableCounts({ schema_migrations: 3, invoice_requests: 0, app_state: 0 }));
assert.throws(
  () => assertEmptyTableCounts({ schema_migrations: 3, invoice_requests: 1 }),
  (error) => error.code === 'PRODUCTION_DATABASE_NOT_EMPTY'
);
assert.equal(validateObjectInventory({
  objectCount: 0,
  inventorySha256: crypto.createHash('sha256').update('').digest('hex'),
  capturedAt: '2026-07-16T00:00:00.000Z',
  bucketFingerprint: 'bucket-hash',
  prefixFingerprint: 'prefix-hash'
}).objectCount, 0);
assert.throws(
  () => validateObjectInventory({ objectCount: 1, inventorySha256: 'a'.repeat(64) }),
  (error) => error.code === 'PRODUCTION_OBJECT_STORAGE_NOT_EMPTY'
);
assert.equal(
  databaseFingerprint('postgresql://user:secret@db.internal:5432/invoice'),
  databaseFingerprint('postgresql://other:different@db.internal:5432/invoice')
);
assert.deepEqual(parseListObjectsV2(`<?xml version="1.0" encoding="UTF-8"?>
  <ListBucketResult>
    <IsTruncated>true</IsTruncated>
    <Contents><Key>tenant%2Fsample%20file.pdf</Key><Size>12</Size><ETag>&quot;abc&quot;</ETag></Contents>
    <NextContinuationToken>next%2Btoken</NextContinuationToken>
  </ListBucketResult>`), {
  contents: [{ key: 'tenant/sample file.pdf', size: 12, etag: 'abc' }],
  truncated: true,
  nextContinuationToken: 'next+token'
});

const legacyJson = path.join(root, 'legacy-store.json');
const implicitSqlite = path.join(root, 'implicit.sqlite');
fs.writeFileSync(legacyJson, JSON.stringify({ invoiceRequests: [{ id: 'legacy-request' }] }));
const implicitJsonImport = spawnSync(process.execPath, ['-e', `
  require(${JSON.stringify(path.join(__dirname, '..', 'src', 'store.js'))}).readStore()
    .then(() => process.exit(0))
    .catch((error) => { console.error(error.code); process.exit(1); });
`], {
  encoding: 'utf8',
  env: {
    ...process.env,
    NODE_ENV: 'production',
    STORAGE_BACKEND: 'sqlite',
    SQLITE_DB_FILE: implicitSqlite,
    DATA_FILE: legacyJson
  }
});
assert.notEqual(implicitJsonImport.status, 0);
assert.match(implicitJsonImport.stderr, /PRODUCTION_LEGACY_DATA_FORBIDDEN/);

const legacyStateDb = path.join(root, 'legacy-app-state.sqlite');
const legacyState = new DatabaseSync(legacyStateDb);
legacyState.exec(`
  CREATE TABLE app_state(
    id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  INSERT INTO app_state VALUES ('default', '{"invoiceRequests":[{"id":"legacy"}]}', '2026-07-16', '2026-07-16');
`);
legacyState.close();
const implicitAppStateImport = spawnSync(process.execPath, ['-e', `
  require(${JSON.stringify(path.join(__dirname, '..', 'src', 'store.js'))}).readStore()
    .then(() => process.exit(0))
    .catch((error) => { console.error(error.code); process.exit(1); });
`], {
  encoding: 'utf8',
  env: {
    ...process.env,
    NODE_ENV: 'production',
    STORAGE_BACKEND: 'sqlite',
    SQLITE_DB_FILE: legacyStateDb,
    DATA_FILE: path.join(root, 'missing.json')
  }
});
assert.notEqual(implicitAppStateImport.status, 0);
assert.match(implicitAppStateImport.stderr, /PRODUCTION_LEGACY_STATE_FORBIDDEN/);

fs.rmSync(root, { recursive: true, force: true });
console.log('development data disposition test passed');
