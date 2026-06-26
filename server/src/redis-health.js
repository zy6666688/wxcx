const net = require('node:net');
const config = require('./config');

function parseRedisUrl(redisUrl) {
  try {
    const url = new URL(redisUrl);
    if (!['redis:', 'rediss:'].includes(url.protocol)) {
      throw new Error('REDIS_URL 必须使用 redis:// 或 rediss://');
    }
    return {
      host: url.hostname,
      port: Number(url.port || 6379),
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

function encodeRedisCommand(parts) {
  return `*${parts.length}\r\n${parts.map((part) => {
    const value = String(part);
    return `$${Buffer.byteLength(value)}\r\n${value}\r\n`;
  }).join('')}`;
}

function checkRedis(options = {}) {
  const redisUrl = options.redisUrl || config.redisUrl;
  const timeoutMs = Number(options.timeoutMs || 2000);
  if (!redisUrl) {
    return Promise.resolve({
      configured: false,
      ok: false,
      code: 'REDIS_NOT_CONFIGURED',
      message: 'REDIS_URL 未配置'
    });
  }

  const target = parseRedisUrl(redisUrl);
  if (target.tls) {
    return Promise.resolve({
      configured: true,
      ok: false,
      code: 'REDIS_TLS_NOT_SUPPORTED',
      message: '当前内置 Redis 检查暂不支持 rediss://，请使用 redis:// 或外部监控验证 TLS Redis'
    });
  }

  return new Promise((resolve) => {
    const socket = net.createConnection({ host: target.host, port: target.port });
    let settled = false;
    let buffer = '';

    function finish(result) {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    }

    socket.setTimeout(timeoutMs);
    socket.on('connect', () => {
      if (target.password) {
        socket.write(encodeRedisCommand(['AUTH', target.password]));
      }
      socket.write(encodeRedisCommand(['PING']));
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (buffer.includes('+PONG')) {
        finish({
          configured: true,
          ok: true,
          code: 'REDIS_OK',
          message: 'Redis PING 正常',
          host: target.host,
          port: target.port
        });
      } else if (buffer.includes('-ERR') || buffer.includes('-NOAUTH') || buffer.includes('-WRONGPASS')) {
        finish({
          configured: true,
          ok: false,
          code: 'REDIS_AUTH_FAILED',
          message: buffer.split('\r\n')[0].replace(/^-/, '') || 'Redis 认证失败',
          host: target.host,
          port: target.port
        });
      }
    });
    socket.on('timeout', () => finish({
      configured: true,
      ok: false,
      code: 'REDIS_TIMEOUT',
      message: 'Redis 连接超时',
      host: target.host,
      port: target.port
    }));
    socket.on('error', (error) => finish({
      configured: true,
      ok: false,
      code: 'REDIS_UNAVAILABLE',
      message: error.message,
      host: target.host,
      port: target.port
    }));
  });
}

module.exports = {
  checkRedis,
  parseRedisUrl
};
