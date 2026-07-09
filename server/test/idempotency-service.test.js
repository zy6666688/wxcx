const assert = require('node:assert/strict');
const {
  acquireIdempotency,
  sha256,
  stableStringify
} = require('../src/repositories/postgres-hot-repository');

function completedClient(request) {
  return {
    async query(sql) {
      if (sql.includes('INSERT INTO idempotency_keys')) return { rowCount: 0, rows: [] };
      if (sql.includes('SELECT *')) {
        return {
          rows: [{
            entity_key: 'idem-1',
            request_hash: sha256(stableStringify(request)),
            execution_state: 'completed',
            response_status: 201,
            response_body: { request: { id: 'request-1' } },
            expires_at: new Date(Date.now() + 60000),
            lease_until: null
          }]
        };
      }
      throw new Error(`unexpected query: ${sql}`);
    }
  };
}

(async () => {
  const request = { amount: '100.00', buyer: 'A' };
  const replay = await acquireIdempotency(completedClient(request), {
    key: 'invoice-key-123',
    tenantId: 'tenant-1',
    scope: 'invoice_request_create',
    request
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.statusCode, 201);
  assert.equal(replay.body.request.id, 'request-1');

  await assert.rejects(
    acquireIdempotency(completedClient(request), {
      key: 'invoice-key-123',
      tenantId: 'tenant-1',
      scope: 'invoice_request_create',
      request: { ...request, amount: '200.00' }
    }),
    (error) => error.code === 'IDEMPOTENCY_KEY_REUSED'
  );
  console.log('idempotency service tests passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
