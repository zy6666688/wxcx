const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const config = require('../src/config');
const { publish, publishOutboxEvent, subscribe } = require('../src/issuance-events');
const { handleIssuerRequestRoute } = require('../src/routes/issuer-request-routes');

function createResponse() {
  const response = new EventEmitter();
  response.chunks = [];
  response.write = (chunk) => response.chunks.push(chunk);
  response.writeHead = () => {};
  return response;
}

async function run() {
  const tenantA = { tenantId: 'tenant-a', allTenants: false };
  const tenantB = { tenantId: 'tenant-b', allTenants: false };
  const platform = { allTenants: true };
  const responses = [createResponse(), createResponse(), createResponse()];

  subscribe(responses[0], tenantA);
  subscribe(responses[1], tenantB);
  subscribe(responses[2], platform);
  publish('invoice-request', { request: { id: 'request-a', tenantId: 'tenant-a' } });
  publish('automation-job', { job: { id: 'job-b', tenantId: 'tenant-b' } });
  publish('client-message', { message: { id: 'message-a', tenantId: 'tenant-a' } });
  publish('automation-vm', { vm: { id: 'vm-b', tenantId: 'tenant-b' } });
  publish('invoice-request', { request: { id: 'request-without-tenant' } });

  assert.match(responses[0].chunks.join(''), /request-a/);
  assert.match(responses[0].chunks.join(''), /message-a/);
  assert.doesNotMatch(responses[0].chunks.join(''), /job-b|vm-b|request-without-tenant/);
  assert.match(responses[1].chunks.join(''), /job-b/);
  assert.match(responses[1].chunks.join(''), /vm-b/);
  assert.doesNotMatch(responses[1].chunks.join(''), /request-a|message-a|request-without-tenant/);
  assert.match(responses[2].chunks.join(''), /request-a/);
  assert.match(responses[2].chunks.join(''), /job-b/);
  assert.match(responses[2].chunks.join(''), /message-a/);
  assert.match(responses[2].chunks.join(''), /vm-b/);
  assert.match(responses[2].chunks.join(''), /request-without-tenant/);

  const routeResponse = createResponse();
  let subscribedIdentity;
  await handleIssuerRequestRoute(
    { method: 'GET' },
    routeResponse,
    new URL('http://localhost/issuer/events'),
    {
      requireIssuer: async () => tenantA,
      publish,
      subscribe: (_response, identity) => { subscribedIdentity = identity; }
    }
  );
  assert.equal(subscribedIdentity, tenantA);

  const previousRedisUrl = config.redisUrl;
  config.redisUrl = 'redis://configured-but-disconnected.invalid';
  await assert.rejects(
    publishOutboxEvent({
      id: 'outbox-retry-test',
      tenantId: 'tenant-a',
      topic: 'invoice-request.changed.v1',
      aggregateType: 'invoice_request',
      aggregateId: 'request-a',
      payload: { action: 'updated' },
      createdAt: new Date().toISOString()
    }),
    (error) => error.code === 'REDIS_PUBLISH_UNAVAILABLE'
  );
  config.redisUrl = previousRedisUrl;

  responses.forEach((response) => response.emit('close'));
  console.log('SSE tenant isolation test passed.');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
