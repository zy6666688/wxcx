const { EventEmitter } = require('node:events');
const {
  closeIssuanceEvents,
  initializeIssuanceEvents,
  publish,
  subscribe
} = require('../../src/issuance-events');

const role = process.argv[2];

async function start() {
  await initializeIssuanceEvents();
  if (role === 'subscriber') {
    const response = new EventEmitter();
    response.write = (chunk) => {
      const match = String(chunk).match(/^event: ([^\n]+)\ndata: (.+)\n\n$/);
      if (!match) return;
      process.send?.({
        type: 'event',
        event: match[1],
        data: JSON.parse(match[2])
      });
    };
    subscribe(response, {
      tenantId: process.env.EVENT_TEST_TENANT_ID,
      allTenants: false
    });
  }
  process.send?.({ type: 'ready', role });
}

process.on('message', (message) => {
  if (message?.type === 'publish') {
    publish(message.event, message.data);
  }
  if (message?.type === 'close') {
    closeIssuanceEvents()
      .finally(() => process.exit(0));
  }
});

start().catch((error) => {
  process.send?.({
    type: 'error',
    message: error.message,
    stack: error.stack
  });
  process.exit(1);
});
