const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.STORAGE_BACKEND = 'postgres';
process.env.HOT_STORE_MODE = 'direct';

const {
  closePostgresStore,
  ensurePostgresSchema,
  getPool,
  withPostgresTransaction
} = require('../src/db/postgres-store');
const {
  appendAuditEvent,
  cleanupExpiredHotData,
  drainOutbox,
  enqueueOutbox,
  executeIdempotent,
  findPaymentOrderReference,
  readInvoiceRequest,
  runScopedBusinessCommand,
  saveAutomationJob,
  saveInvoiceFile,
  saveGenericHotEntity,
  saveInvoiceRequest
} = require('../src/repositories/postgres-hot-repository');
const { transitionInvoiceRequest } = require('../src/invoice-request-transition-service');
const { updateStore } = require('../src/store');

const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 16);
const tenantId = `hot-test-${suffix}`;
const requestId = `hot-request-${suffix}`;
const now = () => new Date().toISOString();

async function cleanup() {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM invoice_request_items WHERE tenant_id=$1', [tenantId]);
    await client.query('DELETE FROM invoice_request_events WHERE tenant_id=$1', [tenantId]);
    await client.query('DELETE FROM invoice_files WHERE tenant_id=$1', [tenantId]);
    await client.query('DELETE FROM automation_jobs WHERE tenant_id=$1', [tenantId]);
    await client.query('DELETE FROM invoice_requests WHERE tenant_id=$1', [tenantId]);
    await client.query('DELETE FROM audit_events WHERE tenant_id=$1', [tenantId]);
    await client.query('DELETE FROM idempotency_keys WHERE tenant_id=$1', [tenantId]);
    await client.query('DELETE FROM business_outbox WHERE tenant_id=$1', [tenantId]);
    await client.query('DELETE FROM payment_orders WHERE tenant_id=$1', [tenantId]);
    await client.query('DELETE FROM billing_accounts WHERE tenant_id=$1 OR entity_key=$1', [tenantId]);
    await client.query('DELETE FROM tenant_settings WHERE entity_key=$1 OR tenant_id=$1', [tenantId]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function requestFixture(id = requestId, requestNo = `HOT-${suffix}`) {
  return {
    id,
    tenantId,
    accountId: 'hot-test-account',
    requestNo,
    status: 'pending',
    statusLabel: '待处理',
    invoiceType: 'electronic_normal',
    businessScenario: 'normal',
    sourceChannel: 'hot_repository_test',
    totalWithoutTax: '94.34',
    totalTax: '5.66',
    totalAmount: '100.00',
    taxPolicyVersion: 'test',
    createdAt: now(),
    updatedAt: now(),
    items: [{
      sequence: 1,
      name: '测试服务',
      quantity: '1',
      unitPrice: '94.34',
      taxRate: '6%',
      amount: '94.34',
      taxAmount: '5.66'
    }]
  };
}

(async () => {
  await ensurePostgresSchema();
  await cleanup();

  await withPostgresTransaction(async (client) => {
    await saveInvoiceRequest(client, requestFixture(), { insert: true, replaceItems: true });
    await saveAutomationJob(client, {
      id: `job-base-${suffix}`,
      tenantId,
      accountId: 'hot-test-account',
      invoiceRequestId: requestId,
      status: 'approved',
      idempotencyKey: `job-base-key-${suffix}`,
      createdAt: now(),
      updatedAt: now()
    });
    await saveInvoiceFile(client, {
      id: `file-base-${suffix}`,
      tenantId,
      accountId: 'hot-test-account',
      invoiceRequestId: requestId,
      status: 'clean',
      role: 'formal_invoice_pdf',
      objectKey: `hot-test/${suffix}.pdf`,
      sha256: 'a'.repeat(64),
      createdAt: now(),
      updatedAt: now()
    });
  });

  const inserted = await readInvoiceRequest(getPool(), { tenantId, requestId });
  assert.equal(inserted.version, 1);
  assert.equal(inserted.items.length, 1);
  assert.equal(inserted.items[0].name, '测试服务');

  const races = await Promise.allSettled(Array.from({ length: 20 }, () => (
    transitionInvoiceRequest({
      tenantId,
      requestId,
      toStatus: 'reviewing',
      expectedVersion: 1,
      actor: { accountId: 'hot-tester', role: 'test' },
      reason: 'version race'
    })
  )));
  const fulfilledRaceCount = races.filter((result) => result.status === 'fulfilled').length;
  assert.equal(
    fulfilledRaceCount,
    1,
    races.filter((result) => result.status === 'rejected')
      .map((result) => `${result.reason.code || 'ERROR'}:${result.reason.message}`)
      .join('\n')
  );
  assert.equal(
    races.filter((result) => result.status === 'rejected'
      && result.reason.code === 'INVOICE_REQUEST_VERSION_CONFLICT').length,
    19
  );

  const idempotencyKey = `invoice-submit-${suffix}`;
  const replays = await Promise.all(Array.from({ length: 50 }, () => (
    executeIdempotent({
      tenantId,
      scope: 'hot_repository_test',
      key: idempotencyKey,
      request: { requestId, amount: '100.00' }
    }, async (client) => {
      await appendAuditEvent(client, {
        id: `audit-idempotency-${crypto.randomUUID()}`,
        tenantId,
        accountId: 'hot-test-account',
        action: 'idempotency_hot_test',
        targetType: 'invoice_request',
        targetId: requestId,
        createdAt: now()
      });
      return {
        statusCode: 201,
        body: { requestId, accepted: true },
        resourceId: requestId
      };
    })
  )));
  assert.equal(replays.filter((result) => result.replayed === false).length, 1);
  assert.equal(replays.filter((result) => result.replayed === true).length, 49);
  const auditCount = await getPool().query(
    "SELECT COUNT(*)::int AS count FROM audit_events WHERE tenant_id=$1 AND payload->>'action'='idempotency_hot_test'",
    [tenantId]
  );
  assert.equal(auditCount.rows[0].count, 1);

  const paymentId = `payment-${suffix}`;
  const outTradeNo = `trade${suffix}`;
  await withPostgresTransaction((client) => saveGenericHotEntity(client, 'payment_orders', {
    id: paymentId,
    tenantId,
    outTradeNo,
    type: 'subscription',
    status: 'CREATED',
    amountFen: 100,
    currency: 'CNY',
    createdAt: now(),
    updatedAt: now()
  }, { tenantId }));
  assert.deepEqual(
    await findPaymentOrderReference(outTradeNo),
    { orderId: paymentId, tenantId }
  );
  const paymentScope = {
    tenantId,
    readCollections: ['paymentOrders', 'billingAccounts'],
    writeCollections: ['paymentOrders', 'billingAccounts']
  };
  await assert.rejects(
    executeIdempotent({
      tenantId,
      scope: 'payment_transaction_rollback_test',
      key: `payment-rollback-${suffix}`,
      request: { outTradeNo }
    }, async (client) => {
      await runScopedBusinessCommand({ ...paymentScope, client }, (store) => {
        store.paymentOrders.find((order) => order.id === paymentId).status = 'PAID';
      });
      throw new Error('force payment callback rollback');
    }),
    /force payment callback rollback/
  );
  const rolledBackPayment = await getPool().query(
    "SELECT payload->>'status' AS status FROM payment_orders WHERE entity_key=$1",
    [paymentId]
  );
  assert.equal(rolledBackPayment.rows[0].status, 'CREATED');
  const rolledBackIdempotency = await getPool().query(
    'SELECT COUNT(*)::int AS count FROM idempotency_keys WHERE tenant_id=$1 AND scope=$2',
    [tenantId, 'payment_transaction_rollback_test']
  );
  assert.equal(rolledBackIdempotency.rows[0].count, 0);

  await withPostgresTransaction(async (client) => {
    for (let index = 0; index < 50; index += 1) {
      await saveAutomationJob(client, {
        id: `claim-job-${suffix}-${index}`,
        tenantId,
        accountId: 'hot-test-account',
        invoiceRequestId: requestId,
        status: 'approved',
        idempotencyKey: `claim-key-${suffix}-${index}`,
        createdAt: now(),
        updatedAt: now()
      });
    }
  });
  const claims = await Promise.all(Array.from({ length: 4 }, (_, workerIndex) => (
    runScopedBusinessCommand({
      tenantId,
      claimAutomationJobs: true,
      readCollections: ['automationJobs'],
      writeCollections: ['automationJobs']
    }, (store) => {
      const claimedIds = [];
      for (const job of store.automationJobs) {
        if (!job.id.startsWith(`claim-job-${suffix}-`)) continue;
        job.status = 'vm_assigned';
        job.agentId = `worker-${workerIndex}`;
        job.leaseExpiresAt = new Date(Date.now() + 60000).toISOString();
        job.updatedAt = now();
        claimedIds.push(job.id);
      }
      return claimedIds;
    })
  )));
  assert.equal(new Set(claims.flat()).size, 50);
  const claimedRows = await getPool().query(
    "SELECT COUNT(*)::int AS count FROM automation_jobs WHERE tenant_id=$1 AND entity_key LIKE $2 AND status='vm_assigned'",
    [tenantId, `claim-job-${suffix}-%`]
  );
  assert.equal(claimedRows.rows[0].count, 50);

  await getPool().query(
    'UPDATE business_outbox SET published_at=now() WHERE tenant_id=$1 AND published_at IS NULL',
    [tenantId]
  );
  const outboxId = crypto.randomUUID();
  await withPostgresTransaction((client) => enqueueOutbox(client, {
    id: outboxId,
    tenantId,
    topic: 'hot-test.event.v1',
    aggregateType: 'invoice_request',
    aggregateId: requestId
  }));
  const failedDrain = await drainOutbox(async () => {
    throw new Error('expected publisher failure');
  }, 1, { tenantId });
  assert.deepEqual(failedDrain, { processed: 0, failed: 1 });
  const failedRow = await getPool().query(
    'SELECT attempt_count, published_at FROM business_outbox WHERE id=$1',
    [outboxId]
  );
  assert.equal(failedRow.rows[0].attempt_count, 1);
  assert.equal(failedRow.rows[0].published_at, null);
  await getPool().query('UPDATE business_outbox SET available_at=now() WHERE id=$1', [outboxId]);
  const successfulDrain = await drainOutbox(async () => {}, 1, { tenantId });
  assert.deepEqual(successfulDrain, { processed: 1, failed: 0 });
  const expiredIdempotencyKey = `expired-idempotency-${suffix}`;
  await getPool().query(`
    INSERT INTO idempotency_keys(entity_key, tenant_id, payload, expires_at)
    VALUES($1,$2,'{}'::jsonb,now()-interval '1 day')
  `, [expiredIdempotencyKey, tenantId]);
  await getPool().query(
    "UPDATE business_outbox SET published_at=now()-interval '31 days' WHERE id=$1",
    [outboxId]
  );
  const cleanupResult = await cleanupExpiredHotData({
    tenantId,
    batchSize: 10,
    outboxRetentionDays: 30
  });
  assert.deepEqual(cleanupResult, {
    idempotencyKeysDeleted: 1,
    outboxEventsDeleted: 1
  });

  const rollbackId = `rollback-request-${suffix}`;
  await assert.rejects(
    withPostgresTransaction(async (client) => {
      await saveInvoiceRequest(
        client,
        requestFixture(rollbackId, `ROLLBACK-${suffix}`),
        { insert: true, replaceItems: true }
      );
      throw new Error('force rollback');
    }),
    /force rollback/
  );
  assert.equal(await readInvoiceRequest(getPool(), { tenantId, requestId: rollbackId }), null);

  let releaseColdWriter;
  let notifyColdRead;
  const coldRead = new Promise((resolve) => { notifyColdRead = resolve; });
  const coldRelease = new Promise((resolve) => { releaseColdWriter = resolve; });
  let coldAttempts = 0;
  const coldWrite = updateStore(async (store) => {
    coldAttempts += 1;
    store.tenantSettings[tenantId] = {
      tenantId,
      directRepositoryTest: true,
      updatedAt: now()
    };
    if (coldAttempts === 1) {
      notifyColdRead();
      await coldRelease;
    }
  });
  await coldRead;
  await transitionInvoiceRequest({
    tenantId,
    requestId,
    toStatus: 'ready_to_issue',
    expectedVersion: 2,
    actor: { accountId: 'hot-tester', role: 'test' },
    reason: 'cold and hot concurrency'
  });
  releaseColdWriter();
  await coldWrite;
  assert.ok(coldAttempts >= 1);
  const afterColdRace = await readInvoiceRequest(getPool(), { tenantId, requestId });
  assert.equal(afterColdRace.status, 'ready_to_issue');
  assert.equal(afterColdRace.version, 3);
  const coldSetting = await getPool().query(
    'SELECT payload FROM tenant_settings WHERE entity_key=$1',
    [tenantId]
  );
  assert.equal(coldSetting.rows[0].payload.directRepositoryTest, true);

  console.log('postgres hot repository integration tests passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  await cleanup().catch((error) => {
    console.error('cleanup failed', error);
    process.exitCode = 1;
  });
  await closePostgresStore();
});
