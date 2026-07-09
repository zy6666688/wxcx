const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { fork } = require('node:child_process');

const helperPath = path.join(__dirname, 'helpers', 'issuance-events-process.js');
const tenantId = `event-test-${crypto.randomUUID()}`;
const eventId = crypto.randomUUID();
const children = [];

function launch(role) {
  const child = fork(helperPath, [role], {
    env: {
      ...process.env,
      HOT_STORE_MODE: 'legacy',
      EVENT_TEST_TENANT_ID: tenantId
    },
    silent: true
  });
  children.push(child);
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  return child;
}

function waitForMessage(child, predicate, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for child message after ${timeoutMs}ms`));
    }, timeoutMs);
    const onMessage = (message) => {
      if (message?.type === 'error') {
        cleanup();
        reject(new Error(message.stack || message.message));
        return;
      }
      if (!predicate(message)) return;
      cleanup();
      resolve(message);
    };
    const onExit = (code) => {
      cleanup();
      reject(new Error(`Child exited before expected message (code ${code})`));
    };
    function cleanup() {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
    }
    child.on('message', onMessage);
    child.on('exit', onExit);
  });
}

async function closeChildren() {
  await Promise.all(children.map((child) => new Promise((resolve) => {
    if (child.exitCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.send({ type: 'close' });
  })));
}

async function run() {
  assert.ok(process.env.REDIS_URL, 'REDIS_URL is required for this integration test');
  const subscriber = launch('subscriber');
  const publisher = launch('publisher');
  await Promise.all([
    waitForMessage(subscriber, (message) => message?.type === 'ready'),
    waitForMessage(publisher, (message) => message?.type === 'ready')
  ]);

  const eventPromise = waitForMessage(
    subscriber,
    (message) => message?.type === 'event' && message.data?.eventId === eventId
  );
  publisher.send({
    type: 'publish',
    event: 'invoice-request',
    data: {
      eventId,
      tenantId,
      aggregateType: 'invoice-request',
      aggregateId: 'cross-instance-request',
      action: 'integration-test'
    }
  });
  const received = await eventPromise;
  assert.equal(received.event, 'invoice-request');
  assert.equal(received.data.tenantId, tenantId);
  assert.equal(received.data.aggregateId, 'cross-instance-request');
  assert.deepEqual(
    Object.keys(received.data).sort(),
    [
      'action',
      'aggregateId',
      'aggregateType',
      'eventId',
      'occurredAt',
      'tenantId',
      'topic'
    ].sort(),
    'SSE payload must stay minimal and contain no invoice data'
  );
  console.log('issuance events multi-instance integration test passed');
}

run()
  .finally(closeChildren)
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
