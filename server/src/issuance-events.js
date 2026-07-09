const crypto = require('node:crypto');
const config = require('./config');
const { getRedisClient } = require('./redis-health');
const {
  directModeEnabled,
  drainOutbox,
  outboxStats
} = require('./repositories/postgres-hot-repository');

const CHANNEL = 'invoice.events.v1';
const instanceId = crypto.randomUUID();
const listeners = new Map();
let publisher;
let subscriber;
let heartbeatTimer;
let outboxTimer;
let initialized = false;

function tenantIdFrom(data) {
  return data?.tenantId || ['request', 'job', 'message', 'vm', 'file']
    .map((key) => data?.[key]?.tenantId)
    .find(Boolean) || '';
}

function normalize(event, data = {}) {
  const aggregate = data.request || data.job || data.message || data.vm || data.file || {};
  return {
    eventId: data.eventId || crypto.randomUUID(),
    topic: event,
    tenantId: tenantIdFrom(data),
    aggregateType: data.aggregateType || event,
    aggregateId: String(data.aggregateId || aggregate.id || ''),
    action: String(data.action || data.payload?.action || ''),
    occurredAt: data.occurredAt || new Date().toISOString()
  };
}

function dispatch(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  listeners.forEach((identity, response) => {
    if (!identity?.allTenants && (!data.tenantId || data.tenantId !== identity?.tenantId)) return;
    try {
      response.write(payload);
    } catch {
      listeners.delete(response);
    }
  });
}

function publish(event, data) {
  const normalized = normalize(event, data);
  dispatch(event, normalized);
  if (publisher?.isReady) {
    publisher.publish(CHANNEL, JSON.stringify({
      source: instanceId,
      event,
      data: normalized
    })).catch(() => {});
  }
  return normalized;
}

function subscribe(response, identity) {
  listeners.set(response, identity);
  response.on('close', () => listeners.delete(response));
}

async function publishOutboxEvent(outboxEvent) {
  const event = outboxEvent.topic === 'invoice-request.changed.v1'
    ? 'invoice-request'
    : outboxEvent.topic;
  const data = normalize(event, {
    eventId: outboxEvent.id,
    tenantId: outboxEvent.tenantId,
    aggregateType: outboxEvent.aggregateType,
    aggregateId: outboxEvent.aggregateId,
    action: outboxEvent.payload?.action,
    occurredAt: outboxEvent.createdAt
  });
  if (publisher?.isReady) {
    await publisher.publish(CHANNEL, JSON.stringify({ source: instanceId, event, data }));
    return;
  }
  if (config.redisUrl) {
    throw Object.assign(new Error('Redis publisher is unavailable; keep the Outbox event pending'), {
      code: 'REDIS_PUBLISH_UNAVAILABLE'
    });
  }
  dispatch(event, data);
}

async function initializeIssuanceEvents() {
  if (initialized) return;
  initialized = true;
  if (config.redisUrl) {
    const base = getRedisClient();
    publisher = base.duplicate();
    subscriber = base.duplicate();
    publisher.on('error', () => {});
    subscriber.on('error', () => {});
    await Promise.all([publisher.connect(), subscriber.connect()]);
    await subscriber.subscribe(CHANNEL, (raw) => {
      try {
        const message = JSON.parse(raw);
        if (message.source !== instanceId) dispatch(message.event, message.data);
      } catch {}
    });
  }
  heartbeatTimer = setInterval(() => {
    listeners.forEach((_identity, response) => {
      try {
        response.write(': heartbeat\n\n');
      } catch {
        listeners.delete(response);
      }
    });
  }, 15000);
  heartbeatTimer.unref?.();

  if (directModeEnabled()) {
    outboxTimer = setInterval(() => {
      drainOutbox(publishOutboxEvent).catch(() => {});
    }, 1000);
    outboxTimer.unref?.();
  }
}

async function closeIssuanceEvents() {
  clearInterval(heartbeatTimer);
  clearInterval(outboxTimer);
  listeners.clear();
  await Promise.all([
    publisher?.isOpen ? publisher.destroy() : null,
    subscriber?.isOpen ? subscriber.destroy() : null
  ].filter(Boolean));
  publisher = null;
  subscriber = null;
  initialized = false;
}

function eventStats() {
  return {
    sseClients: listeners.size,
    redisConnected: Boolean(publisher?.isReady && subscriber?.isReady)
  };
}

module.exports = {
  closeIssuanceEvents,
  eventStats,
  initializeIssuanceEvents,
  outboxStats,
  publish,
  publishOutboxEvent,
  subscribe
};
