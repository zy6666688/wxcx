'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-runtime-redis-${Date.now()}`);
const values = new Map();

function parseCommands(buffer) {
  const commands = [];
  let offset = 0;
  while (buffer[offset] === '*') {
    const countEnd = buffer.indexOf('\r\n', offset);
    if (countEnd < 0) break;
    const count = Number(buffer.slice(offset + 1, countEnd));
    const parts = [];
    offset = countEnd + 2;
    for (let index = 0; index < count; index += 1) {
      const lengthEnd = buffer.indexOf('\r\n', offset);
      if (lengthEnd < 0) return commands;
      const length = Number(buffer.slice(offset + 1, lengthEnd));
      const start = lengthEnd + 2;
      parts.push(buffer.slice(start, start + length));
      offset = start + length + 2;
    }
    commands.push(parts);
  }
  return commands;
}

async function run() {
  const sockets = new Set();
  const redis = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', (chunk) => {
      for (const parts of parseCommands(chunk.toString('utf8'))) {
        const command = String(parts[0] || '').toUpperCase();
        if (command === 'CLIENT') socket.write('+OK\r\n');
        else if (command === 'PING') socket.write('+PONG\r\n');
        else if (command === 'SET') { values.set(parts[1], parts[2]); socket.write('+OK\r\n'); }
        else if (command === 'GET') {
          const value = values.get(parts[1]);
          socket.write(value == null ? '$-1\r\n' : `$${Buffer.byteLength(value)}\r\n${value}\r\n`);
        } else socket.write('-ERR unsupported\r\n');
      }
    });
  });
  await new Promise((resolve) => redis.listen(0, '127.0.0.1', resolve));
  process.env.NODE_ENV = 'production';
  process.env.REDIS_URL = `redis://127.0.0.1:${redis.address().port}/0`;
  process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
  process.env.STORAGE_BACKEND = 'json';
  process.env.RPA_MODE = 'real_submit';
  process.env.REAL_TAX_SUBMIT_ENABLED = '1';
  const { assertAutomationRuntimeAvailable, assertRealSubmitEnabled, getAutomationRuntime, setAutomationRuntime } = require('../src/automation-runtime-service');
  const identity = { allTenants: true, accountId: 'ops', displayName: '运维员' };
  await setAutomationRuntime(identity, { scope: 'global', paused: true, reason: '演练暂停' });
  assert.equal((await getAutomationRuntime({ tenantId: 'tenant-a' })).global.paused, true);
  await assert.rejects(() => assertAutomationRuntimeAvailable('tenant-a'), (error) => error.code === 'AUTOMATION_RUNTIME_PAUSED');
  await setAutomationRuntime(identity, { scope: 'global', paused: false, reason: '演练恢复' });
  await assertAutomationRuntimeAvailable('tenant-a');
  await assert.rejects(() => assertRealSubmitEnabled('tenant-a'), (error) => error.code === 'TENANT_REAL_SUBMIT_DISABLED');
  await setAutomationRuntime(identity, { scope: 'tenant', tenantId: 'tenant-a', realSubmitEnabled: true, reason: '授权真实提交' });
  assert.equal((await assertRealSubmitEnabled('tenant-a')).tenant.realSubmitEnabled, true);
  redis.close();
  sockets.forEach((socket) => socket.destroy());
  await assert.rejects(() => assertAutomationRuntimeAvailable('tenant-a'), (error) => error.code === 'AUTOMATION_RUNTIME_UNAVAILABLE');
  const { closeRedisClients } = require('../src/redis-health');
  await closeRedisClients();
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
  console.log('Redis 自动化暂停测试通过：跨请求状态一致，Redis 故障时 fail closed。');
}

run().catch(async (error) => {
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
  console.error(error);
  process.exitCode = 1;
});
