const config = require('../config');
const { isSampleOnlyBuild } = require('../runtime-artifact-contract');
const sampleOnlyBuild = isSampleOnlyBuild();
const migrateSqlite = sampleOnlyBuild ? null : require('./sqlite-store').migrateSqlite;
const { migratePostgres } = require('./postgres-store');

async function main() {
  if (config.storageBackend === 'sqlite') {
    if (!migrateSqlite) throw new Error('production_sample_only 构建仅允许执行 PostgreSQL 迁移');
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
