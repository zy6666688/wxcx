const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { Client } = require('pg');

async function run() {
  assert.ok(process.env.DATABASE_URL, 'DATABASE_URL is required');
  const schema = `runtime_verify_${crypto.randomUUID().replaceAll('-', '')}`;
  const admin = new Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    const scopedUrl = new URL(process.env.DATABASE_URL);
    scopedUrl.searchParams.set('options', `-c search_path=${schema}`);
    const storePath = path.join(__dirname, '..', 'src', 'db', 'postgres-store.js');
    const child = spawnSync(process.execPath, ['-e', `
      const store = require(${JSON.stringify(storePath)});
      store.ensurePostgresSchema({ mode: 'verify' })
        .then(() => console.log(JSON.stringify({ ok: true })))
        .catch((error) => console.log(JSON.stringify({
          ok: false,
          code: error.code,
          message: error.message
        })))
        .finally(() => store.closePostgresStore());
    `], {
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'development',
        STORAGE_BACKEND: 'postgres',
        DATABASE_URL: scopedUrl.toString()
      }
    });
    assert.equal(child.status, 0, child.stderr);
    const result = JSON.parse(child.stdout.trim());
    assert.equal(result.ok, false);
    assert.equal(result.code, 'DATABASE_MIGRATION_REQUIRED', JSON.stringify(result));
    const tables = await admin.query(
      'SELECT COUNT(*)::int AS count FROM information_schema.tables WHERE table_schema=$1',
      [schema]
    );
    assert.equal(tables.rows[0].count, 0, 'production startup must not create schema objects');
  } finally {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
  console.log('postgres production runtime schema verification test passed');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
