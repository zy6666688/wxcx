const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const serverRoot = path.join(root, 'server');
const prodCheckPath = path.join(serverRoot, 'src', 'ops', 'prod-check.js');
const temporaryDirectory = path.join(os.tmpdir(), `invoice-production-readiness-${Date.now()}`);

function runNode(script, env = {}) {
  return spawnSync(process.execPath, [script], {
    cwd: serverRoot,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      ...env
    }
  });
}

async function withRedisStub(handler) {
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (text.includes('PING')) socket.write('+PONG\r\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await handler(server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function run() {
  const local = runNode(prodCheckPath, {
    STORAGE_BACKEND: 'sqlite',
    FILE_STORAGE_PROVIDER: 'local',
    SQLITE_DB_FILE: path.join(temporaryDirectory, 'readiness-local.sqlite'),
    LOCAL_STORAGE_DIR: path.join(temporaryDirectory, 'readiness-objects')
  });
  assert.equal(local.status, 0, local.stderr);
  const localReport = JSON.parse(local.stdout);
  assert.equal(localReport.ok, true);
  assert.equal(localReport.productionReady, false);

  const productionMissing = runNode(prodCheckPath, {
    NODE_ENV: 'production',
    AUTH_MODE: 'demo',
    PAYMENT_MODE: 'demo',
    ISSUER_MODE: 'mock',
    STORAGE_BACKEND: 'json',
    FILE_STORAGE_PROVIDER: 'local',
    ADMIN_KEY: 'must-not-exist'
  });
  assert.notEqual(productionMissing.status, 0);
  const productionReport = JSON.parse(productionMissing.stdout);
  assert.ok(productionReport.errors.some((message) => message.includes('runtime_config')));
  assert.ok(productionReport.errors.some((message) => message.includes('storage_backend')));
  assert.ok(productionReport.errors.some((message) => message.includes('admin_key')));

  await withRedisStub(async (port) => {
    const { checkRedis } = require('../src/redis-health');
    const redis = await checkRedis({ redisUrl: `redis://127.0.0.1:${port}` });
    assert.equal(redis.ok, true);
  });

  const s3Script = path.join(serverRoot, 'src', 'ops', 'test-s3.js');
  const s3Skipped = runNode(s3Script, { FILE_STORAGE_PROVIDER: 'local' });
  assert.equal(s3Skipped.status, 0);
  assert.equal(JSON.parse(s3Skipped.stdout).skipped, true);

  const postgresScript = path.join(serverRoot, 'src', 'ops', 'test-postgres.js');
  const postgresSkipped = runNode(postgresScript, { STORAGE_BACKEND: 'sqlite' });
  assert.equal(postgresSkipped.status, 0);
  assert.equal(JSON.parse(postgresSkipped.stdout).skipped, true);

  const logger = require('../src/structured-logger');
  const redacted = logger.redact({
    QCC_SECRET_KEY: 'abcdef123456',
    bankAccount: '32050123456789001234',
    normal: 'ok'
  });
  assert.equal(redacted.normal, 'ok');
  assert.notEqual(redacted.QCC_SECRET_KEY, 'abcdef123456');
  assert.notEqual(redacted.bankAccount, '32050123456789001234');

  [
    'src/ops/prod-check.js',
    'src/ops/test-postgres.js',
    'src/ops/test-s3.js',
    'src/ops/test-redis.js'
  ].forEach((relativePath) => {
    assert.equal(fs.existsSync(path.join(serverRoot, relativePath)), true);
  });

  console.log('生产化基础设施检查测试通过：readiness、Redis、脚本跳过逻辑和日志脱敏均正常。');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
