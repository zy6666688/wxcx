const config = require('./config');
const { validateRuntimeConfig } = require('./runtime-config');
const { getStorageHealth, verifyStorage } = require('./db/storage-admin');
const { checkRedis } = require('./redis-health');

function pass(name, message, detail = {}) {
  return { name, status: 'pass', message, ...detail };
}

function warn(name, message, detail = {}) {
  return { name, status: 'warn', message, ...detail };
}

function fail(name, message, detail = {}) {
  return { name, status: 'fail', message, ...detail };
}

function required(strict, name, condition, message, detail = {}) {
  if (condition) return pass(name, message, detail);
  return strict ? fail(name, message, detail) : warn(name, message, detail);
}

async function capture(name, fn) {
  try {
    return await fn();
  } catch (error) {
    return {
      ok: false,
      code: error.code || 'CHECK_FAILED',
      message: error.message,
      name
    };
  }
}

async function getProductionReadiness(options = {}) {
  const strict = Boolean(options.strict || config.nodeEnv === 'production');
  const runtime = validateRuntimeConfig();
  const checks = [];

  checks.push(runtime.ok
    ? pass('runtime_config', '运行配置基础检查通过')
    : fail('runtime_config', '运行配置存在阻断错误', { errors: runtime.errors }));
  checks.push(required(strict, 'node_env', config.nodeEnv === 'production', '生产环境要求 NODE_ENV=production', {
    current: config.nodeEnv
  }));
  checks.push(required(strict, 'auth_mode', config.authMode === 'wechat', '生产环境要求 AUTH_MODE=wechat', {
    current: config.authMode
  }));
  checks.push(required(strict, 'payment_mode', config.paymentMode === 'wechat', '生产环境要求 PAYMENT_MODE=wechat', {
    current: config.paymentMode
  }));
  checks.push(required(strict, 'issuer_mode', config.issuerMode !== 'mock', '生产环境禁止 ISSUER_MODE=mock', {
    current: config.issuerMode
  }));
  checks.push(required(strict, 'storage_backend', config.storageBackend === 'postgres', '生产环境要求 STORAGE_BACKEND=postgres', {
    current: config.storageBackend
  }));
  checks.push(required(strict, 'file_storage', config.fileStorageProvider === 's3', '生产环境要求 FILE_STORAGE_PROVIDER=s3', {
    current: config.fileStorageProvider
  }));
  checks.push(required(strict, 'file_scan', config.fileScanMode === 'required' && Boolean(config.clamAvUrl), '生产环境要求 FILE_SCAN_MODE=required 且配置 CLAMAV_URL', {
    mode: config.fileScanMode,
    configured: Boolean(config.clamAvUrl)
  }));
  checks.push(required(strict, 'admin_key', !process.env.ADMIN_KEY, '生产环境禁止配置 ADMIN_KEY 后门', {
    configured: Boolean(process.env.ADMIN_KEY)
  }));

  const storageHealth = await capture('storage_health', getStorageHealth);
  checks.push(storageHealth.ok === false
    ? fail('storage_health', storageHealth.message || '存储健康检查失败', { detail: storageHealth })
    : pass('storage_health', '存储健康检查可访问', { detail: storageHealth }));

  const dataIntegrity = await capture('data_integrity', verifyStorage);
  checks.push(dataIntegrity.ok
    ? pass('data_integrity', '数据完整性检查通过', { detail: dataIntegrity })
    : fail('data_integrity', dataIntegrity.message || '数据完整性检查失败', { detail: dataIntegrity }));

  const redis = await checkRedis();
  checks.push(redis.ok
    ? pass('redis', 'Redis 连接正常', { detail: redis })
    : required(strict, 'redis', false, redis.message || 'Redis 未就绪', { detail: redis }));

  const failed = checks.filter((check) => check.status === 'fail');
  const warnings = checks.filter((check) => check.status === 'warn');
  return {
    ok: failed.length === 0,
    productionReady: strict && failed.length === 0 && warnings.length === 0,
    strict,
    generatedAt: new Date().toISOString(),
    modes: runtime.modes,
    storage: runtime.storage,
    checks,
    errors: failed.map((check) => `${check.name}: ${check.message}`),
    warnings: warnings.map((check) => `${check.name}: ${check.message}`)
  };
}

module.exports = {
  getProductionReadiness
};
