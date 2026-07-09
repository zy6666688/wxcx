const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { validateRuntimeConfig } = require('../runtime-config');
const { verifyStorage, getStorageHealth } = require('../db/storage-admin');

function localIpv4Addresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((item) => item && item.family === 'IPv4' && !item.internal)
    .map((item) => item.address)
    .sort((left, right) => ipPriority(left) - ipPriority(right) || left.localeCompare(right));
}

function ipPriority(ip) {
  if (/^192\.168\./.test(ip)) return 0;
  if (/^10\./.test(ip)) return 1;
  const match172 = /^172\.(\d+)\./.exec(ip);
  if (match172) {
    const second = Number(match172[1]);
    if (second >= 16 && second <= 31) return 2;
  }
  if (/^169\.254\./.test(ip)) return 50;
  if (/^198\.1[89]\./.test(ip)) return 60;
  return 20;
}

function exists(target) {
  return fs.existsSync(path.resolve(target));
}

async function main() {
  const runtime = validateRuntimeConfig();
  const storageHealth = await getStorageHealth().catch((error) => ({
    ok: false,
    error: error.message
  }));
  const dataIntegrity = await verifyStorage().catch((error) => ({
    ok: false,
    error: error.message
  }));
  const lanIps = localIpv4Addresses();
  const apiUrls = lanIps.map((ip) => `http://${ip}:${config.port}`);

  const report = {
    ok: runtime.ok && storageHealth.ok !== false && dataIntegrity.ok !== false,
    mode: 'local-network',
    host: config.host,
    port: config.port,
    apiUrls,
    recommendedMiniProgramBaseUrl: apiUrls[0] || `http://127.0.0.1:${config.port}`,
    storage: {
      backend: config.storageBackend,
      ...(config.storageBackend === 'sqlite' ? {
        sqliteFile: config.sqliteFile,
        sqliteExists: exists(config.sqliteFile)
      } : {
        databaseConfigured: Boolean(config.databaseUrl),
        redisConfigured: Boolean(config.redisUrl)
      }),
      fileStorageProvider: config.fileStorageProvider,
      ...(config.fileStorageProvider === 'local' ? {
        localStorageDir: config.localStorageDir,
        localStorageExists: exists(config.localStorageDir)
      } : {
        objectStorageConfigured: Boolean(config.s3Endpoint && config.s3Bucket)
      })
    },
    runtime: {
      ok: runtime.ok,
      errors: runtime.errors,
      warnings: runtime.warnings
    },
    storageHealth,
    dataIntegrity,
    notes: [
      '微信开发者工具或真机调试需关闭合法域名校验。',
      config.storageBackend === 'sqlite'
        ? '本地网络试点只允许单个后端进程写入同一个 SQLite。'
        : '当前使用 PostgreSQL，可进行多进程并发写入验证。',
      '对外公网、体验版、正式版小程序仍需 HTTPS 合法域名。'
    ]
  };

  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = {
  ipPriority,
  localIpv4Addresses
};
