'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const args = process.argv.slice(2);
const option = (name) => String(args.find((arg) => arg.startsWith(`--${name}=`)) || '')
  .slice(name.length + 3)
  .trim();
const hasFlag = (name) => args.includes(`--${name}`);
const repositoryRoot = path.resolve(__dirname, '..', '..');
const databaseFile = path.resolve(option('db') || path.join(__dirname, '..', 'data', 'store.sqlite'));
const objectsDirectory = path.resolve(option('objects') || path.join(__dirname, '..', 'data', 'objects'));
const rawOutput = option('output');
const reviewedBy = option('reviewed-by');
const reviewedAt = new Date(option('reviewed-at') || Date.now()).toISOString();
const outputFile = rawOutput ? path.resolve(rawOutput) : '';
const reason = '开发/测试数据，不进入隔离的新生产库';

function isInside(parent, target) {
  const relative = path.relative(parent, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function quoteIdentifier(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function objectFiles(root, current = root) {
  if (!fs.existsSync(current)) return [];
  return fs.readdirSync(current, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name))
    .flatMap((entry) => {
      const absolute = path.join(current, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`对象目录不允许符号链接：${absolute}`);
      if (entry.isDirectory()) return objectFiles(root, absolute);
      if (!entry.isFile()) return [];
      return [{
        recordType: 'object_file',
        recordId: path.relative(root, absolute).split(path.sep).join('/'),
        objectSha256: sha256File(absolute),
        size: fs.statSync(absolute).size
      }];
    });
}

function sqliteRecords(file) {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    database.exec('PRAGMA query_only = ON');
    return database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .filter(({ name }) => !['normalized_store_meta', 'schema_migrations'].includes(name))
      .flatMap(({ name }) => {
        const columns = database.prepare(`PRAGMA table_info(${quoteIdentifier(name)})`).all().map((item) => item.name);
        const idColumn = columns.includes('entity_key') ? 'entity_key' : (columns.includes('id') ? 'id' : 'rowid');
        return database.prepare(`SELECT CAST(${quoteIdentifier(idColumn)} AS TEXT) AS record_id FROM ${quoteIdentifier(name)} ORDER BY record_id`)
          .all()
          .map((row, index) => ({
            recordType: `sqlite:${name}`,
            recordId: String(row.record_id || `${name}:${index + 1}`)
          }));
      });
  } finally {
    database.close();
  }
}

if (!rawOutput) throw new Error('必须显式传入 --output=<仓库外受控路径>');
if (!path.isAbsolute(rawOutput)) throw new Error('--output 必须是绝对路径');
if (isInside(repositoryRoot, outputFile)) throw new Error('数据处置清单禁止写入代码仓库');
if (isInside(objectsDirectory, outputFile)) throw new Error('数据处置清单禁止写入源对象目录');
if (!reviewedBy) throw new Error('必须显式传入 --reviewed-by=<审核人>');
if (!fs.existsSync(databaseFile)) throw new Error(`SQLite 源库不存在：${databaseFile}`);
if (fs.existsSync(`${databaseFile}-wal`) && fs.statSync(`${databaseFile}-wal`).size > 0) {
  throw new Error('SQLite 源库存在未归档 WAL，请停止写入并完成 checkpoint 后重试');
}
if (fs.existsSync(outputFile) && !hasFlag('dry-run')) throw new Error(`输出文件已存在，拒绝覆盖：${outputFile}`);

const sourceBefore = fs.statSync(databaseFile);
const sourceDbSha256 = sha256File(databaseFile);
const sourceObjectFiles = objectFiles(objectsDirectory);
const records = [...sqliteRecords(databaseFile), ...sourceObjectFiles]
  .map((record) => ({
    sourceDbSha256,
    ...record,
    disposition: 'exclude_test',
    reason,
    reviewedBy,
    reviewedAt
  }))
  .sort((left, right) => left.recordType.localeCompare(right.recordType) || left.recordId.localeCompare(right.recordId));
const sourceAfter = fs.statSync(databaseFile);
const sourceDbSha256After = sha256File(databaseFile);
const sourceObjectFilesAfter = objectFiles(objectsDirectory);
if (sourceBefore.size !== sourceAfter.size || sourceBefore.mtimeMs !== sourceAfter.mtimeMs
  || sourceDbSha256After !== sourceDbSha256) {
  throw new Error('生成期间 SQLite 源库发生变化，请停止写入后重试');
}
if (JSON.stringify(sourceObjectFilesAfter) !== JSON.stringify(sourceObjectFiles)) {
  throw new Error('生成期间对象目录发生变化，请停止写入后重试');
}
if (fs.existsSync(`${databaseFile}-wal`) && fs.statSync(`${databaseFile}-wal`).size > 0) {
  throw new Error('生成期间 SQLite 产生未归档 WAL，请停止写入并完成 checkpoint 后重试');
}

const byRecordType = records.reduce((counts, item) => {
  counts[item.recordType] = (counts[item.recordType] || 0) + 1;
  return counts;
}, {});
const manifest = {
  manifestVersion: 1,
  generatedAt: new Date().toISOString(),
  sourceDbSha256,
  source: {
    databaseFile,
    objectsDirectory
  },
  migrationPolicy: 'none',
  summary: {
    recordCount: records.length,
    byRecordType
  },
  records
};

if (!hasFlag('dry-run')) {
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.writeFileSync(outputFile, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
}
console.log(JSON.stringify({
  ok: true,
  dryRun: hasFlag('dry-run'),
  outputFile,
  sourceDbSha256,
  summary: manifest.summary
}, null, 2));
