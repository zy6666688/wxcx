const fs = require('node:fs');
const fsp = require('node:fs/promises');
const config = require('../config');
const { postgresClientOptions } = require('./postgres-client-options');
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
const REQUIRED_SCHEMA_VERSION = '007_hot_data_retention';

let pool;
let initialized = false;
let initializationPromise;
const SCHEMA_LOCK_KEYS = [8787, 1];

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
  pool = new Pool(postgresClientOptions(config.databaseUrl, {
    extra: { max: config.postgresPoolMax }
  }));
  return pool;
}

function getPostgresPoolStats() {
  if (!pool) {
    return { total: 0, idle: 0, waiting: 0, max: config.postgresPoolMax };
  }
  return {
    total: pool.totalCount,
    idle: pool.idleCount,
    waiting: pool.waitingCount,
    max: config.postgresPoolMax
  };
}

function schemaStartupMode(nodeEnv = config.nodeEnv) {
  return nodeEnv === 'production' ? 'verify' : 'migrate';
}

async function ensurePostgresSchema(options = {}) {
  if (initialized) return;
  if (initializationPromise) return initializationPromise;
  if (!config.databaseUrl) {
    const error = new Error('DATABASE_URL 未配置，无法使用 PostgreSQL 存储后端。');
    error.code = 'DATABASE_NOT_CONFIGURED';
    error.statusCode = 503;
    throw error;
  }
  initializationPromise = (options.mode || schemaStartupMode()) === 'verify'
    ? verifyPostgresSchemaVersion()
    : initializePostgresSchema();
  try {
    await initializationPromise;
  } catch (error) {
    initializationPromise = null;
    throw error;
  }
}

async function verifyPostgresSchemaVersion() {
  const client = await getPool().connect();
  try {
    const relations = await client.query(`
      SELECT
        to_regclass('schema_migrations') AS schema_migrations,
        to_regclass('invoice_requests') AS invoice_requests,
        to_regclass('business_outbox') AS business_outbox,
        to_regclass('idempotency_keys') AS idempotency_keys
    `);
    const missing = Object.entries(relations.rows[0] || {})
      .filter(([, value]) => !value)
      .map(([name]) => name);
    if (missing.length > 0) {
      throw Object.assign(
        new Error(`PostgreSQL migration required; missing relations: ${missing.join(', ')}`),
        { code: 'DATABASE_MIGRATION_REQUIRED', statusCode: 503 }
      );
    }
    const migration = await client.query(
      'SELECT 1 FROM schema_migrations WHERE version=$1',
      [REQUIRED_SCHEMA_VERSION]
    );
    if (!migration.rowCount) {
      throw Object.assign(
        new Error(`PostgreSQL migration ${REQUIRED_SCHEMA_VERSION} is required`),
        { code: 'DATABASE_MIGRATION_REQUIRED', statusCode: 503 }
      );
    }
    initialized = true;
  } finally {
    client.release();
  }
}

async function initializePostgresSchema() {
  const client = await getPool().connect();
  await client.query('SELECT pg_advisory_lock($1, $2)', SCHEMA_LOCK_KEYS);
  try {
    await client.query(`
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
    await createNormalizedTables(client);
    initialized = true;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1, $2)', SCHEMA_LOCK_KEYS).catch(() => {});
    client.release();
  }
}

async function createNormalizedTables(client = getPool()) {
  for (const table of [...COLLECTIONS.map((item) => item.table), ...DERIVED_TABLES]) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS ${table} (
        entity_key VARCHAR(160) PRIMARY KEY,
        tenant_id VARCHAR(120) NOT NULL DEFAULT '',
        account_id VARCHAR(120) NOT NULL DEFAULT '',
        invoice_request_id VARCHAR(120) NOT NULL DEFAULT '',
        status VARCHAR(80) NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        version BIGINT NOT NULL DEFAULT 1,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_${table}_tenant ON ${table}(tenant_id);
      CREATE INDEX IF NOT EXISTS idx_${table}_request ON ${table}(invoice_request_id);
      CREATE INDEX IF NOT EXISTS idx_${table}_status ON ${table}(status);
      ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 1;
    `);
  }
  await client.query(`
    ALTER TABLE invoice_requests ADD COLUMN IF NOT EXISTS request_no VARCHAR(80);
    ALTER TABLE invoice_requests ADD COLUMN IF NOT EXISTS invoice_type VARCHAR(120);
    ALTER TABLE invoice_requests ADD COLUMN IF NOT EXISTS business_scenario VARCHAR(120);
    ALTER TABLE invoice_requests ADD COLUMN IF NOT EXISTS source_channel VARCHAR(80);
    ALTER TABLE invoice_requests ADD COLUMN IF NOT EXISTS total_without_tax NUMERIC(20,2);
    ALTER TABLE invoice_requests ADD COLUMN IF NOT EXISTS total_tax NUMERIC(20,2);
    ALTER TABLE invoice_requests ADD COLUMN IF NOT EXISTS total_amount NUMERIC(20,2);
    ALTER TABLE invoice_requests ADD COLUMN IF NOT EXISTS formal_invoice_number VARCHAR(160);
    ALTER TABLE invoice_requests ADD COLUMN IF NOT EXISTS tax_policy_version VARCHAR(120);
    ALTER TABLE invoice_request_items ADD COLUMN IF NOT EXISTS sequence INTEGER;
    ALTER TABLE invoice_request_items ADD COLUMN IF NOT EXISTS item_name VARCHAR(500);
    ALTER TABLE invoice_request_items ADD COLUMN IF NOT EXISTS quantity NUMERIC(20,6);
    ALTER TABLE invoice_request_items ADD COLUMN IF NOT EXISTS unit_price NUMERIC(20,6);
    ALTER TABLE invoice_request_items ADD COLUMN IF NOT EXISTS tax_rate VARCHAR(40);
    ALTER TABLE invoice_request_items ADD COLUMN IF NOT EXISTS amount NUMERIC(20,2);
    ALTER TABLE invoice_request_items ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(20,2);
    ALTER TABLE automation_jobs ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(200);
    ALTER TABLE automation_jobs ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;
    ALTER TABLE automation_jobs ADD COLUMN IF NOT EXISTS snapshot_hash VARCHAR(128);
    ALTER TABLE automation_approvals ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
    ALTER TABLE invoice_files ADD COLUMN IF NOT EXISTS role VARCHAR(80);
    ALTER TABLE invoice_files ADD COLUMN IF NOT EXISTS object_key VARCHAR(500);
    ALTER TABLE invoice_files ADD COLUMN IF NOT EXISTS sha256 VARCHAR(128);
    ALTER TABLE invoice_request_events ADD COLUMN IF NOT EXISTS event_type VARCHAR(120);
    ALTER TABLE invoice_request_events ADD COLUMN IF NOT EXISTS operator VARCHAR(120);
    ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS scope VARCHAR(120);
    ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS key_hash VARCHAR(64);
    ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS request_hash VARCHAR(64);
    ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS execution_state VARCHAR(24);
    ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS response_status INTEGER;
    ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS response_body JSONB;
    ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS resource_id VARCHAR(160);
    ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;
    ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
    ALTER TABLE vm_agents ADD COLUMN IF NOT EXISTS terminal_id VARCHAR(120);
    ALTER TABLE vm_agents ADD COLUMN IF NOT EXISTS credential_hash VARCHAR(128);
    ALTER TABLE vm_agents ADD COLUMN IF NOT EXISTS credential_expires_at TIMESTAMPTZ;
    ALTER TABLE vm_agents ADD COLUMN IF NOT EXISTS credential_revoked_at TIMESTAMPTZ;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_invoice_requests_tenant_request_no
      ON invoice_requests(tenant_id, request_no) WHERE request_no IS NOT NULL AND request_no <> '';
    CREATE UNIQUE INDEX IF NOT EXISTS uq_invoice_requests_tenant_formal_number
      ON invoice_requests(tenant_id, formal_invoice_number) WHERE formal_invoice_number IS NOT NULL AND formal_invoice_number <> '';
    CREATE UNIQUE INDEX IF NOT EXISTS uq_automation_jobs_idempotency
      ON automation_jobs(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';
    CREATE UNIQUE INDEX IF NOT EXISTS uq_idempotency_keys_scope_hash
      ON idempotency_keys(tenant_id, scope, key_hash)
      WHERE scope IS NOT NULL AND key_hash IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expiry
      ON idempotency_keys(expires_at);
    CREATE TABLE IF NOT EXISTS business_outbox (
      id UUID PRIMARY KEY,
      tenant_id VARCHAR(120) NOT NULL DEFAULT '',
      topic VARCHAR(120) NOT NULL,
      aggregate_type VARCHAR(80) NOT NULL,
      aggregate_id VARCHAR(160) NOT NULL,
      destination VARCHAR(40) NOT NULL DEFAULT 'redis',
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      published_at TIMESTAMPTZ,
      last_error TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS idx_business_outbox_pending
      ON business_outbox(available_at, created_at)
      WHERE published_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_business_outbox_published
      ON business_outbox(published_at)
      WHERE published_at IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_vm_agents_credential_hash
      ON vm_agents(credential_hash) WHERE credential_hash IS NOT NULL AND credential_hash <> '';
    INSERT INTO schema_migrations(version)
    VALUES ('003_normalized_business_tables')
    ON CONFLICT(version) DO NOTHING;
    INSERT INTO schema_migrations(version)
    VALUES ('004_incremental_optimistic_store')
    ON CONFLICT(version) DO NOTHING;
    INSERT INTO schema_migrations(version)
    VALUES ('005_core_typed_projection')
    ON CONFLICT(version) DO NOTHING;
    INSERT INTO schema_migrations(version)
    VALUES ('006_hot_repository_idempotency_outbox')
    ON CONFLICT(version) DO NOTHING;
    INSERT INTO schema_migrations(version)
    VALUES ('007_hot_data_retention')
    ON CONFLICT(version) DO NOTHING
  `);
}

async function syncCoreTypedColumns(client) {
  await client.query(`
    UPDATE invoice_requests SET
      request_no = payload->>'requestNo', invoice_type = payload->>'invoiceType',
      business_scenario = payload->>'businessScenario', source_channel = payload->>'sourceChannel',
      total_without_tax = NULLIF(payload->>'totalWithoutTax','')::numeric,
      total_tax = NULLIF(payload->>'totalTax','')::numeric,
      total_amount = NULLIF(payload->>'totalAmount','')::numeric,
      formal_invoice_number = NULLIF(payload->>'formalInvoiceNumber',''),
      tax_policy_version = payload->>'taxPolicyVersion'
    WHERE payload ? 'requestNo' AND (
          request_no IS DISTINCT FROM payload->>'requestNo'
       OR status IS DISTINCT FROM COALESCE(payload->>'status','')
       OR invoice_type IS DISTINCT FROM payload->>'invoiceType'
       OR business_scenario IS DISTINCT FROM payload->>'businessScenario'
       OR source_channel IS DISTINCT FROM payload->>'sourceChannel'
       OR total_amount IS DISTINCT FROM NULLIF(payload->>'totalAmount','')::numeric
       OR formal_invoice_number IS DISTINCT FROM NULLIF(payload->>'formalInvoiceNumber',''));
    UPDATE invoice_request_items SET
      sequence = COALESCE(NULLIF(payload->>'sequence','')::integer, sort_order + 1),
      item_name = COALESCE(payload->>'name', payload->>'projectName'),
      quantity = NULLIF(payload->>'quantity','')::numeric,
      unit_price = NULLIF(payload->>'unitPrice','')::numeric,
      tax_rate = payload->>'taxRate', amount = NULLIF(payload->>'amount','')::numeric,
      tax_amount = NULLIF(payload->>'taxAmount','')::numeric
    WHERE (payload ? 'name' OR payload ? 'projectName') AND (
          item_name IS DISTINCT FROM COALESCE(payload->>'name', payload->>'projectName')
       OR quantity IS DISTINCT FROM NULLIF(payload->>'quantity','')::numeric
       OR unit_price IS DISTINCT FROM NULLIF(payload->>'unitPrice','')::numeric
       OR tax_rate IS DISTINCT FROM payload->>'taxRate'
       OR amount IS DISTINCT FROM NULLIF(payload->>'amount','')::numeric
       OR tax_amount IS DISTINCT FROM NULLIF(payload->>'taxAmount','')::numeric);
    UPDATE automation_jobs SET
      idempotency_key = NULLIF(payload->>'idempotencyKey',''),
      lease_expires_at = NULLIF(payload->>'leaseExpiresAt','')::timestamptz,
      snapshot_hash = NULLIF(COALESCE(payload->>'snapshotHash', payload->>'complianceAgentSnapshotHash'),'')
    WHERE (payload ?| ARRAY['idempotencyKey','leaseExpiresAt','snapshotHash','complianceAgentSnapshotHash'])
      AND (idempotency_key IS DISTINCT FROM NULLIF(payload->>'idempotencyKey','')
       OR lease_expires_at IS DISTINCT FROM NULLIF(payload->>'leaseExpiresAt','')::timestamptz);
    UPDATE automation_approvals SET expires_at = NULLIF(payload->>'expiresAt','')::timestamptz
      WHERE payload ? 'expiresAt' AND expires_at IS DISTINCT FROM NULLIF(payload->>'expiresAt','')::timestamptz;
    UPDATE invoice_files SET role = payload->>'role', object_key = payload->>'objectKey', sha256 = payload->>'sha256'
      WHERE payload ? 'objectKey' AND (role IS DISTINCT FROM payload->>'role' OR object_key IS DISTINCT FROM payload->>'objectKey');
    UPDATE invoice_request_events SET event_type = payload->>'eventType', operator = payload->>'operator'
      WHERE payload ? 'eventType' AND (event_type IS DISTINCT FROM payload->>'eventType' OR operator IS DISTINCT FROM payload->>'operator');
    UPDATE vm_agents SET terminal_id = NULLIF(payload->>'terminalId',''), credential_hash = NULLIF(payload->>'credentialHash',''),
      credential_expires_at = NULLIF(payload->>'credentialExpiresAt','')::timestamptz,
      credential_revoked_at = NULLIF(payload->>'credentialRevokedAt','')::timestamptz
      WHERE (payload ? 'terminalId' OR payload ? 'credentialHash') AND (
            terminal_id IS DISTINCT FROM NULLIF(payload->>'terminalId','')
         OR credential_hash IS DISTINCT FROM NULLIF(payload->>'credentialHash',''));
  `);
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

async function readPostgresStore(emptyStore) {
  await ensurePostgresSchema();
  if (await hasNormalizedStore()) {
    return readNormalizedPostgresStore(emptyStore);
  }
  const result = await getPool().query('SELECT payload FROM app_state WHERE id = $1', [STATE_KEY]);
  if (result.rows[0]) {
    if (process.env.NODE_ENV === 'production') {
      throw Object.assign(new Error('生产环境禁止从旧 app_state 隐式导入数据'), {
        code: 'PRODUCTION_LEGACY_STATE_FORBIDDEN'
      });
    }
    const store = mergeStore(emptyStore, result.rows[0].payload);
    await writeNormalizedPostgresStore(store);
    return readNormalizedPostgresStore(emptyStore);
  }
  const bootstrapped = await bootstrapFromJsonIfPresent(emptyStore);
  const store = bootstrapped || { ...emptyStore };
  await writePostgresStore(store);
  return store;
}

async function writePostgresStore(store, options = {}) {
  await ensurePostgresSchema();
  await writeNormalizedPostgresStore(store, options.previousStore || null);
}

async function hasNormalizedStore() {
  const result = await getPool().query('SELECT value FROM normalized_store_meta WHERE key = $1', [META_VERSION_KEY]);
  return Boolean(result.rows[0]);
}

function rowsByEntityKey(rows = []) {
  return new Map(rows.map((row) => [row.entityKey, row]));
}

function changedRows(currentRows, previousRows) {
  if (!previousRows) return currentRows;
  const previous = rowsByEntityKey(previousRows);
  return currentRows.filter((row) => JSON.stringify(previous.get(row.entityKey)) !== JSON.stringify(row));
}

function removedKeys(currentRows, previousRows) {
  if (!previousRows) return null;
  const current = new Set(currentRows.map((row) => row.entityKey));
  return previousRows.map((row) => row.entityKey).filter((key) => !current.has(key));
}

async function stripTypedCorePayload(client) {
  if (config.coreStoreMode !== 'typed') return;
  const fields = new Map([
    ['invoice_requests', ['requestNo', 'status', 'invoiceType', 'businessScenario', 'sourceChannel', 'totalWithoutTax', 'totalTax', 'totalAmount', 'formalInvoiceNumber', 'taxPolicyVersion', 'version', 'items']],
    ['invoice_request_items', ['sequence', 'name', 'projectName', 'itemName', 'quantity', 'unitPrice', 'taxRate', 'amount', 'taxAmount']],
    ['automation_jobs', ['status', 'idempotencyKey', 'leaseExpiresAt', 'snapshotHash', 'version']],
    ['automation_approvals', ['expiresAt']],
    ['invoice_files', ['role', 'objectKey', 'sha256']],
    ['invoice_request_events', ['eventType', 'operator']],
    ['vm_agents', ['terminalId', 'credentialHash', 'credentialExpiresAt', 'credentialRevokedAt', 'version']]
  ]);
  for (const [table, keys] of fields) {
    await client.query(`UPDATE ${table} SET payload = payload - $1::text[] WHERE payload ?| $1::text[]`, [keys]);
  }
}

async function writeNormalizedPostgresStore(store, previousStore = null) {
  const rowsByTable = collectionRows(store);
  const previousRowsByTable = previousStore ? collectionRows(previousStore) : null;
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const versionResult = await client.query(
      'SELECT value FROM normalized_store_meta WHERE key = $1 FOR UPDATE',
      [META_VERSION_KEY]
    );
    const currentVersion = Number(versionResult.rows[0] && versionResult.rows[0].value || 0);
    if (Number.isFinite(store.__storeVersion) && store.__storeVersion !== currentVersion) {
      const conflict = new Error('存储版本已变化，请重试');
      conflict.code = 'STORE_WRITE_CONFLICT';
      throw conflict;
    }
    for (const table of [...COLLECTIONS.map((item) => item.table), ...DERIVED_TABLES]) {
      const rows = rowsByTable.get(table) || [];
      const previousRows = previousRowsByTable && (previousRowsByTable.get(table) || []);
      for (const row of changedRows(rows, previousRows)) {
        const conflictClause = APPEND_ONLY_TABLES.has(table)
          ? 'ON CONFLICT(entity_key) DO NOTHING'
          : `ON CONFLICT(entity_key) DO UPDATE SET
            tenant_id = excluded.tenant_id,
            account_id = excluded.account_id,
            invoice_request_id = excluded.invoice_request_id,
            status = excluded.status,
            sort_order = excluded.sort_order,
            version = ${table}.version + 1,
            payload = excluded.payload,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at
          WHERE ${table}.tenant_id IS DISTINCT FROM excluded.tenant_id
             OR ${table}.account_id IS DISTINCT FROM excluded.account_id
             OR ${table}.invoice_request_id IS DISTINCT FROM excluded.invoice_request_id
             OR ${table}.status IS DISTINCT FROM excluded.status
             OR ${table}.sort_order IS DISTINCT FROM excluded.sort_order
             OR ${table}.payload IS DISTINCT FROM excluded.payload`;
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
          ${conflictClause}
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
      const removed = removedKeys(rows, previousRows);
      if (removed === null && !APPEND_ONLY_TABLES.has(table)) {
        const keys = rows.map((row) => row.entityKey);
        if (keys.length) await client.query(`DELETE FROM ${table} WHERE NOT (entity_key = ANY($1::varchar[]))`, [keys]);
        else await client.query(`DELETE FROM ${table} WHERE entity_key IS NOT NULL`);
      } else if (removed && removed.length && !APPEND_ONLY_TABLES.has(table)) {
        await client.query(`DELETE FROM ${table} WHERE entity_key = ANY($1::varchar[])`, [removed]);
      }
    }
    await syncCoreTypedColumns(client);
    await stripTypedCorePayload(client);
    await client.query(`
      INSERT INTO normalized_store_meta(key, value, updated_at)
      VALUES ($1, $2, now())
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = now()
    `, [META_VERSION_KEY, String(currentVersion + 1)]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function readNormalizedPostgresStore(emptyStore) {
  const client = await getPool().connect();
  const rowsByCollection = new Map();
  let typedItems = [];
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const version = await client.query('SELECT value FROM normalized_store_meta WHERE key = $1', [META_VERSION_KEY]);
    for (const definition of COLLECTIONS) {
      const result = await client.query(`
        SELECT *
        FROM ${definition.table}
        ORDER BY sort_order ASC, entity_key ASC
      `);
      rowsByCollection.set(definition.collection, result.rows.map((row) => ({
        entityKey: row.entity_key,
        sortOrder: Number(row.sort_order || 0),
        payload: config.coreStoreMode === 'typed' ? hydrateCorePayload(definition.collection, row) : row.payload
      })));
    }
    if (config.coreStoreMode === 'typed') {
      const result = await client.query('SELECT * FROM invoice_request_items ORDER BY invoice_request_id, sort_order, entity_key');
      typedItems = result.rows;
    }
    await client.query('COMMIT');
    const store = storeFromRows(emptyStore, rowsByCollection);
    if (config.coreStoreMode === 'typed') {
      const byRequest = new Map();
      typedItems.forEach((row) => {
        if (!byRequest.has(row.invoice_request_id)) byRequest.set(row.invoice_request_id, []);
        byRequest.get(row.invoice_request_id).push(hydrateInvoiceItem(row));
      });
      (store.invoiceRequests || []).forEach((request) => {
        request.items = byRequest.get(String(request.id || '')) || [];
      });
    }
    Object.defineProperty(store, '__storeVersion', {
      value: Number(version.rows[0] && version.rows[0].value || 0),
      enumerable: false,
      configurable: true
    });
    return store;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function hydrateCorePayload(collection, row) {
  const payload = { ...(row.payload || {}) };
  if (collection === 'invoiceRequests') Object.assign(payload, {
    requestNo: row.request_no || payload.requestNo,
    status: row.status || payload.status,
    invoiceType: row.invoice_type || payload.invoiceType,
    businessScenario: row.business_scenario || payload.businessScenario,
    sourceChannel: row.source_channel || payload.sourceChannel,
    totalWithoutTax: row.total_without_tax == null ? payload.totalWithoutTax : String(row.total_without_tax),
    totalTax: row.total_tax == null ? payload.totalTax : String(row.total_tax),
    totalAmount: row.total_amount == null ? payload.totalAmount : String(row.total_amount),
    formalInvoiceNumber: row.formal_invoice_number || payload.formalInvoiceNumber,
    taxPolicyVersion: row.tax_policy_version || payload.taxPolicyVersion,
    version: Number(row.version || payload.version || 1)
  });
  if (collection === 'automationJobs') Object.assign(payload, { status: row.status || payload.status, idempotencyKey: row.idempotency_key || payload.idempotencyKey, leaseExpiresAt: row.lease_expires_at || payload.leaseExpiresAt, version: Number(row.version || payload.version || 1) });
  if (collection === 'automationApprovals') payload.expiresAt = row.expires_at || payload.expiresAt;
  if (collection === 'invoiceFiles') Object.assign(payload, { role: row.role || payload.role, objectKey: row.object_key || payload.objectKey, sha256: row.sha256 || payload.sha256 });
  if (collection === 'invoiceRequestEvents') Object.assign(payload, { eventType: row.event_type || payload.eventType, operator: row.operator || payload.operator });
  if (collection === 'vmAgents') Object.assign(payload, { terminalId: row.terminal_id || payload.terminalId, credentialHash: row.credential_hash || payload.credentialHash, credentialExpiresAt: row.credential_expires_at || payload.credentialExpiresAt, credentialRevokedAt: row.credential_revoked_at || payload.credentialRevokedAt, version: Number(row.version || payload.version || 1) });
  return payload;
}

function hydrateInvoiceItem(row) {
  const payload = { ...(row.payload || {}) };
  return {
    ...payload,
    sequence: Number(row.sequence || payload.sequence || row.sort_order + 1),
    name: row.item_name || payload.name || payload.projectName,
    quantity: row.quantity == null ? payload.quantity : String(row.quantity),
    unitPrice: row.unit_price == null ? payload.unitPrice : String(row.unit_price),
    taxRate: row.tax_rate || payload.taxRate,
    amount: row.amount == null ? payload.amount : String(row.amount),
    taxAmount: row.tax_amount == null ? payload.taxAmount : String(row.tax_amount)
  };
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
  if (!config.databaseUrl) {
    const error = new Error('DATABASE_URL 未配置，无法使用 PostgreSQL 存储后端。');
    error.code = 'DATABASE_NOT_CONFIGURED';
    error.statusCode = 503;
    throw error;
  }
  initializationPromise = initializePostgresSchema();
  try {
    await initializationPromise;
  } catch (error) {
    initializationPromise = null;
    throw error;
  }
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
    userConsents: await tableCount('user_consents'),
    auditEvents: await tableCount('audit_events'),
    sellerProfileChangeRequests: await tableCount('seller_profile_change_requests'),
    clientMessages: await tableCount('client_messages'),
    paymentOrders: await tableCount('payment_orders'),
    batches: await tableCount('batches')
  };
  const mismatches = Object.keys(expected)
    .filter((key) => expected[key] !== actual[key])
    .map((key) => ({ key, expected: expected[key], actual: actual[key] }));
  const typedProjection = await getPool().query(config.coreStoreMode === 'typed' ? `
    SELECT
      (SELECT COUNT(*)::int FROM invoice_requests WHERE request_no IS NULL OR payload ?| ARRAY['requestNo','status','totalAmount','items']) AS invoice_requests,
      (SELECT COUNT(*)::int FROM invoice_request_items WHERE item_name IS NULL OR payload ?| ARRAY['name','unitPrice','taxRate','amount','taxAmount']) AS invoice_request_items,
      (SELECT COUNT(*)::int FROM automation_jobs WHERE status = '' OR payload ?| ARRAY['status','idempotencyKey','snapshotHash']) AS automation_jobs,
      (SELECT COUNT(*)::int FROM invoice_files WHERE object_key IS NULL OR payload ?| ARRAY['objectKey','sha256']) AS invoice_files
  ` : `
    SELECT
      (SELECT COUNT(*)::int FROM invoice_requests WHERE request_no IS DISTINCT FROM payload->>'requestNo' OR status IS DISTINCT FROM COALESCE(payload->>'status','')) AS invoice_requests,
      0::int AS invoice_request_items,
      (SELECT COUNT(*)::int FROM automation_jobs WHERE status IS DISTINCT FROM COALESCE(payload->>'status','')) AS automation_jobs,
      (SELECT COUNT(*)::int FROM invoice_files WHERE object_key IS DISTINCT FROM payload->>'objectKey') AS invoice_files
  `);
  const typedMismatchDetail = typedProjection.rows[0];
  const typedMismatches = Object.values(typedMismatchDetail).reduce((sum, value) => sum + Number(value || 0), 0);
  if (typedMismatches) mismatches.push({ key: 'coreTypedProjection', expected: 0, actual: typedMismatches });
  return {
    ok: mismatches.length === 0,
    backend: 'postgres',
    usesFormalTables: await hasNormalizedStore(),
    coreStoreMode: config.coreStoreMode,
    typedMismatches,
    typedMismatchDetail,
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

async function withPostgresTransaction(work, existingClient = null) {
  await ensurePostgresSchema();
  if (existingClient) return work(existingClient);
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function closePostgresStore() {
  if (!pool) return;
  await pool.end();
  pool = null;
  initialized = false;
  initializationPromise = null;
}

module.exports = {
  closePostgresStore,
  ensurePostgresSchema,
  getPool,
  getPostgresPoolStats,
  getPostgresStorageHealth,
  importAppStateStore,
  importJsonStore,
  migratePostgres,
  readPostgresStore,
  schemaStartupMode,
  verifyPostgresStore,
  withPostgresTransaction,
  writePostgresStore
};
