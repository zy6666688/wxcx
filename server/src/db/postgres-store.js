const fs = require('node:fs');
const fsp = require('node:fs/promises');
const config = require('../config');
const {
  COLLECTIONS,
  DERIVED_TABLES,
  collectionRows,
  expectedCounts,
  storeFromRows
} = require('./normalized-store-schema');

const STATE_KEY = 'default';
const META_VERSION_KEY = 'normalized_store_version';

let pool;
let initialized = false;

function loadPg() {
  try {
    return require('pg');
  } catch (error) {
    const wrapped = new Error('缺少 PostgreSQL 驱动，请在 server 目录执行 npm install 安装 pg。');
    wrapped.code = 'DATABASE_DRIVER_MISSING';
    wrapped.statusCode = 503;
    throw wrapped;
  }
}

function getPool() {
  if (pool) return pool;
  const { Pool } = loadPg();
  pool = new Pool({
    connectionString: config.databaseUrl,
    max: 5
  });
  return pool;
}

async function ensurePostgresSchema() {
  if (initialized) return;
  if (!config.databaseUrl) {
    const error = new Error('DATABASE_URL 未配置，无法使用 PostgreSQL 存储后端。');
    error.code = 'DATABASE_NOT_CONFIGURED';
    error.statusCode = 503;
    throw error;
  }
  await getPool().query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(120) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS app_state (
      id VARCHAR(80) PRIMARY KEY,
      payload JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS object_files (
      id VARCHAR(80) PRIMARY KEY,
      tenant_id VARCHAR(80) NOT NULL,
      invoice_request_id VARCHAR(80) NOT NULL DEFAULT '',
      role VARCHAR(80) NOT NULL,
      object_key VARCHAR(500) NOT NULL,
      original_name VARCHAR(200) NOT NULL DEFAULT '',
      mime_type VARCHAR(120) NOT NULL DEFAULT '',
      size BIGINT NOT NULL DEFAULT 0,
      sha256 VARCHAR(128) NOT NULL DEFAULT '',
      storage_provider VARCHAR(40) NOT NULL DEFAULT '',
      created_by VARCHAR(120) NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      download_count INTEGER NOT NULL DEFAULT 0,
      last_downloaded_at TIMESTAMPTZ NULL
    );
    CREATE INDEX IF NOT EXISTS idx_object_files_tenant_request
      ON object_files(tenant_id, invoice_request_id);
    CREATE TABLE IF NOT EXISTS normalized_store_meta (
      key VARCHAR(120) PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    INSERT INTO schema_migrations(version)
    VALUES ('001_postgres_runtime_store')
    ON CONFLICT(version) DO NOTHING;
  `);
  await createNormalizedTables();
  initialized = true;
}

async function createNormalizedTables() {
  const client = getPool();
  for (const table of [...COLLECTIONS.map((item) => item.table), ...DERIVED_TABLES]) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS ${table} (
        entity_key VARCHAR(160) PRIMARY KEY,
        tenant_id VARCHAR(120) NOT NULL DEFAULT '',
        account_id VARCHAR(120) NOT NULL DEFAULT '',
        invoice_request_id VARCHAR(120) NOT NULL DEFAULT '',
        status VARCHAR(80) NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_${table}_tenant ON ${table}(tenant_id);
      CREATE INDEX IF NOT EXISTS idx_${table}_request ON ${table}(invoice_request_id);
      CREATE INDEX IF NOT EXISTS idx_${table}_status ON ${table}(status);
    `);
  }
  await client.query(`
    INSERT INTO schema_migrations(version)
    VALUES ('003_normalized_business_tables')
    ON CONFLICT(version) DO NOTHING
  `);
}

function mergeStore(emptyStore, parsed) {
  return { ...emptyStore, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
}

async function bootstrapFromJsonIfPresent(emptyStore) {
  if (!fs.existsSync(config.dataFile)) return null;
  const content = await fsp.readFile(config.dataFile, 'utf8');
  if (!content.trim()) return null;
  const parsed = mergeStore(emptyStore, JSON.parse(content));
  const backupFile = `${config.dataFile}.bak`;
  if (!fs.existsSync(backupFile)) {
    await fsp.copyFile(config.dataFile, backupFile);
  }
  return parsed;
}

async function readPostgresStore(emptyStore) {
  await ensurePostgresSchema();
  if (await hasNormalizedStore()) {
    return readNormalizedPostgresStore(emptyStore);
  }
  const result = await getPool().query('SELECT payload FROM app_state WHERE id = $1', [STATE_KEY]);
  if (result.rows[0]) {
    const store = mergeStore(emptyStore, result.rows[0].payload);
    await writeNormalizedPostgresStore(store);
    return readNormalizedPostgresStore(emptyStore);
  }
  const bootstrapped = await bootstrapFromJsonIfPresent(emptyStore);
  const store = bootstrapped || { ...emptyStore };
  await writePostgresStore(store);
  return store;
}

async function writePostgresStore(store) {
  await ensurePostgresSchema();
  await writeNormalizedPostgresStore(store);
}

async function hasNormalizedStore() {
  const result = await getPool().query('SELECT value FROM normalized_store_meta WHERE key = $1', [META_VERSION_KEY]);
  return Boolean(result.rows[0]);
}

async function writeNormalizedPostgresStore(store) {
  const rowsByTable = collectionRows(store);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    for (const table of [...COLLECTIONS.map((item) => item.table), ...DERIVED_TABLES]) {
      await client.query(`DELETE FROM ${table}`);
      for (const row of rowsByTable.get(table) || []) {
        await client.query(`
          INSERT INTO ${table}(
            entity_key,
            tenant_id,
            account_id,
            invoice_request_id,
            status,
            sort_order,
            payload,
            created_at,
            updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)
          ON CONFLICT(entity_key) DO UPDATE SET
            tenant_id = excluded.tenant_id,
            account_id = excluded.account_id,
            invoice_request_id = excluded.invoice_request_id,
            status = excluded.status,
            sort_order = excluded.sort_order,
            payload = excluded.payload,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at
        `, [
          row.entityKey,
          row.tenantId,
          row.accountId,
          row.invoiceRequestId,
          row.status,
          row.sortOrder,
          JSON.stringify(row.payload),
          row.createdAt,
          row.updatedAt
        ]);
      }
    }
    await client.query(`
      INSERT INTO normalized_store_meta(key, value, updated_at)
      VALUES ($1, $2, now())
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = now()
    `, [META_VERSION_KEY, '1']);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function readNormalizedPostgresStore(emptyStore) {
  const rowsByCollection = new Map();
  for (const definition of COLLECTIONS) {
    const result = await getPool().query(`
      SELECT entity_key, sort_order, payload
      FROM ${definition.table}
      ORDER BY sort_order ASC, entity_key ASC
    `);
    rowsByCollection.set(definition.collection, result.rows.map((row) => ({
      entityKey: row.entity_key,
      sortOrder: Number(row.sort_order || 0),
      payload: row.payload
    })));
  }
  return storeFromRows(emptyStore, rowsByCollection);
}

async function importJsonStore(filePath, emptyStore) {
  const content = await fsp.readFile(filePath, 'utf8');
  const store = mergeStore(emptyStore, JSON.parse(content));
  await writePostgresStore(store);
  const backupFile = `${filePath}.bak`;
  if (!fs.existsSync(backupFile)) {
    await fsp.copyFile(filePath, backupFile);
  }
  return {
    ok: true,
    source: filePath,
    backupFile,
    counts: {
      invoiceRequests: store.invoiceRequests.length,
      attachments: store.attachments.length,
      tenantMembers: store.tenantMembers.length,
      batches: store.batches.length
    }
  };
}

async function importAppStateStore(emptyStore) {
  await ensurePostgresSchema();
  const result = await getPool().query('SELECT payload FROM app_state WHERE id = $1', [STATE_KEY]);
  if (!result.rows[0]) {
    return {
      ok: false,
      message: 'app_state 中没有可导入的数据'
    };
  }
  const store = mergeStore(emptyStore, result.rows[0].payload);
  await writePostgresStore(store);
  return {
    ok: true,
    source: 'app_state',
    counts: expectedCounts(store)
  };
}

async function migratePostgres() {
  await ensurePostgresSchema();
  return {
    ok: true,
    backend: 'postgres',
    databaseConfigured: Boolean(config.databaseUrl)
  };
}

async function tableCount(table) {
  const result = await getPool().query(`SELECT COUNT(*) AS count FROM ${table}`);
  return Number(result.rows[0].count || 0);
}

async function verifyPostgresStore(emptyStore) {
  await ensurePostgresSchema();
  const store = await readPostgresStore(emptyStore);
  const expected = expectedCounts(store);
  const actual = {
    invoiceRequests: await tableCount('invoice_requests'),
    invoiceRequestItems: await tableCount('invoice_request_items'),
    invoiceRequestChecks: await tableCount('invoice_request_checks'),
    attachments: await tableCount('attachments'),
    invoiceFiles: await tableCount('invoice_files'),
    tenantMembers: await tableCount('tenant_members'),
    clientMessages: await tableCount('client_messages'),
    paymentOrders: await tableCount('payment_orders'),
    batches: await tableCount('batches')
  };
  const mismatches = Object.keys(expected)
    .filter((key) => expected[key] !== actual[key])
    .map((key) => ({ key, expected: expected[key], actual: actual[key] }));
  return {
    ok: mismatches.length === 0,
    backend: 'postgres',
    usesFormalTables: await hasNormalizedStore(),
    expected,
    actual,
    mismatches
  };
}

async function getPostgresStorageHealth() {
  await ensurePostgresSchema();
  const tables = {};
  for (const table of [...COLLECTIONS.map((item) => item.table), ...DERIVED_TABLES]) {
    tables[table] = await tableCount(table);
  }
  const appState = await getPool().query('SELECT COUNT(*) AS count FROM app_state WHERE id = $1', [STATE_KEY]);
  return {
    backend: 'postgres',
    databaseConfigured: Boolean(config.databaseUrl),
    usesFormalTables: await hasNormalizedStore(),
    appStatePresent: Number(appState.rows[0].count || 0) > 0,
    tables
  };
}

async function closePostgresStore() {
  if (!pool) return;
  await pool.end();
  pool = null;
  initialized = false;
}

module.exports = {
  closePostgresStore,
  getPostgresStorageHealth,
  importAppStateStore,
  importJsonStore,
  migratePostgres,
  readPostgresStore,
  verifyPostgresStore,
  writePostgresStore
};
