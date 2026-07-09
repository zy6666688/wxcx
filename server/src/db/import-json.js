if (!process.env.STORAGE_BACKEND) {
  process.env.STORAGE_BACKEND = 'sqlite';
}

const path = require('node:path');
const fs = require('node:fs');
const config = require('../config');
const { EMPTY_STORE } = require('../store');
const sqliteStore = require('./sqlite-store');
const postgresStore = require('./postgres-store');

async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw Object.assign(new Error('生产环境禁止导入 JSON/SQLite 开发数据；生产库只能执行 db:migrate'), {
      code: 'PRODUCTION_DATA_IMPORT_FORBIDDEN'
    });
  }
  const source = process.argv[2]
    ? path.resolve(process.argv[2])
    : config.dataFile;
  if (!fs.existsSync(source)) {
    console.log(JSON.stringify({
      skipped: true,
      reason: 'source file not found',
      source
    }, null, 2));
    return;
  }
  const backend = config.storageBackend === 'postgres' ? postgresStore : sqliteStore;
  const result = await backend.importJsonStore(source, EMPTY_STORE);
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
