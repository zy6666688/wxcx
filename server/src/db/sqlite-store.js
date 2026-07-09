const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const config = require('../config');
const {
  APPEND_ONLY_TABLES,
  COLLECTIONS,
  DERIVED_TABLES,
  collectionRows,
  expectedCounts,
  storeFromRows
} = require('./normalized-store-schema');

const STATE_KEY = 'default';
const META_VERSION_KEY = 'normalized_store_version';

let database;

function nowIso() {
  return new Date().toISOString();
}

function getDatabase() {
  if (database) return database;
  fs.mkdirSync(path.dirname(config.sqliteFile), { recursive: true });
  database = new DatabaseSync(config.sqliteFile);
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS app_state (
      id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS object_files (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      invoice_request_id TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL,
      object_key TEXT NOT NULL,
      original_name TEXT NOT NULL DEFAULT '',
      mime_type TEXT NOT NULL DEFAULT '',
      size INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT NOT NULL DEFAULT '',
      storage_provider TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      download_count INTEGER NOT NULL DEFAULT 0,
      last_downloaded_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS normalized_store_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at)
    VALUES ('001_sqlite_runtime_store', datetime('now'));
  `);
  createNormalizedTables(database);
  return database;
}

function createNormalizedTables(db) {
  [...COLLECTIONS.map((item) => item.table), ...DERIVED_TABLES].forEach((table) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS ${table} (
        entity_key TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL DEFAULT '',
        account_id TEXT NOT NULL DEFAULT '',
        invoice_request_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_${table}_tenant ON ${table}(tenant_id);
      CREATE INDEX IF NOT EXISTS idx_${table}_request ON ${table}(invoice_request_id);
      CREATE INDEX IF NOT EXISTS idx_${table}_status ON ${table}(status);
    `);
  });
  db.prepare(`
    INSERT OR IGNORE INTO schema_migrations(version, applied_at)
    VALUES (?, ?)
  `).run('003_normalized_business_tables', nowIso());
}

function mergeStore(emptyStore, parsed) {
  return { ...emptyStore, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
}

async function bootstrapFromJsonIfPresent(emptyStore) {
  if (!fs.existsSync(config.dataFile)) return null;
  const content = await fsp.readFile(config.dataFile, 'utf8');
  if (!content.trim()) return null;
  if (process.env.NODE_ENV === 'production') {
    throw Object.assign(new Error('生产环境禁止从 DATA_FILE 隐式导入历史数据'), {
      code: 'PRODUCTION_LEGACY_DATA_FORBIDDEN'
    });
  }
  const parsed = mergeStore(emptyStore, JSON.parse(content));
  const backupFile = `${config.dataFile}.bak`;
  if (!fs.existsSync(backupFile)) {
    await fsp.copyFile(config.dataFile, backupFile);
  }
  return parsed;
}

async function readSqliteStore(emptyStore) {
  const db = getDatabase();
  if (hasNormalizedStore(db)) {
    return readNormalizedSqliteStore(db, emptyStore);
  }
  const row = db.prepare('SELECT payload FROM app_state WHERE id = ?').get(STATE_KEY);
  if (row && row.payload) {
    if (process.env.NODE_ENV === 'production') {
      throw Object.assign(new Error('生产环境禁止从旧 app_state 隐式导入数据'), {
        code: 'PRODUCTION_LEGACY_STATE_FORBIDDEN'
      });
    }
    const store = mergeStore(emptyStore, JSON.parse(row.payload));
    writeNormalizedSqliteStore(db, store);
    return readNormalizedSqliteStore(db, emptyStore);
  }
  const bootstrapped = await bootstrapFromJsonIfPresent(emptyStore);
  const store = bootstrapped || { ...emptyStore };
  await writeSqliteStore(store);
  return store;
}

async function writeSqliteStore(store) {
  const db = getDatabase();
  writeNormalizedSqliteStore(db, store);
}

function hasNormalizedStore(db) {
  const row = db.prepare('SELECT value FROM normalized_store_meta WHERE key = ?').get(META_VERSION_KEY);
  return Boolean(row);
}

function writeNormalizedSqliteStore(db, store) {
  const timestamp = nowIso();
  const rowsByTable = collectionRows(store);
  db.exec('BEGIN');
  try {
    [...COLLECTIONS.map((item) => item.table), ...DERIVED_TABLES].forEach((table) => {
      const appendOnly = APPEND_ONLY_TABLES.has(table);
      if (!appendOnly) db.prepare(`DELETE FROM ${table}`).run();
      const statement = db.prepare(`
        INSERT OR ${appendOnly ? 'IGNORE' : 'REPLACE'} INTO ${table}(
          entity_key,
          tenant_id,
          account_id,
          invoice_request_id,
          status,
          sort_order,
          payload,
          created_at,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      (rowsByTable.get(table) || []).forEach((row) => {
        statement.run(
          row.entityKey,
          row.tenantId,
          row.accountId,
          row.invoiceRequestId,
          row.status,
          row.sortOrder,
          JSON.stringify(row.payload),
          row.createdAt || timestamp,
          row.updatedAt || timestamp
        );
      });
    });
    db.prepare(`
      INSERT INTO normalized_store_meta(key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `).run(META_VERSION_KEY, '1', timestamp);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function readNormalizedSqliteStore(db, emptyStore) {
  const rowsByCollection = new Map();
  COLLECTIONS.forEach((definition) => {
    const rows = db.prepare(`
      SELECT entity_key, sort_order, payload
      FROM ${definition.table}
      ORDER BY sort_order ASC, entity_key ASC
    `).all().map((row) => ({
      entityKey: row.entity_key,
      sortOrder: Number(row.sort_order || 0),
      payload: JSON.parse(row.payload)
    }));
    rowsByCollection.set(definition.collection, rows);
  });
  return storeFromRows(emptyStore, rowsByCollection);
}

async function importJsonStore(filePath, emptyStore) {
  const content = await fsp.readFile(filePath, 'utf8');
  const store = mergeStore(emptyStore, JSON.parse(content));
  await writeSqliteStore(store);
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
  const db = getDatabase();
  const row = db.prepare('SELECT payload FROM app_state WHERE id = ?').get(STATE_KEY);
  if (!row || !row.payload) {
    return {
      ok: false,
      message: 'app_state 中没有可导入的数据'
    };
  }
  const store = mergeStore(emptyStore, JSON.parse(row.payload));
  await writeSqliteStore(store);
  return {
    ok: true,
    source: 'app_state',
    counts: expectedCounts(store)
  };
}

function migrateSqlite() {
  getDatabase();
  return {
    ok: true,
    backend: 'sqlite',
    file: config.sqliteFile
  };
}

function tableCount(db, table) {
  return Number(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count || 0);
}

async function verifySqliteStore(emptyStore) {
  const db = getDatabase();
  const store = await readSqliteStore(emptyStore);
  const expected = expectedCounts(store);
  const actual = {
    invoiceRequests: tableCount(db, 'invoice_requests'),
    invoiceRequestItems: tableCount(db, 'invoice_request_items'),
    invoiceRequestChecks: tableCount(db, 'invoice_request_checks'),
    attachments: tableCount(db, 'attachments'),
    invoiceFiles: tableCount(db, 'invoice_files'),
    tenantMembers: tableCount(db, 'tenant_members'),
    userConsents: tableCount(db, 'user_consents'),
    auditEvents: tableCount(db, 'audit_events'),
    sellerProfileChangeRequests: tableCount(db, 'seller_profile_change_requests'),
    clientMessages: tableCount(db, 'client_messages'),
    paymentOrders: tableCount(db, 'payment_orders'),
    batches: tableCount(db, 'batches')
  };
  const mismatches = Object.keys(expected)
    .filter((key) => expected[key] !== actual[key])
    .map((key) => ({ key, expected: expected[key], actual: actual[key] }));
  return {
    ok: mismatches.length === 0,
    backend: 'sqlite',
    usesFormalTables: hasNormalizedStore(db),
    expected,
    actual,
    mismatches
  };
}

function getSqliteStorageHealth() {
  const db = getDatabase();
  const tables = {};
  [...COLLECTIONS.map((item) => item.table), ...DERIVED_TABLES].forEach((table) => {
    tables[table] = tableCount(db, table);
  });
  const appState = db.prepare('SELECT COUNT(*) AS count FROM app_state WHERE id = ?').get(STATE_KEY);
  return {
    backend: 'sqlite',
    file: config.sqliteFile,
    usesFormalTables: hasNormalizedStore(db),
    appStatePresent: Number(appState.count || 0) > 0,
    tables
  };
}

function closeSqliteStore() {
  if (!database) return;
  database.close();
  database = null;
}

module.exports = {
  closeSqliteStore,
  getSqliteStorageHealth,
  importAppStateStore,
  importJsonStore,
  migrateSqlite,
  readSqliteStore,
  verifySqliteStore,
  writeSqliteStore
};
