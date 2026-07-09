const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { fork } = require('node:child_process');
const path = require('node:path');

process.env.STORAGE_BACKEND = 'postgres';
process.env.HOT_STORE_MODE = 'direct';
process.env.POSTGRES_POOL_MAX = process.env.POSTGRES_POOL_MAX || '10';

const HISTOGRAM_MAX_MS = 5000;

function parseDuration() {
  const argument = process.argv.find((value) => value.startsWith('--duration-ms='));
  return Math.max(1000, Number(
    argument?.split('=')[1]
      || process.env.HOT_STRESS_DURATION_MS
      || process.env.STRESS_DURATION_MS
      || 600000
  ));
}

function now() {
  return new Date().toISOString();
}

function requestFixture(tenantId, id, requestNo) {
  return {
    id,
    tenantId,
    accountId: 'hot-stress-account',
    requestNo,
    status: 'pending',
    statusLabel: '待处理',
    invoiceType: 'electronic_normal',
    businessScenario: 'normal',
    sourceChannel: 'hot_postgres_stress',
    totalWithoutTax: '94.34',
    totalTax: '5.66',
    totalAmount: '100.00',
    taxPolicyVersion: 'stress',
    createdAt: now(),
    updatedAt: now(),
    items: [{
      sequence: 1,
      name: '压力测试服务',
      quantity: '1',
      unitPrice: '94.34',
      taxRate: '6%',
      amount: '94.34',
      taxAmount: '5.66'
    }]
  };
}

function emptyHistogram() {
  return Array(HISTOGRAM_MAX_MS + 2).fill(0);
}

function observe(histogram, elapsedMs) {
  const bucket = Math.min(HISTOGRAM_MAX_MS + 1, Math.max(0, Math.ceil(elapsedMs)));
  histogram[bucket] += 1;
}

function mergeHistograms(histograms) {
  const merged = emptyHistogram();
  histograms.forEach((histogram) => {
    histogram.forEach((count, index) => { merged[index] += count; });
  });
  return merged;
}

function percentile(histogram, ratio) {
  const total = histogram.reduce((sum, count) => sum + count, 0);
  const target = Math.max(1, Math.ceil(total * ratio));
  let seen = 0;
  for (let index = 0; index < histogram.length; index += 1) {
    seen += histogram[index];
    if (seen >= target) return index > HISTOGRAM_MAX_MS ? `>${HISTOGRAM_MAX_MS}` : index;
  }
  return 0;
}

async function cleanup(pool, tenantId) {
  const client = await pool.connect();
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
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function workerMain() {
  const {
    appendAuditEvent,
    drainOutbox,
    executeIdempotent,
    runScopedBusinessCommand,
    saveAutomationJob,
    saveInvoiceFile,
    saveInvoiceRequest,
    withPostgresTransaction
  } = require('../src/repositories/postgres-hot-repository');
  const { closePostgresStore } = require('../src/db/postgres-store');
  const { transitionInvoiceRequest } = require('../src/invoice-request-transition-service');

  async function runMany(count, operation) {
    return Promise.all(Array.from({ length: count }, (_, index) => operation(index)));
  }

  async function execute(command) {
    const { type, tenantId, suffix, count = 0, offset = 0, workerIndex = 0 } = command;
    if (type === 'distinct') {
      const histogram = emptyHistogram();
      await runMany(count, async (localIndex) => {
        const index = offset + localIndex;
        const startedAt = performance.now();
        await withPostgresTransaction((client) => saveInvoiceRequest(
          client,
          requestFixture(tenantId, `distinct-${suffix}-${index}`, `DISTINCT-${suffix}-${index}`),
          { insert: true, replaceItems: true }
        ));
        observe(histogram, performance.now() - startedAt);
      });
      return { histogram, completed: count };
    }
    if (type === 'idempotency') {
      const results = await runMany(count, () => executeIdempotent({
        tenantId,
        scope: 'stress_same_key',
        key: `stress-same-key-${suffix}`,
        request: { tenantId, batch: suffix }
      }, async (client) => {
        await appendAuditEvent(client, {
          id: `audit-stress-${crypto.randomUUID()}`,
          tenantId,
          accountId: 'hot-stress-account',
          action: 'stress_same_key_side_effect',
          targetType: 'invoice_request',
          targetId: `race-${suffix}`,
          createdAt: now()
        });
        return { statusCode: 201, body: { accepted: true }, resourceId: `race-${suffix}` };
      }));
      return {
        original: results.filter((result) => !result.replayed).length,
        replayed: results.filter((result) => result.replayed).length
      };
    }
    if (type === 'version') {
      const results = await Promise.allSettled(Array.from({ length: count }, () => (
        transitionInvoiceRequest({
          tenantId,
          requestId: `race-${suffix}`,
          toStatus: 'reviewing',
          expectedVersion: 1,
          actor: { accountId: `worker-${workerIndex}`, role: 'stress' },
          reason: 'four process version race'
        })
      )));
      return {
        succeeded: results.filter((result) => result.status === 'fulfilled').length,
        conflicts: results.filter((result) => result.status === 'rejected'
          && result.reason.code === 'INVOICE_REQUEST_VERSION_CONFLICT').length,
        errors: results.filter((result) => result.status === 'rejected'
          && result.reason.code !== 'INVOICE_REQUEST_VERSION_CONFLICT')
          .map((result) => result.reason.code || result.reason.message)
      };
    }
    if (type === 'claim') {
      const ids = await runScopedBusinessCommand({
        tenantId,
        claimAutomationJobs: true,
        readCollections: ['automationJobs'],
        writeCollections: ['automationJobs']
      }, (store) => {
        const claimed = [];
        for (const job of store.automationJobs) {
          if (!job.id.startsWith(`claim-${suffix}-`)) continue;
          job.status = 'vm_assigned';
          job.agentId = `worker-${workerIndex}`;
          job.leaseExpiresAt = new Date(Date.now() + 60000).toISOString();
          job.updatedAt = now();
          claimed.push(job.id);
        }
        return claimed;
      });
      return { ids };
    }
    if (type === 'prepareMixed') {
      await runMany(count, async (localIndex) => {
        const index = offset + localIndex;
        await withPostgresTransaction((client) => saveInvoiceRequest(
          client,
          requestFixture(tenantId, `mixed-${suffix}-${index}`, `MIXED-${suffix}-${index}`),
          { insert: true, replaceItems: true }
        ));
      });
      return { completed: count };
    }
    if (type === 'mixed') {
      const histogram = emptyHistogram();
      const errors = {};
      let completed = 0;
      let outboxProcessed = 0;
      const deadline = Date.now() + command.durationMs;
      let draining = false;
      const drainTimer = setInterval(async () => {
        if (draining) return;
        draining = true;
        try {
          const result = await drainOutbox(async () => {}, 100, { tenantId });
          outboxProcessed += result.processed;
        } catch (error) {
          errors[`OUTBOX:${error.code || error.message}`] = (errors[`OUTBOX:${error.code || error.message}`] || 0) + 1;
        } finally {
          draining = false;
        }
      }, 1000);

      await runMany(count, async (localIndex) => {
        const index = offset + localIndex;
        const requestId = `mixed-${suffix}-${index}`;
        let version = 1;
        let nextStatus = 'reviewing';
        let iteration = 0;
        let jobVersion;
        let fileVersion;
        while (Date.now() < deadline) {
          const startedAt = performance.now();
          try {
            const result = await transitionInvoiceRequest({
              tenantId,
              requestId,
              toStatus: nextStatus,
              expectedVersion: version,
              actor: { accountId: `worker-${workerIndex}`, role: 'stress' },
              reason: 'mixed pressure transition'
            });
            version = result.request.version;
            nextStatus = nextStatus === 'reviewing' ? 'ready_to_issue' : 'reviewing';
            iteration += 1;

            if (iteration % 10 === 0) {
              await executeIdempotent({
                tenantId,
                scope: 'stress_callback',
                key: `stress-callback-${suffix}-${index}-${iteration}`,
                request: { requestId, iteration }
              }, async (client) => ({
                statusCode: 200,
                body: { requestId, iteration },
                resourceId: requestId
              }));
            }
            if (iteration % 20 === 0) {
              await withPostgresTransaction(async (client) => {
                const job = {
                  id: `mixed-job-${suffix}-${index}`,
                  tenantId,
                  accountId: 'hot-stress-account',
                  invoiceRequestId: requestId,
                  status: nextStatus === 'reviewing' ? 'approved' : 'vm_assigned',
                  idempotencyKey: `mixed-job-key-${suffix}-${index}`,
                  leaseExpiresAt: new Date(Date.now() + 60000).toISOString(),
                  createdAt: now(),
                  updatedAt: now()
                };
                await saveAutomationJob(client, job, { expectedVersion: jobVersion });
                jobVersion = job.version;
              });
            }
            if (iteration % 30 === 0) {
              await withPostgresTransaction(async (client) => {
                const file = {
                  id: `mixed-file-${suffix}-${index}`,
                  tenantId,
                  accountId: 'hot-stress-account',
                  invoiceRequestId: requestId,
                  status: 'clean',
                  role: 'formal_invoice_pdf',
                  objectKey: `stress/${suffix}/${index}.pdf`,
                  sha256: crypto.createHash('sha256').update(`${suffix}:${index}:${iteration}`).digest('hex'),
                  createdAt: now(),
                  updatedAt: now()
                };
                await saveInvoiceFile(client, file, { expectedVersion: fileVersion });
                fileVersion = file.version;
              });
            }
            completed += 1;
          } catch (error) {
            const code = error.code || error.message || 'ERROR';
            errors[code] = (errors[code] || 0) + 1;
          } finally {
            observe(histogram, performance.now() - startedAt);
          }
        }
      });
      clearInterval(drainTimer);
      while (draining) await new Promise((resolve) => setTimeout(resolve, 10));
      return { histogram, completed, errors, outboxProcessed };
    }
    if (type === 'shutdown') {
      await closePostgresStore();
      return { shutdown: true };
    }
    throw new Error(`Unsupported worker command: ${type}`);
  }

  process.on('message', async (message) => {
    try {
      const result = await execute(message);
      process.send({ id: message.id, ok: true, result });
      if (message.type === 'shutdown') process.exit(0);
    } catch (error) {
      process.send({
        id: message.id,
        ok: false,
        error: { message: error.message, code: error.code, stack: error.stack }
      });
    }
  });
  process.send({ ready: true });
}

function startWorker(index) {
  const child = fork(path.resolve(__filename), ['--worker'], {
    env: {
      ...process.env,
      STORAGE_BACKEND: 'postgres',
      HOT_STORE_MODE: 'direct',
      POSTGRES_POOL_MAX: process.env.POSTGRES_POOL_MAX || '10'
    },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc']
  });
  let sequence = 0;
  const pending = new Map();
  child.on('message', (message) => {
    if (message.ready) {
      child.readyResolve();
      return;
    }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.ok) entry.resolve(message.result);
    else entry.reject(Object.assign(new Error(message.error.message), message.error));
  });
  child.ready = new Promise((resolve) => { child.readyResolve = resolve; });
  child.call = (payload) => new Promise((resolve, reject) => {
    const id = `${index}:${sequence += 1}`;
    pending.set(id, { resolve, reject });
    child.send({ ...payload, id, workerIndex: index });
  });
  return child;
}

function partitions(total, workers) {
  let offset = 0;
  return workers.map((_, index) => {
    const count = Math.floor(total / workers.length) + (index < total % workers.length ? 1 : 0);
    const result = { count, offset };
    offset += count;
    return result;
  });
}

async function coordinatorMain() {
  const durationMs = parseDuration();
  const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 16);
  const tenantId = `hot-stress-${suffix}`;
  const {
    closePostgresStore,
    ensurePostgresSchema,
    getPool,
    withPostgresTransaction
  } = require('../src/db/postgres-store');
  const {
    saveAutomationJob,
    saveInvoiceRequest
  } = require('../src/repositories/postgres-hot-repository');

  await ensurePostgresSchema();
  await cleanup(getPool(), tenantId);
  const workers = Array.from({ length: 4 }, (_, index) => startWorker(index));
  await Promise.all(workers.map((worker) => worker.ready));
  const fifty = partitions(50, workers);

  try {
    const distinct = await Promise.all(workers.map((worker, index) => worker.call({
      type: 'distinct',
      tenantId,
      suffix,
      ...fifty[index]
    })));
    assert.equal(distinct.reduce((sum, result) => sum + result.completed, 0), 50);
    const persisted = await getPool().query(
      'SELECT COUNT(*)::int AS count FROM invoice_requests WHERE tenant_id=$1 AND entity_key LIKE $2',
      [tenantId, `distinct-${suffix}-%`]
    );
    assert.equal(persisted.rows[0].count, 50);

    const idempotency = await Promise.all(workers.map((worker, index) => worker.call({
      type: 'idempotency',
      tenantId,
      suffix,
      ...fifty[index]
    })));
    assert.equal(idempotency.reduce((sum, result) => sum + result.original, 0), 1);
    assert.equal(idempotency.reduce((sum, result) => sum + result.replayed, 0), 49);
    const sideEffects = await getPool().query(
      "SELECT COUNT(*)::int AS count FROM audit_events WHERE tenant_id=$1 AND payload->>'action'='stress_same_key_side_effect'",
      [tenantId]
    );
    assert.equal(sideEffects.rows[0].count, 1);

    await withPostgresTransaction((client) => saveInvoiceRequest(
      client,
      requestFixture(tenantId, `race-${suffix}`, `RACE-${suffix}`),
      { insert: true, replaceItems: true }
    ));
    const versions = await Promise.all(workers.map((worker, index) => worker.call({
      type: 'version',
      tenantId,
      suffix,
      ...fifty[index]
    })));
    assert.equal(versions.reduce((sum, result) => sum + result.succeeded, 0), 1);
    assert.equal(versions.reduce((sum, result) => sum + result.conflicts, 0), 49);
    assert.deepEqual(versions.flatMap((result) => result.errors), []);

    await withPostgresTransaction(async (client) => {
      for (let index = 0; index < 50; index += 1) {
        await saveAutomationJob(client, {
          id: `claim-${suffix}-${index}`,
          tenantId,
          accountId: 'hot-stress-account',
          invoiceRequestId: `distinct-${suffix}-${index}`,
          status: 'approved',
          idempotencyKey: `claim-key-${suffix}-${index}`,
          createdAt: now(),
          updatedAt: now()
        });
      }
    });
    const claims = await Promise.all(workers.map((worker) => worker.call({
      type: 'claim',
      tenantId,
      suffix
    })));
    assert.equal(new Set(claims.flatMap((result) => result.ids)).size, 50);

    await Promise.all(workers.map((worker, index) => worker.call({
      type: 'prepareMixed',
      tenantId,
      suffix,
      ...fifty[index]
    })));
    console.log(JSON.stringify({
      phase: 'mixed-start',
      processes: 4,
      concurrency: 50,
      durationMs,
      poolMaxPerProcess: Number(process.env.POSTGRES_POOL_MAX || 10)
    }));
    const mixed = await Promise.all(workers.map((worker, index) => worker.call({
      type: 'mixed',
      tenantId,
      suffix,
      durationMs,
      ...fifty[index]
    })));
    const histogram = mergeHistograms(mixed.map((result) => result.histogram));
    const errors = {};
    mixed.forEach((result) => {
      Object.entries(result.errors).forEach(([code, count]) => {
        errors[code] = (errors[code] || 0) + count;
      });
    });
    const summary = {
      processes: 4,
      concurrency: 50,
      durationMs,
      completed: mixed.reduce((sum, result) => sum + result.completed, 0),
      p95Ms: percentile(histogram, 0.95),
      p99Ms: percentile(histogram, 0.99),
      outboxProcessed: mixed.reduce((sum, result) => sum + result.outboxProcessed, 0),
      errors
    };
    assert.deepEqual(errors, {});
    assert.ok(Number(summary.p95Ms) < 1000, `P95 ${summary.p95Ms}ms exceeds 1s`);
    assert.ok(Number(summary.p99Ms) < 2000, `P99 ${summary.p99Ms}ms exceeds 2s`);
    const finalRows = await getPool().query(`
      SELECT
        COUNT(*) FILTER (WHERE entity_key LIKE $2)::int AS request_count,
        COUNT(*) FILTER (WHERE entity_key LIKE $3)::int AS distinct_count
      FROM invoice_requests
      WHERE tenant_id=$1
    `, [tenantId, `mixed-${suffix}-%`, `distinct-${suffix}-%`]);
    assert.equal(finalRows.rows[0].request_count, 50);
    assert.equal(finalRows.rows[0].distinct_count, 50);
    console.log(JSON.stringify({ phase: 'mixed-complete', ...summary }));
  } finally {
    await Promise.allSettled(workers.map((worker) => worker.call({ type: 'shutdown' })));
    await Promise.allSettled(workers.map((worker) => new Promise((resolve) => {
      if (worker.exitCode != null) resolve();
      else worker.once('exit', resolve);
    })));
    await cleanup(getPool(), tenantId);
    await closePostgresStore();
  }
}

if (process.argv.includes('--worker')) {
  workerMain().catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  coordinatorMain().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
