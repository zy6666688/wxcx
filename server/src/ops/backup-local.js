const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../config');
const { verifyStorage } = require('../db/storage-admin');

function timestamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
}

async function copyFileIfExists(source, target) {
  if (!fs.existsSync(source)) return null;
  await fsp.mkdir(path.dirname(target), { recursive: true });
  await fsp.copyFile(source, target);
  const buffer = await fsp.readFile(target);
  return {
    source,
    target,
    bytes: buffer.length,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex')
  };
}

async function copyDir(source, target) {
  if (!fs.existsSync(source)) return { source, target, copied: false, files: 0, bytes: 0 };
  let files = 0;
  let bytes = 0;
  await fsp.mkdir(target, { recursive: true });
  async function walk(currentSource, currentTarget) {
    await fsp.mkdir(currentTarget, { recursive: true });
    const entries = await fsp.readdir(currentSource, { withFileTypes: true });
    for (const entry of entries) {
      const from = path.join(currentSource, entry.name);
      const to = path.join(currentTarget, entry.name);
      if (entry.isDirectory()) {
        await walk(from, to);
      } else if (entry.isFile()) {
        await fsp.copyFile(from, to);
        const stat = await fsp.stat(to);
        files += 1;
        bytes += stat.size;
      }
    }
  }
  await walk(source, target);
  return { source, target, copied: true, files, bytes };
}

async function main() {
  const backupRoot = path.resolve(config.backupDir, `localnet-${timestamp()}`);
  await fsp.mkdir(backupRoot, { recursive: true });

  const files = [];
  if (config.storageBackend === 'sqlite') {
    const copied = await copyFileIfExists(config.sqliteFile, path.join(backupRoot, 'store.sqlite'));
    if (copied) files.push(copied);
    const copiedWal = await copyFileIfExists(`${config.sqliteFile}-wal`, path.join(backupRoot, 'store.sqlite-wal'));
    if (copiedWal) files.push(copiedWal);
    const copiedShm = await copyFileIfExists(`${config.sqliteFile}-shm`, path.join(backupRoot, 'store.sqlite-shm'));
    if (copiedShm) files.push(copiedShm);
  }
  const envExample = path.join(__dirname, '..', '..', '.env.example');
  const copiedEnvExample = await copyFileIfExists(envExample, path.join(backupRoot, 'env.example.copy'));
  if (copiedEnvExample) files.push(copiedEnvExample);

  const objects = config.fileStorageProvider === 'local'
    ? await copyDir(config.localStorageDir, path.join(backupRoot, 'objects'))
    : { copied: false, reason: '非 local 文件存储，本脚本不复制对象存储' };

  const dataIntegrity = await verifyStorage().catch((error) => ({
    ok: false,
    error: error.message
  }));

  const manifest = {
    createdAt: new Date().toISOString(),
    backupRoot,
    storageBackend: config.storageBackend,
    fileStorageProvider: config.fileStorageProvider,
    files,
    objects,
    dataIntegrity,
    notes: [
      'SQLite 试点备份建议在低峰或停止后端后执行。',
      '如果数据库处于 WAL 模式，脚本会同时复制 store.sqlite-wal 和 store.sqlite-shm。'
    ],
    restoreHint: [
      '停止后端服务。',
      '将 store.sqlite 复制回 server/data/store.sqlite 或 .env 中 SQLITE_DB_FILE 指定位置。',
      '将 objects 目录复制回 LOCAL_STORAGE_DIR。',
      '启动后执行 npm run db:verify 并抽查正式发票文件下载。'
    ]
  };

  await fsp.writeFile(path.join(backupRoot, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log(JSON.stringify(manifest, null, 2));
  if (dataIntegrity.ok === false) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
