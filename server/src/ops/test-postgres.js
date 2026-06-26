const config = require('../config');
const { migratePostgres, verifyPostgresStore } = require('../db/postgres-store');
const { EMPTY_STORE, readStore, updateStore } = require('../store');

async function main() {
  if (config.storageBackend !== 'postgres' || !config.databaseUrl) {
    const skipped = {
      ok: true,
      skipped: true,
      reason: 'STORAGE_BACKEND 不是 postgres 或 DATABASE_URL 未配置'
    };
    console.log(JSON.stringify(skipped, null, 2));
    if (process.env.REQUIRE_EXTERNAL_TESTS === '1') process.exitCode = 1;
    return;
  }

  const migration = await migratePostgres();
  const probeId = `readiness_${Date.now()}`;
  await updateStore((store) => {
    store.tenants[probeId] = {
      id: probeId,
      name: '生产就绪检查租户',
      status: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    return true;
  });
  const afterWrite = await readStore();
  const crudOk = Boolean(afterWrite.tenants[probeId]);
  await updateStore((store) => {
    delete store.tenants[probeId];
    return true;
  });
  const verification = await verifyPostgresStore(EMPTY_STORE);
  const result = {
    ok: Boolean(migration.ok && crudOk && verification.ok),
    migration,
    crudOk,
    verification
  };
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
