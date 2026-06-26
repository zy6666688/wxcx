const config = require('../config');
const { migrateSqlite } = require('./sqlite-store');
const { migratePostgres } = require('./postgres-store');

async function main() {
  if (config.storageBackend === 'sqlite') {
    console.log(JSON.stringify(migrateSqlite(), null, 2));
    return;
  }
  if (config.storageBackend === 'postgres') {
    console.log(JSON.stringify(await migratePostgres(), null, 2));
    return;
  }
  console.log(JSON.stringify({
    ok: true,
    backend: config.storageBackend,
    message: 'JSON 后端无需迁移；准生产请设置 STORAGE_BACKEND=sqlite 或 postgres。'
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
