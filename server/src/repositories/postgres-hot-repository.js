const crypto = require('node:crypto');
const config = require('../config');
const { COLLECTIONS } = require('../db/normalized-store-schema');
const {
  ensurePostgresSchema,
  getPool,
  withPostgresTransaction
} = require('../db/postgres-store');

const REQUEST_TYPED_KEYS = [
  'requestNo', 'status', 'invoiceType', 'businessScenario', 'sourceChannel',
  'totalWithoutTax', 'totalTax', 'totalAmount', 'formalInvoiceNumber',
  'taxPolicyVersion', 'version', 'items'
];
const metrics = {
  versionConflicts: 0,
  idempotencyReplays: 0,
  idempotencyConflicts: 0,
  idempotencyInProgress: 0
};

function directModeEnabled() {
  return config.storageBackend === 'postgres' && config.hotStoreMode === 'direct';
}

function withoutKeys(value, keys) {
  const result = { ...(value || {}) };
  keys.forEach((key) => delete result[key]);
  return result;
}

function json(value) {
  return JSON.stringify(value == null ? {} : value);
}

function statusError(code, message, statusCode = 409, extra = {}) {
  return Object.assign(new Error(message), { code, statusCode, ...extra });
}

function hydrateInvoiceRequest(row, itemRows = []) {
  if (!row) return null;
  const payload = { ...(row.payload || {}) };
  return {
    ...payload,
    id: payload.id || row.entity_key,
    tenantId: payload.tenantId || row.tenant_id,
    accountId: payload.accountId || row.account_id,
    requestNo: row.request_no || payload.requestNo || '',
    status: row.status || payload.status || '',
    invoiceType: row.invoice_type || payload.invoiceType || '',
    businessScenario: row.business_scenario || payload.businessScenario || '',
    sourceChannel: row.source_channel || payload.sourceChannel || '',
    totalWithoutTax: row.total_without_tax == null ? payload.totalWithoutTax : String(row.total_without_tax),
    totalTax: row.total_tax == null ? payload.totalTax : String(row.total_tax),
    totalAmount: row.total_amount == null ? payload.totalAmount : String(row.total_amount),
    formalInvoiceNumber: row.formal_invoice_number || payload.formalInvoiceNumber || '',
    taxPolicyVersion: row.tax_policy_version || payload.taxPolicyVersion || '',
    version: Number(row.version || 1),
    items: itemRows.map((itemRow) => ({
      ...(itemRow.payload || {}),
      sequence: Number(itemRow.sequence || itemRow.sort_order + 1),
      name: itemRow.item_name || itemRow.payload?.name || itemRow.payload?.projectName || '',
      quantity: itemRow.quantity == null ? itemRow.payload?.quantity : String(itemRow.quantity),
      unitPrice: itemRow.unit_price == null ? itemRow.payload?.unitPrice : String(itemRow.unit_price),
      taxRate: itemRow.tax_rate || itemRow.payload?.taxRate || '',
      amount: itemRow.amount == null ? itemRow.payload?.amount : String(itemRow.amount),
      taxAmount: itemRow.tax_amount == null ? itemRow.payload?.taxAmount : String(itemRow.tax_amount)
    }))
  };
}

async function readInvoiceRequest(client, { requestId, tenantId = '', forUpdate = false }) {
  const result = await client.query(`
    SELECT *
    FROM invoice_requests
    WHERE entity_key = $1
      AND ($2 = '' OR tenant_id = $2)
    ${forUpdate ? 'FOR UPDATE' : ''}
  `, [String(requestId), String(tenantId)]);
  const row = result.rows[0];
  if (!row) return null;
  const items = await client.query(`
    SELECT *
    FROM invoice_request_items
    WHERE invoice_request_id = $1
    ORDER BY sort_order, entity_key
  `, [String(requestId)]);
  return hydrateInvoiceRequest(row, items.rows);
}

async function findInvoiceRequestReference(input = {}, client = null) {
  await ensurePostgresSchema();
  const queryable = client || getPool();
  const result = await queryable.query(`
    SELECT entity_key, tenant_id
    FROM invoice_requests
    WHERE ($1 <> '' AND request_no=$1)
       OR ($2 <> '' AND entity_key=$2)
       OR ($3 <> '' AND payload->'issuerProvider'->>'externalTaskId'=$3)
    ORDER BY updated_at DESC
    LIMIT 1
  `, [
    String(input.requestNo || ''),
    String(input.requestId || ''),
    String(input.externalTaskId || '')
  ]);
  return result.rows[0]
    ? { requestId: result.rows[0].entity_key, tenantId: result.rows[0].tenant_id }
    : null;
}

async function findPaymentOrderReference(outTradeNo, client = null) {
  await ensurePostgresSchema();
  const queryable = client || getPool();
  const result = await queryable.query(`
    SELECT entity_key, tenant_id
    FROM payment_orders
    WHERE payload->>'outTradeNo'=$1
    ORDER BY updated_at DESC
    LIMIT 1
  `, [String(outTradeNo || '')]);
  return result.rows[0]
    ? { orderId: result.rows[0].entity_key, tenantId: result.rows[0].tenant_id }
    : null;
}

async function replaceInvoiceItems(client, request) {
  await client.query('DELETE FROM invoice_request_items WHERE invoice_request_id = $1', [request.id]);
  for (let index = 0; index < (request.items || []).length; index += 1) {
    const item = request.items[index];
    const sequence = Number(item.sequence || index + 1);
    const entityKey = `${request.id}:item:${sequence}`;
    const payload = config.coreStoreMode === 'typed'
      ? withoutKeys(item, ['sequence', 'name', 'projectName', 'itemName', 'quantity', 'unitPrice', 'taxRate', 'amount', 'taxAmount'])
      : item;
    await client.query(`
      INSERT INTO invoice_request_items(
        entity_key, tenant_id, account_id, invoice_request_id, status, sort_order,
        sequence, item_name, quantity, unit_price, tax_rate, amount, tax_amount,
        payload, created_at, updated_at
      ) VALUES($1,$2,$3,$4,'',$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15)
    `, [
      entityKey,
      request.tenantId || '',
      request.accountId || '',
      request.id,
      index,
      sequence,
      item.name || item.projectName || item.itemName || '',
      item.quantity === '' ? null : item.quantity,
      item.unitPrice === '' ? null : item.unitPrice,
      item.taxRate || '',
      item.amount === '' ? null : item.amount,
      item.taxAmount === '' ? null : item.taxAmount,
      json(payload),
      request.createdAt || new Date().toISOString(),
      request.updatedAt || new Date().toISOString()
    ]);
  }
}

async function saveInvoiceRequest(client, request, options = {}) {
  const payload = config.coreStoreMode === 'typed'
    ? withoutKeys(request, REQUEST_TYPED_KEYS)
    : request;
  const values = [
    request.id,
    request.tenantId || '',
    request.accountId || '',
    request.id,
    request.status || '',
    request.requestNo || '',
    request.invoiceType || '',
    request.businessScenario || '',
    request.sourceChannel || '',
    request.totalWithoutTax === '' ? null : request.totalWithoutTax,
    request.totalTax === '' ? null : request.totalTax,
    request.totalAmount === '' ? null : request.totalAmount,
    request.formalInvoiceNumber || null,
    request.taxPolicyVersion || '',
    json(payload),
    request.createdAt || new Date().toISOString(),
    request.updatedAt || new Date().toISOString()
  ];

  let result;
  if (options.insert) {
    result = await client.query(`
      INSERT INTO invoice_requests(
        entity_key, tenant_id, account_id, invoice_request_id, status, sort_order,
        request_no, invoice_type, business_scenario, source_channel,
        total_without_tax, total_tax, total_amount, formal_invoice_number,
        tax_policy_version, payload, created_at, updated_at
      ) VALUES($1,$2,$3,$4,$5,0,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17)
      ON CONFLICT(entity_key) DO NOTHING
      RETURNING version
    `, values);
    if (!result.rowCount) throw statusError('INVOICE_REQUEST_ALREADY_EXISTS', '申请已存在');
  } else {
    const expectedVersion = Number(options.expectedVersion);
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
      throw statusError('INVOICE_REQUEST_VERSION_REQUIRED', 'expectedVersion is required', 400);
    }
    result = await client.query(`
      UPDATE invoice_requests SET
        tenant_id=$2, account_id=$3, invoice_request_id=$4, status=$5,
        request_no=$6, invoice_type=$7, business_scenario=$8, source_channel=$9,
        total_without_tax=$10, total_tax=$11, total_amount=$12,
        formal_invoice_number=$13, tax_policy_version=$14, payload=$15::jsonb,
        created_at=$16::timestamptz, updated_at=$17::timestamptz, version=version+1
      WHERE entity_key=$1 AND version=$18
      RETURNING version
    `, [...values, expectedVersion]);
    if (!result.rowCount) {
      metrics.versionConflicts += 1;
      throw statusError(
        'INVOICE_REQUEST_VERSION_CONFLICT',
        '申请已被其他操作更新，请刷新后重试',
        409
      );
    }
  }
  request.version = Number(result.rows[0].version);
  if (options.replaceItems) await replaceInvoiceItems(client, request);
  return request;
}

async function appendRequestEvent(client, event) {
  const payload = config.coreStoreMode === 'typed'
    ? withoutKeys(event, ['eventType', 'operator'])
    : event;
  await client.query(`
    INSERT INTO invoice_request_events(
      entity_key, tenant_id, account_id, invoice_request_id, status, sort_order,
      event_type, operator, payload, created_at, updated_at
    ) VALUES($1,$2,$3,$4,$5,0,$6,$7,$8::jsonb,$9,$9)
    ON CONFLICT(entity_key) DO NOTHING
  `, [
    event.id,
    event.tenantId || '',
    event.accountId || '',
    event.invoiceRequestId || event.requestId || '',
    event.status || '',
    event.eventType || event.action || '',
    event.operator || event.actor || '',
    json(payload),
    event.createdAt || new Date().toISOString()
  ]);
  return event;
}

async function appendAuditEvent(client, event) {
  await client.query(`
    INSERT INTO audit_events(
      entity_key, tenant_id, account_id, invoice_request_id, status, sort_order,
      payload, created_at, updated_at
    ) VALUES($1,$2,$3,$4,'',0,$5::jsonb,$6,$6)
    ON CONFLICT(entity_key) DO NOTHING
  `, [
    event.id,
    event.tenantId || '',
    event.accountId || '',
    event.targetType === 'invoice_request' ? event.targetId || '' : '',
    json(event),
    event.createdAt || new Date().toISOString()
  ]);
  return event;
}

async function saveGenericHotEntity(client, table, value, options = {}) {
  const expectedVersion = options.expectedVersion == null ? null : Number(options.expectedVersion);
  const entityKey = String(options.entityKey || value.id);
  const result = await client.query(`
    INSERT INTO ${table}(
      entity_key, tenant_id, account_id, invoice_request_id, status, sort_order,
      payload, created_at, updated_at
    ) VALUES($1,$2,$3,$4,$5,0,$6::jsonb,$7,$8)
    ON CONFLICT(entity_key) DO UPDATE SET
      tenant_id=excluded.tenant_id,
      account_id=excluded.account_id,
      invoice_request_id=excluded.invoice_request_id,
      status=excluded.status,
      payload=excluded.payload,
      updated_at=excluded.updated_at,
      version=${table}.version+1
    WHERE $9::bigint IS NULL OR ${table}.version=$9
    RETURNING version
  `, [
    entityKey,
    options.tenantId || value.tenantId || '',
    value.accountId || '',
    value.invoiceRequestId || value.requestId || '',
    value.status || '',
    json(options.payload || value),
    value.createdAt || new Date().toISOString(),
    value.updatedAt || new Date().toISOString(),
    expectedVersion
  ]);
  if (!result.rowCount) throw statusError('HOT_ENTITY_VERSION_CONFLICT', '数据已被其他操作更新');
  value.version = Number(result.rows[0].version);
  return value;
}

function emptyScopedStore() {
  return Object.fromEntries(COLLECTIONS.map((definition) => [
    definition.collection,
    definition.kind === 'object' ? {} : []
  ]));
}

function hydratedPayload(collection, row) {
  const payload = { ...(row.payload || {}) };
  if (collection === 'automationJobs') {
    payload.status = row.status || payload.status;
    payload.idempotencyKey = row.idempotency_key || payload.idempotencyKey;
    payload.leaseExpiresAt = row.lease_expires_at || payload.leaseExpiresAt;
  }
  if (collection === 'invoiceFiles') {
    payload.role = row.role || payload.role;
    payload.objectKey = row.object_key || payload.objectKey;
    payload.sha256 = row.sha256 || payload.sha256;
  }
  if (collection === 'invoiceRequestEvents') {
    payload.eventType = row.event_type || payload.eventType;
    payload.operator = row.operator || payload.operator;
  }
  if (collection === 'vmAgents') {
    payload.terminalId = row.terminal_id || payload.terminalId;
    payload.credentialHash = row.credential_hash || payload.credentialHash;
    payload.credentialExpiresAt = row.credential_expires_at || payload.credentialExpiresAt;
    payload.credentialRevokedAt = row.credential_revoked_at || payload.credentialRevokedAt;
  }
  payload.version = Number(row.version || payload.version || 1);
  return payload;
}

async function readScopedBusinessState(client, options = {}) {
  const store = emptyScopedStore();
  const definitions = new Map(COLLECTIONS.map((definition) => [definition.collection, definition]));
  const requested = new Set(options.readCollections || []);
  for (const collection of requested) {
    const definition = definitions.get(collection);
    if (!definition) continue;
    if (['invoiceRequestEvents', 'auditEvents'].includes(collection) && options.readAppendOnly !== true) continue;
    const params = [options.tenantId || ''];
    let where = '(tenant_id=$1 OR entity_key=$1)';
    if (collection === 'batches' && options.batchId) {
      params.push(options.batchId);
      where = 'entity_key=$2 AND (tenant_id=$1 OR tenant_id=\'\')';
    } else if (options.requestId && [
      'invoiceRequests', 'invoiceFiles', 'automationJobs', 'invoiceJobs',
      'executionPermits', 'invoiceLifecycleActions', 'attachments'
    ].includes(collection)) {
      params.push(options.requestId);
      where = collection === 'invoiceRequests'
        ? 'entity_key=$2 AND tenant_id=$1'
        : '(invoice_request_id=$2 OR entity_key=$2) AND (tenant_id=$1 OR tenant_id=\'\')';
    }
    if ((options.globalCollections || []).includes(collection)) {
      where = `(${where}) OR tenant_id=''`;
    }
    if (collection === 'automationJobs' && options.claimAutomationJobs) {
      where = `(${where}) AND (
        status IN ('approved','waiting_counterparty')
        OR (status='vm_assigned' AND (lease_expires_at IS NULL OR lease_expires_at <= now()))
      )`;
    }
    const result = await client.query(`
      SELECT *
      FROM ${definition.table}
      WHERE ${where}
      ORDER BY sort_order, entity_key
      ${collection === 'automationJobs' && options.claimAutomationJobs
        ? 'FOR UPDATE SKIP LOCKED LIMIT 100'
        : ''}
    `, params);
    if (collection === 'invoiceRequests') {
      const requestIds = result.rows.map((row) => row.entity_key);
      const items = requestIds.length
        ? await client.query(`
          SELECT *
          FROM invoice_request_items
          WHERE invoice_request_id=ANY($1::varchar[])
          ORDER BY invoice_request_id, sort_order, entity_key
        `, [requestIds])
        : { rows: [] };
      store.invoiceRequests = result.rows.map((row) => hydrateInvoiceRequest(
        row,
        items.rows.filter((item) => item.invoice_request_id === row.entity_key)
      ));
    } else if (definition.kind === 'object') {
      result.rows.forEach((row) => {
        store[collection][row.entity_key] = hydratedPayload(collection, row);
      });
    } else {
      store[collection] = result.rows.map((row) => hydratedPayload(collection, row));
    }
  }
  return store;
}

async function readScopedBusinessSnapshot(options = {}) {
  if (!directModeEnabled()) throw statusError('HOT_STORE_MODE_REQUIRED', 'Direct hot store mode is not enabled', 500);
  await ensurePostgresSchema();
  return readScopedBusinessState(getPool(), options);
}

function entityMap(collection, value) {
  if (Array.isArray(value)) {
    return new Map(value.map((item) => [String(item.id || item.entityKey || ''), item]));
  }
  return new Map(Object.entries(value || {}));
}

async function persistScopedCollection(client, collection, beforeValue, afterValue, options) {
  const before = entityMap(collection, beforeValue);
  const after = entityMap(collection, afterValue);
  const definition = COLLECTIONS.find((item) => item.collection === collection);
  if (!definition) return [];
  const changed = [];
  for (const [key, value] of after) {
    const previous = before.get(key);
    if (previous && stableStringify(previous) === stableStringify(value)) continue;
    if (collection === 'invoiceRequests') {
      await saveInvoiceRequest(client, value, {
        insert: !previous,
        expectedVersion: previous?.version,
        replaceItems: !previous || stableStringify(previous.items) !== stableStringify(value.items)
      });
    } else if (collection === 'invoiceRequestEvents') {
      await appendRequestEvent(client, value);
    } else if (collection === 'auditEvents') {
      await appendAuditEvent(client, value);
    } else if (collection === 'automationJobs') {
      await saveAutomationJob(client, value, { expectedVersion: previous?.version });
    } else if (collection === 'invoiceFiles') {
      await saveInvoiceFile(client, value, { expectedVersion: previous?.version });
    } else if (collection === 'vmAgents') {
      await saveVmAgent(client, value, { expectedVersion: previous?.version });
    } else {
      await saveGenericHotEntity(client, definition.table, value, {
        entityKey: key,
        tenantId: value.tenantId || options.tenantId,
        expectedVersion: previous?.version
      });
    }
    changed.push(value);
  }
  return changed;
}

async function runScopedBusinessCommand(options, mutator) {
  if (!directModeEnabled()) throw statusError('HOT_STORE_MODE_REQUIRED', 'Direct hot store mode is not enabled', 500);
  return withPostgresTransaction(async (client) => {
    const store = await readScopedBusinessState(client, options);
    const before = Object.fromEntries((options.writeCollections || []).map((collection) => [
      collection,
      structuredClone(store[collection])
    ]));
    const result = await mutator(store);
    for (const collection of options.writeCollections || []) {
      const changed = await persistScopedCollection(
        client,
        collection,
        before[collection],
        store[collection],
        options
      );
      if (collection === 'invoiceRequests') {
        const existingIds = new Set((before.invoiceRequests || []).map((item) => item.id));
        for (const request of changed) {
          await enqueueOutbox(client, {
            tenantId: request.tenantId,
            topic: 'invoice-request.changed.v1',
            aggregateType: 'invoice_request',
            aggregateId: request.id,
            payload: { action: existingIds.has(request.id) ? 'updated' : 'created' }
          });
        }
      }
    }
    return result;
  }, options.client);
}

async function saveAutomationJob(client, job, options) {
  const saved = await saveGenericHotEntity(client, 'automation_jobs', job, {
    ...options,
    payload: config.coreStoreMode === 'typed'
      ? withoutKeys(job, ['status', 'idempotencyKey', 'leaseExpiresAt', 'snapshotHash', 'version'])
      : job
  });
  await client.query(`
    UPDATE automation_jobs SET
      idempotency_key=NULLIF($2,''), lease_expires_at=NULLIF($3,'')::timestamptz,
      snapshot_hash=NULLIF($4,'')
    WHERE entity_key=$1
  `, [
    job.id,
    job.idempotencyKey || '',
    job.leaseExpiresAt || '',
    job.snapshotHash || job.complianceAgentSnapshotHash || ''
  ]);
  return saved;
}

async function saveInvoiceFile(client, file, options) {
  const saved = await saveGenericHotEntity(client, 'invoice_files', file, {
    ...options,
    payload: config.coreStoreMode === 'typed'
      ? withoutKeys(file, ['role', 'objectKey', 'sha256'])
      : file
  });
  await client.query(`
    UPDATE invoice_files
    SET role=$2, object_key=$3, sha256=$4
    WHERE entity_key=$1
  `, [file.id, file.role || '', file.objectKey || '', file.sha256 || '']);
  return saved;
}

async function saveVmAgent(client, agent, options) {
  const saved = await saveGenericHotEntity(client, 'vm_agents', agent, {
    ...options,
    payload: config.coreStoreMode === 'typed'
      ? withoutKeys(agent, [
        'terminalId', 'credentialHash', 'credentialExpiresAt',
        'credentialRevokedAt', 'version'
      ])
      : agent
  });
  await client.query(`
    UPDATE vm_agents SET
      terminal_id=NULLIF($2,''), credential_hash=NULLIF($3,''),
      credential_expires_at=NULLIF($4,'')::timestamptz,
      credential_revoked_at=NULLIF($5,'')::timestamptz
    WHERE entity_key=$1
  `, [
    agent.id,
    agent.terminalId || '',
    agent.credentialHash || '',
    agent.credentialExpiresAt || '',
    agent.credentialRevokedAt || ''
  ]);
  return saved;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

async function acquireIdempotency(client, input) {
  const key = String(input.key || '').trim();
  if (key.length < 8 || key.length > 200) {
    throw statusError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key is required', 400);
  }
  const keyHash = sha256(key);
  const requestHash = sha256(stableStringify(input.request || {}));
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + Number(input.leaseMs || 30000));
  const expiresAt = new Date(now.getTime() + Number(input.ttlDays || 7) * 86400000);
  const id = crypto.randomUUID();
  const inserted = await client.query(`
    INSERT INTO idempotency_keys(
      entity_key, tenant_id, status, payload, scope, key_hash, request_hash,
      execution_state, lease_until, expires_at, created_at, updated_at
    ) VALUES($1,$2,'pending','{}'::jsonb,$3,$4,$5,'pending',$6,$7,now(),now())
    ON CONFLICT(tenant_id, scope, key_hash)
      WHERE scope IS NOT NULL AND key_hash IS NOT NULL
    DO NOTHING
    RETURNING *
  `, [id, input.tenantId || '', input.scope, keyHash, requestHash, leaseUntil, expiresAt]);
  if (inserted.rowCount) return { id, replayed: false, requestHash };

  const existing = await client.query(`
    SELECT *
    FROM idempotency_keys
    WHERE tenant_id=$1 AND scope=$2 AND key_hash=$3
    FOR UPDATE
  `, [input.tenantId || '', input.scope, keyHash]);
  const row = existing.rows[0];
  if (row?.expires_at && new Date(row.expires_at).getTime() <= now.getTime()) {
    await client.query(`
      UPDATE idempotency_keys SET
        request_hash=$2, execution_state='pending', response_status=NULL,
        response_body=NULL, resource_id='', lease_until=$3, expires_at=$4, updated_at=now()
      WHERE entity_key=$1
    `, [row.entity_key, requestHash, leaseUntil, expiresAt]);
    return { id: row.entity_key, replayed: false, requestHash };
  }
  if (!row || row.request_hash !== requestHash) {
    metrics.idempotencyConflicts += 1;
    throw statusError('IDEMPOTENCY_KEY_REUSED', '幂等键已用于不同请求');
  }
  if (row.execution_state === 'completed') {
    metrics.idempotencyReplays += 1;
    return {
      id: row.entity_key,
      replayed: true,
      statusCode: Number(row.response_status || 200),
      body: row.response_body
    };
  }
  if (row.lease_until && new Date(row.lease_until).getTime() > now.getTime()) {
    metrics.idempotencyInProgress += 1;
    throw statusError('IDEMPOTENCY_IN_PROGRESS', '同一请求正在处理中', 409, { retryAfter: 1 });
  }
  await client.query(`
    UPDATE idempotency_keys
    SET lease_until=$2, expires_at=$3, updated_at=now()
    WHERE entity_key=$1
  `, [row.entity_key, leaseUntil, expiresAt]);
  return { id: row.entity_key, replayed: false, requestHash };
}

async function completeIdempotency(client, id, result = {}) {
  await client.query(`
    UPDATE idempotency_keys SET
      execution_state='completed', response_status=$2, response_body=$3::jsonb,
      resource_id=$4, lease_until=NULL, updated_at=now()
    WHERE entity_key=$1
  `, [
    id,
    Number(result.statusCode || 200),
    json(result.body || {}),
    result.resourceId || ''
  ]);
}

async function executeIdempotent(input, work) {
  return withPostgresTransaction(async (client) => {
    const claim = await acquireIdempotency(client, input);
    if (claim.replayed) return claim;
    const result = await work(client);
    await completeIdempotency(client, claim.id, result);
    return { ...result, replayed: false };
  });
}

async function enqueueOutbox(client, input) {
  const event = {
    id: input.id || crypto.randomUUID(),
    tenantId: input.tenantId || '',
    topic: input.topic,
    aggregateType: input.aggregateType || 'invoice_request',
    aggregateId: String(input.aggregateId || ''),
    destination: input.destination || 'redis',
    payload: input.payload || {},
    createdAt: input.createdAt || new Date().toISOString()
  };
  await client.query(`
    INSERT INTO business_outbox(
      id, tenant_id, topic, aggregate_type, aggregate_id, destination, payload, created_at
    ) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
    ON CONFLICT(id) DO NOTHING
  `, [
    event.id,
    event.tenantId,
    event.topic,
    event.aggregateType,
    event.aggregateId,
    event.destination,
    json(event.payload),
    event.createdAt
  ]);
  return event;
}

async function drainOutbox(publisher, limit = 100, options = {}) {
  if (!directModeEnabled()) return { processed: 0, failed: 0 };
  return withPostgresTransaction(async (client) => {
    const pending = await client.query(`
      SELECT *
      FROM business_outbox
      WHERE published_at IS NULL AND available_at <= now()
        AND ($2 = '' OR tenant_id = $2)
      ORDER BY created_at
      FOR UPDATE SKIP LOCKED
      LIMIT $1
    `, [
      Math.max(1, Math.min(Number(limit) || 100, 100)),
      String(options.tenantId || '')
    ]);
    let processed = 0;
    let failed = 0;
    for (const row of pending.rows) {
      try {
        await publisher({
          id: row.id,
          tenantId: row.tenant_id,
          topic: row.topic,
          aggregateType: row.aggregate_type,
          aggregateId: row.aggregate_id,
          destination: row.destination,
          payload: row.payload,
          createdAt: row.created_at
        });
        await client.query(
          'UPDATE business_outbox SET published_at=now(), last_error=$2 WHERE id=$1',
          [row.id, '']
        );
        processed += 1;
      } catch (error) {
        const attempts = Number(row.attempt_count || 0) + 1;
        const delaySeconds = Math.min(300, 2 ** Math.min(attempts, 8));
        await client.query(`
          UPDATE business_outbox SET
            attempt_count=$2,
            available_at=now()+($3 * interval '1 second'),
            last_error=$4
          WHERE id=$1
        `, [row.id, attempts, delaySeconds, String(error.message || error).slice(0, 2000)]);
        failed += 1;
      }
    }
    return { processed, failed };
  });
}

async function outboxStats() {
  if (!directModeEnabled()) return { pending: 0, oldestAgeSeconds: 0 };
  await ensurePostgresSchema();
  const result = await getPool().query(`
    SELECT
      COUNT(*)::int AS pending,
      COALESCE(EXTRACT(EPOCH FROM now()-MIN(created_at)),0)::int AS oldest_age_seconds
    FROM business_outbox
    WHERE published_at IS NULL
  `);
  return {
    pending: Number(result.rows[0]?.pending || 0),
    oldestAgeSeconds: Number(result.rows[0]?.oldest_age_seconds || 0)
  };
}

async function cleanupExpiredHotData(options = {}) {
  if (!directModeEnabled()) {
    throw statusError('HOT_STORE_MODE_REQUIRED', 'Direct hot store mode is not enabled', 500);
  }
  const batchSize = Math.max(1, Math.min(Number(options.batchSize) || 10000, 10000));
  const outboxRetentionDays = Math.max(
    1,
    Math.min(Number(options.outboxRetentionDays) || 30, 3650)
  );
  const tenantId = String(options.tenantId || '');
  return withPostgresTransaction(async (client) => {
    const idempotency = await client.query(`
      WITH expired AS (
        SELECT entity_key
        FROM idempotency_keys
        WHERE expires_at < now()
          AND ($2 = '' OR tenant_id=$2)
        ORDER BY expires_at
        FOR UPDATE SKIP LOCKED
        LIMIT $1
      )
      DELETE FROM idempotency_keys AS target
      USING expired
      WHERE target.entity_key=expired.entity_key
      RETURNING target.entity_key
    `, [batchSize, tenantId]);
    const outbox = await client.query(`
      WITH expired AS (
        SELECT id
        FROM business_outbox
        WHERE published_at IS NOT NULL
          AND published_at < now()-($3 * interval '1 day')
          AND ($2 = '' OR tenant_id=$2)
        ORDER BY published_at
        FOR UPDATE SKIP LOCKED
        LIMIT $1
      )
      DELETE FROM business_outbox AS target
      USING expired
      WHERE target.id=expired.id
      RETURNING target.id
    `, [batchSize, tenantId, outboxRetentionDays]);
    return {
      idempotencyKeysDeleted: idempotency.rowCount,
      outboxEventsDeleted: outbox.rowCount
    };
  }, options.client);
}

function hotRepositoryStats() {
  return { ...metrics };
}

module.exports = {
  acquireIdempotency,
  appendAuditEvent,
  appendRequestEvent,
  directModeEnabled,
  drainOutbox,
  enqueueOutbox,
  executeIdempotent,
  findInvoiceRequestReference,
  findPaymentOrderReference,
  hotRepositoryStats,
  outboxStats,
  cleanupExpiredHotData,
  readInvoiceRequest,
  readScopedBusinessState,
  readScopedBusinessSnapshot,
  runScopedBusinessCommand,
  saveAutomationJob,
  saveGenericHotEntity,
  saveInvoiceFile,
  saveInvoiceRequest,
  sha256,
  stableStringify,
  withPostgresTransaction
};
