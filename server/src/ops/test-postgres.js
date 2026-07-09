const config = require('../config');
const { Client } = require('pg');
const { postgresClientOptions } = require('../db/postgres-client-options');
const { closePostgresStore, migratePostgres, verifyPostgresStore } = require('../db/postgres-store');
const { readStore, updateStore } = require('../store');

const REQUIRED_COLUMNS = {
  app_state: ['id', 'payload'],
  schema_migrations: ['version'],
  invoice_requests: ['entity_key', 'request_no', 'total_amount', 'version', 'payload'],
  invoice_request_items: ['invoice_request_id', 'item_name', 'quantity', 'unit_price', 'tax_rate', 'amount', 'tax_amount', 'payload']
};

async function inspectConnection(client) {
  const selectOne = (await client.query('SELECT 1::int AS value')).rows[0];
  const ssl = (await client.query(`
    SELECT ssl, version, cipher
    FROM pg_stat_ssl
    WHERE pid = pg_backend_pid()
  `)).rows[0] || {};
  const columns = (await client.query(`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = ANY($1::text[])
  `, [Object.keys(REQUIRED_COLUMNS)])).rows;
  const present = new Set(columns.map((row) => `${row.table_name}.${row.column_name}`));
  const missing = Object.entries(REQUIRED_COLUMNS).flatMap(([table, names]) => names
    .filter((name) => !present.has(`${table}.${name}`))
    .map((name) => `${table}.${name}`));
  return {
    selectOneOk: selectOne && Number(selectOne.value) === 1,
    schema: { ok: missing.length === 0, missing },
    tls: {
      enabled: ssl.ssl === true,
      version: ssl.version || '',
      cipher: ssl.cipher || ''
    }
  };
}

async function verifyCurrentStoreReadOnly(client) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const row = (await client.query(`
      SELECT
        (SELECT COUNT(*)::int FROM normalized_store_meta WHERE key = 'normalized_store_version') AS normalized_meta_count,
        (SELECT COUNT(*)::int FROM app_state) AS app_state_count,
        (SELECT COUNT(*)::int FROM invoice_request_items i LEFT JOIN invoice_requests r ON r.entity_key = i.invoice_request_id WHERE r.entity_key IS NULL) AS orphan_item_count,
        (SELECT COUNT(*)::int FROM invoice_request_checks c LEFT JOIN invoice_requests r ON r.entity_key = c.invoice_request_id WHERE r.entity_key IS NULL) AS orphan_check_count,
        (SELECT COUNT(*)::int FROM invoice_requests WHERE request_no IS NULL OR payload ?| ARRAY['requestNo','status','totalAmount','items']) AS request_projection_mismatch_count,
        (SELECT COUNT(*)::int FROM invoice_request_items WHERE item_name IS NULL OR payload ?| ARRAY['name','unitPrice','taxRate','amount','taxAmount']) AS item_projection_mismatch_count,
        (SELECT COUNT(*)::int FROM automation_jobs WHERE status = '' OR payload ?| ARRAY['status','idempotencyKey','snapshotHash']) AS automation_projection_mismatch_count,
        (SELECT COUNT(*)::int FROM invoice_files WHERE object_key IS NULL OR payload ?| ARRAY['objectKey','sha256']) AS file_projection_mismatch_count
    `)).rows[0] || {};
    await client.query('COMMIT');
    const mismatches = Object.entries(row)
      .filter(([name, value]) => name === 'normalized_meta_count' ? Number(value) !== 1 : Number(value) !== 0)
      .map(([name, value]) => ({ name, actual: Number(value), expected: name === 'normalized_meta_count' ? 1 : 0 }));
    return { ok: mismatches.length === 0, checks: row, mismatches };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

async function productionReadOnlyProbe() {
  const client = new Client(postgresClientOptions(config.databaseUrl));
  await client.connect();
  try {
    const connection = await inspectConnection(client);
    const verification = connection.schema.ok
      ? await verifyCurrentStoreReadOnly(client)
      : { ok: false, checks: {}, mismatches: connection.schema.missing.map((name) => ({ name, expected: 'present', actual: 'missing' })) };
    const tlsOk = connection.tls.enabled && Boolean(connection.tls.version) && Boolean(connection.tls.cipher);
    return {
      ok: Boolean(connection.selectOneOk && connection.schema.ok && verification.ok && tlsOk),
      readOnly: true,
      migration: { ok: true, skipped: true, reason: 'production readiness probe never mutates schema or business data' },
      connection: { selectOneOk: connection.selectOneOk },
      schema: connection.schema,
      verification,
      tls: { ok: tlsOk, ...connection.tls }
    };
  } finally {
    await client.end();
  }
}

async function developmentCrudProbe() {
  const migration = await migratePostgres();
  const before = await readStore();
  const probeId = `readiness_${Date.now()}`;
  const requestId = `${probeId}_request`;
  let client;
  try {
    await updateStore((store) => {
      store.tenants[probeId] = {
        id: probeId,
        name: 'PostgreSQL readiness tenant',
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      store.invoiceRequests.push({
        id: requestId,
        tenantId: probeId,
        requestNo: `REQ-${Date.now()}`,
        status: 'ready',
        invoiceType: 'digital_normal',
        totalAmount: '106.00',
        items: [{ sequence: 1, name: 'Technical service', quantity: '1', unitPrice: '106.00', taxRate: '6%', amount: '100.00', taxAmount: '6.00' }],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      return true;
    });
    const afterWrite = await readStore();
    const hydrated = afterWrite.invoiceRequests.find((item) => item.id === requestId);
    client = new Client(postgresClientOptions(config.databaseUrl));
    await client.connect();
    const connection = await inspectConnection(client);
    const typedRow = (await client.query(`
      SELECT r.request_no, r.total_amount, r.version, r.payload ? 'requestNo' AS payload_has_request_no,
             i.item_name, i.payload ? 'unitPrice' AS payload_has_unit_price
      FROM invoice_requests r
      JOIN invoice_request_items i ON i.invoice_request_id = r.entity_key
      WHERE r.entity_key = $1
    `, [requestId])).rows[0];
    const versionBeforeNoop = Number(typedRow && typedRow.version || 0);
    await updateStore(() => true);
    const versionAfterNoop = Number((await client.query('SELECT version FROM invoice_requests WHERE entity_key = $1', [requestId])).rows[0].version);
    const typedOk = Boolean(typedRow
      && typedRow.request_no
      && String(typedRow.total_amount) === '106.00'
      && typedRow.item_name === 'Technical service'
      && typedRow.payload_has_request_no === false
      && typedRow.payload_has_unit_price === false
      && hydrated && hydrated.items.length === 1
      && versionAfterNoop === versionBeforeNoop);
    const typedVerification = await verifyPostgresStore(afterWrite);
    return {
      migration,
      connection,
      crudOk: Boolean(afterWrite.tenants[probeId] && typedOk && typedVerification.ok),
      typedOk,
      typedVerification
    };
  } finally {
    if (client) await client.end().catch(() => {});
    await updateStore((store) => {
      delete store.tenants[probeId];
      store.invoiceRequests = store.invoiceRequests.filter((item) => item.id !== requestId);
      return true;
    }).catch(() => {});
    await closePostgresStore().catch(() => {});
  }
}

async function main() {
  if (config.storageBackend !== 'postgres' || !config.databaseUrl) {
    const skipped = {
      ok: true,
      skipped: true,
      reason: 'STORAGE_BACKEND is not postgres or DATABASE_URL is missing'
    };
    console.log(JSON.stringify(skipped, null, 2));
    if (process.env.REQUIRE_EXTERNAL_TESTS === '1') process.exitCode = 1;
    return;
  }

  if (config.nodeEnv === 'production') {
    const result = await productionReadOnlyProbe();
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
    return;
  }

  const probe = await developmentCrudProbe();
  const afterCleanup = await readStore();
  const verification = await verifyPostgresStore(afterCleanup);
  const result = {
    ok: Boolean(probe.migration.ok && probe.crudOk && verification.ok),
    readOnly: false,
    ...probe,
    verification,
    tls: {
      ok: true,
      ...probe.connection.tls
    }
  };
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { REQUIRED_COLUMNS, inspectConnection, verifyCurrentStoreReadOnly };
