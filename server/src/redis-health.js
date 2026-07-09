const fs = require('node:fs');
const { createClient } = require('redis');
const config = require('./config');

const clients = new Map();

function parseRedisUrl(redisUrl) {
  try {
    const url = new URL(redisUrl);
    if (!['redis:', 'rediss:'].includes(url.protocol)) throw new Error('REDIS_URL 必须使用 redis:// 或 rediss://');
    return {
      host: url.hostname,
      port: Number(url.port || 6379),
      username: decodeURIComponent(url.username || ''),
      password: decodeURIComponent(url.password || ''),
      tls: url.protocol === 'rediss:'
    };
  } catch (error) {
    const wrapped = new Error(`REDIS_URL 格式不正确：${error.message}`);
    wrapped.code = 'REDIS_URL_INVALID';
    wrapped.statusCode = 503;
    throw wrapped;
  }
}

function timeout(promise, timeoutMs) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('Redis 命令超时'), { code: 'REDIS_TIMEOUT' })), timeoutMs);
      timer.unref?.();
    })
  ]).finally(() => clearTimeout(timer));
}

function getRedisClient(options = {}) {
  const redisUrl = options.redisUrl || config.redisUrl;
  if (!redisUrl) throw Object.assign(new Error('REDIS_URL 未配置'), { code: 'REDIS_NOT_CONFIGURED' });
  const caFile = options.caFile || config.redisCaFile || '';
  const cacheKey = `${redisUrl}\n${caFile}`;
  if (clients.has(cacheKey)) return clients.get(cacheKey);
  const target = parseRedisUrl(redisUrl);
  const socket = {
    connectTimeout: Number(options.timeoutMs || 3000),
    reconnectStrategy(retries) {
      return Math.min(100 + (retries * 100), 2000);
    }
  };
  if (target.tls) {
    socket.tls = true;
    socket.servername = target.host;
    socket.rejectUnauthorized = options.rejectUnauthorized !== false;
    if (caFile) socket.ca = fs.readFileSync(caFile, 'utf8');
  }
  const client = createClient({
    url: redisUrl,
    socket,
    disableClientInfo: true,
    disableOfflineQueue: true
  });
  client.on('error', () => {});
  clients.set(cacheKey, client);
  return client;
}

async function redisCommand(parts, options = {}) {
  const client = getRedisClient(options);
  const timeoutMs = Number(options.timeoutMs || 3000);
  try {
    if (!client.isOpen) await timeout(client.connect(), timeoutMs);
    return await timeout(client.sendCommand(parts.map(String)), timeoutMs);
  } catch (error) {
    error.code = error.code || 'REDIS_UNAVAILABLE';
    throw error;
  }
}

async function closeRedisClients() {
  const pending = [];
  for (const client of clients.values()) {
    if (client.isOpen) pending.push(Promise.resolve().then(() => client.destroy()).catch(() => {}));
  }
  clients.clear();
  await Promise.all(pending);
}

async function checkRedis(options = {}) {
  const redisUrl = options.redisUrl || config.redisUrl;
  if (!redisUrl) return { configured: false, ok: false, code: 'REDIS_NOT_CONFIGURED', message: 'REDIS_URL 未配置' };
  try {
    const target = parseRedisUrl(redisUrl);
    const reply = await redisCommand(['PING'], options);
    const caConfigured = Boolean(options.caFile || config.redisCaFile);
    const secure = config.nodeEnv !== 'production' || (target.tls && caConfigured);
    return {
      configured: true,
      ok: reply === 'PONG' && secure,
      code: reply !== 'PONG' ? 'REDIS_BAD_RESPONSE' : secure ? 'REDIS_OK' : 'REDIS_TLS_REQUIRED',
      message: reply !== 'PONG' ? `Redis 响应异常：${reply}` : secure ? 'Redis TLS PING 正常' : '生产 Redis 未启用 TLS 或未配置 CA',
      host: target.host,
      port: target.port,
      tls: target.tls,
      caConfigured
    };
  } catch (error) {
    return { configured: true, ok: false, code: error.code || 'REDIS_UNAVAILABLE', message: error.message };
  }
}

module.exports = {
  checkRedis,
  closeRedisClients,
  getRedisClient,
  parseRedisUrl,
  redisCommand
};
