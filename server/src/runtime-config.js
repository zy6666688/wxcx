'use strict';

const fs = require('node:fs');
const config = require('./config');

const ALLOWED_MODES = {
  authMode: ['demo', 'wechat'],
  paymentMode: ['demo', 'wechat'],
  companyProvider: ['demo', 'qcc'],
  ocrProvider: ['demo', 'remote'],
  issuerMode: ['manual', 'mock', 'provider'],
  storageBackend: ['json', 'sqlite', 'postgres'],
  fileStorageProvider: ['local', 's3'],
  fileScanMode: ['disabled', 'warn', 'required']
};

function missing(names) {
  return names.filter((name) => !String(process.env[name] || '').trim());
}

function isLocalHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  } catch {
    return false;
  }
}

function validateRuntimeConfig() {
  const errors = [];
  const warnings = [];

  Object.entries(ALLOWED_MODES).forEach(([key, values]) => {
    if (!values.includes(config[key])) {
      errors.push(`${key} 仅支持：${values.join(', ')}`);
    }
  });

  if (config.authMode === 'wechat') {
    const fields = missing(['WECHAT_APP_ID', 'WECHAT_APP_SECRET']);
    if (fields.length) errors.push(`微信登录配置缺失：${fields.join(', ')}`);
  }

  if (config.companyProvider === 'qcc') {
    const fields = missing(['QCC_APP_KEY', 'QCC_SECRET_KEY']);
    if (fields.length) errors.push(`企查查配置缺失：${fields.join(', ')}`);
    if (!/^https:\/\//i.test(config.qccSearchUrl)) errors.push('QCC_SEARCH_URL 必须使用 HTTPS');
  }

  if (config.ocrProvider === 'remote') {
    const fields = missing(['OCR_ENDPOINT', 'OCR_API_KEY']);
    if (fields.length) errors.push(`远程 OCR 配置缺失：${fields.join(', ')}`);
    if (config.ocrEndpoint && !/^https:\/\//i.test(config.ocrEndpoint) && !isLocalHttpUrl(config.ocrEndpoint)) {
      errors.push('OCR_ENDPOINT 必须使用 HTTPS，localhost 本地代理除外');
    }
  }

  if (config.paymentMode === 'wechat') {
    const fields = missing([
      'WECHAT_APP_ID',
      'WECHAT_PAY_MCH_ID',
      'WECHAT_PAY_CERT_SERIAL',
      'WECHAT_PAY_PRIVATE_KEY_PATH',
      'WECHAT_PAY_API_V3_KEY',
      'WECHAT_PAY_PLATFORM_CERT_PATH',
      'WECHAT_PAY_PLATFORM_CERT_SERIAL',
      'WECHAT_PAY_NOTIFY_URL'
    ]);
    if (fields.length) errors.push(`微信支付配置缺失：${fields.join(', ')}`);
    if (config.wechatPayApiV3Key && Buffer.byteLength(config.wechatPayApiV3Key) !== 32) {
      errors.push('WECHAT_PAY_API_V3_KEY 必须为 32 字节');
    }
    if (config.wechatPayNotifyUrl && !/^https:\/\//i.test(config.wechatPayNotifyUrl)) {
      errors.push('WECHAT_PAY_NOTIFY_URL 必须使用公网 HTTPS 地址');
    }
    [
      ['微信支付商户私钥', config.wechatPayPrivateKeyPath],
      ['微信支付平台证书', config.wechatPayPlatformCertPath]
    ].forEach(([label, filePath]) => {
      if (filePath && !fs.existsSync(filePath)) errors.push(`${label}文件不存在：${filePath}`);
    });
  }

  if (config.issuerMode === 'provider') {
    const fields = missing([
      'ISSUER_PROVIDER_NAME',
      'ISSUER_PROVIDER_ENDPOINT',
      'ISSUER_PROVIDER_TOKEN'
    ]);
    if (fields.length) errors.push(`开票服务商配置缺失：${fields.join(', ')}`);
    if (config.issuerProviderEndpoint && !/^https:\/\//i.test(config.issuerProviderEndpoint)) {
      errors.push('ISSUER_PROVIDER_ENDPOINT 必须使用 HTTPS');
    }
  }

  const productionLike = config.authMode !== 'demo'
    || config.paymentMode !== 'demo'
    || config.companyProvider !== 'demo'
    || config.ocrProvider !== 'demo'
    || config.issuerMode === 'provider';
  const preproductionLike = ['staging', 'production'].includes(config.nodeEnv)
    || process.env.PREPROD_CHECK_STRICT === '1';

  if (productionLike && config.adminKey === 'demo-admin-key') {
    errors.push('正式模式不能继续使用默认 ADMIN_KEY');
  }
  if (!productionLike && config.adminKey === 'demo-admin-key') {
    warnings.push('当前使用 Demo 管理员密钥，只允许本机演示');
  }
  if (productionLike && config.storageBackend === 'json') {
    warnings.push('当前仍使用本地 JSON 数据文件，正式环境应迁移至数据库并配置备份');
  }
  if (!productionLike && config.storageBackend === 'sqlite') {
    warnings.push('当前使用 SQLite 本地数据库，适合演示和自动化测试；正式环境请切 PostgreSQL');
  }
  if (config.nodeEnv === 'production') {
    if (config.authMode === 'demo') errors.push('生产环境禁止使用 AUTH_MODE=demo');
    if (config.paymentMode === 'demo') errors.push('生产环境禁止使用 PAYMENT_MODE=demo');
    if (config.issuerMode === 'mock') errors.push('生产环境禁止使用 ISSUER_MODE=mock');
    if (config.storageBackend !== 'postgres') errors.push('生产环境必须使用 PostgreSQL，要求 STORAGE_BACKEND=postgres');
    if (config.fileStorageProvider !== 's3') errors.push('生产环境必须使用对象存储，要求 FILE_STORAGE_PROVIDER=s3');
    if (process.env.ADMIN_KEY) errors.push('生产环境禁止启用 ADMIN_KEY 后门');
    const infrastructure = missing(['DATABASE_URL', 'REDIS_URL']);
    if (infrastructure.length) {
      errors.push(`生产数据底座配置缺失：${infrastructure.join(', ')}`);
    }
    const objectStorage = missing([
      'S3_ENDPOINT',
      'S3_BUCKET',
      'S3_ACCESS_KEY_ID',
      'S3_SECRET_ACCESS_KEY'
    ]);
    if (objectStorage.length) {
      errors.push(`生产对象存储配置缺失：${objectStorage.join(', ')}`);
    }
  }
  if (preproductionLike) {
    if (config.authMode === 'demo') errors.push('准生产/生产环境禁止使用 AUTH_MODE=demo');
    if (config.paymentMode === 'demo') errors.push('准生产/生产环境禁止使用 PAYMENT_MODE=demo');
    if (config.storageBackend === 'json') errors.push('准生产/生产环境禁止使用 STORAGE_BACKEND=json');
    if (config.fileStorageProvider === 'local') errors.push('准生产/生产环境禁止使用 FILE_STORAGE_PROVIDER=local');
    if (process.env.ADMIN_KEY) errors.push('准生产/生产环境禁止启用 ADMIN_KEY 后门');
    if (config.fileScanMode !== 'required') errors.push('准生产/生产环境要求 FILE_SCAN_MODE=required');
    if (!config.clamAvUrl) errors.push('准生产/生产环境要求配置 CLAMAV_URL 文件扫描服务');
  }
  if (config.dailyLimit <= 0 || config.burstLimit <= 0 || config.burstWindowMs <= 0) {
    errors.push('企业查询限流参数必须大于 0');
  }

  return {
    ok: errors.length === 0,
    productionLike,
    errors,
    warnings,
    modes: {
      auth: config.authMode,
      payment: config.paymentMode,
      company: config.companyProvider,
      ocr: config.ocrProvider,
      issuer: config.issuerMode
    },
    storage: {
      backend: config.storageBackend,
      sqliteConfigured: Boolean(config.sqliteFile),
      databaseConfigured: Boolean(config.databaseUrl),
      redisConfigured: Boolean(config.redisUrl),
      fileStorageProvider: config.fileStorageProvider,
      fileScanMode: config.fileScanMode,
      fileScanConfigured: Boolean(config.clamAvUrl),
      objectStorageConfigured: config.fileStorageProvider === 'local'
        ? Boolean(config.localStorageDir)
        : Boolean(config.s3Bucket && config.s3Endpoint)
    }
  };
}

function assertRuntimeConfig() {
  const report = validateRuntimeConfig();
  if (!report.ok) {
    throw new Error(`运行配置检查失败：\n- ${report.errors.join('\n- ')}`);
  }
  return report;
}

module.exports = {
  assertRuntimeConfig,
  validateRuntimeConfig
};
