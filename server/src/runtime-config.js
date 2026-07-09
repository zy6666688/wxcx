'use strict';

const fs = require('node:fs');
const config = require('./config');
const { inspectWechatProductionEvidence } = require('./wechat-production-evidence');
const { inspectReleaseSmokeCredential } = require('./rbac-service');
const {
  immutableContract,
  isImmutableSampleOnlyArtifact
} = require('./runtime-artifact-contract');

const ALLOWED_MODES = {
  deploymentTarget: ['self_hosted', 'wechat_cloudrun'],
  productMode: ['sample_only', 'full'],
  authMode: ['demo', 'wechat'],
  paymentMode: ['disabled', 'demo', 'wechat'],
  companyProvider: ['disabled', 'demo', 'qcc'],
  ocrProvider: ['disabled', 'demo', 'remote'],
  issuerMode: ['manual', 'mock', 'provider'],
  storageBackend: ['json', 'sqlite', 'postgres'],
  hotStoreMode: ['legacy', 'direct'],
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

function validPublicHostname(value) {
  const hostname = String(value || '').trim().toLowerCase();
  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname)
    && !hostname.endsWith('.local')
    && !hostname.endsWith('.test')
    && !hostname.endsWith('.invalid');
}

function postgresTlsSettings(value, environment = process.env) {
  try {
    const url = new URL(value);
    return {
      verifyFull: url.searchParams.get('sslmode') === 'verify-full',
      caFile: url.searchParams.get('sslrootcert') || String(environment.PGSSLROOTCERT || '').trim()
    };
  } catch {
    return { verifyFull: false, caFile: '' };
  }
}

function normalizeImageDigest(value) {
  const text = String(value || '').trim().toLowerCase();
  if (/^[a-f0-9]{64}$/.test(text)) return `sha256:${text}`;
  return /^sha256:[a-f0-9]{64}$/.test(text) ? text : '';
}

function runtimeImageDigest(environment = process.env) {
  return normalizeImageDigest(
    environment.RELEASE_IMAGE_DIGEST
      || environment.APP_IMAGE_DIGEST
      || environment.DEPLOYED_IMAGE_DIGEST
      || environment.IMAGE_DIGEST
      || ''
  );
}

function validateRuntimeConfig() {
  const errors = [];
  const warnings = [];
  const immutableSampleOnlyArtifact = isImmutableSampleOnlyArtifact();
  const sampleOnlyRuntime = immutableSampleOnlyArtifact || config.productMode === 'sample_only';

  if (immutableContract && immutableContract.valid !== true) {
    errors.push('IMMUTABLE_RUNTIME_CONTRACT_INVALID');
  }
  if (immutableSampleOnlyArtifact) {
    if (config.nodeEnv !== 'production') errors.push('IMMUTABLE_SAMPLE_ONLY_REQUIRES_NODE_ENV_PRODUCTION');
    if (process.env.BUILD_CHANNEL !== 'production_sample_only') {
      errors.push('IMMUTABLE_SAMPLE_ONLY_BUILD_CHANNEL_MISMATCH');
    }
    if (config.productMode !== 'sample_only' || String(process.env.PRODUCT_MODE || '').trim() !== 'sample_only') {
      errors.push('IMMUTABLE_SAMPLE_ONLY_PRODUCT_MODE_MISMATCH');
    }
  }

  if (process.env.BUILD_CHANNEL === 'production_sample_only' && config.nodeEnv !== 'production') {
    errors.push('production_sample_only 镜像强制要求 NODE_ENV=production');
  }
  if (config.deploymentTarget === 'wechat_cloudrun' && config.nodeEnv !== 'production') {
    errors.push('微信云托管运行环境强制要求 NODE_ENV=production');
  }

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

  if (config.nodeEnv === 'production' && !String(process.env.PRODUCT_MODE || '').trim()) {
    errors.push('生产环境必须显式配置 PRODUCT_MODE=sample_only 或 full');
  }
  if (sampleOnlyRuntime) {
    if (config.paymentMode !== 'disabled') errors.push('样票版要求 PAYMENT_MODE=disabled');
    if (config.rpaMode !== 'precheck_only') errors.push('样票版要求 RPA_MODE=precheck_only');
    if (config.realTaxSubmitEnabled) errors.push('样票版要求 REAL_TAX_SUBMIT_ENABLED=0');
    if (config.vmProvisionEnabled) errors.push('样票版要求 VM_PROVISION_ENABLED=0');
    if (config.taxControlReportEnabled) errors.push('样票版要求 TAX_CONTROL_REPORT_ENABLED=0');
    if (config.nodeEnv === 'production' && config.companyProvider !== 'disabled') {
      errors.push('样票版生产环境要求 COMPANY_PROVIDER=disabled');
    }
    if (config.nodeEnv === 'production' && config.ocrProvider !== 'disabled') {
      errors.push('样票版生产环境要求 OCR_PROVIDER=disabled');
    }
    if (config.nodeEnv === 'production' && config.deploymentTarget !== 'wechat_cloudrun') {
      errors.push('样票版生产环境固定要求 DEPLOYMENT_TARGET=wechat_cloudrun');
    }
    if (['production', 'staging'].includes(config.nodeEnv)) {
      const officialManifestFile = String(process.env.OFFICIAL_SAMPLE_MANIFEST_FILE || '').trim();
      const officialBundleSha256 = String(process.env.OFFICIAL_SAMPLE_BUNDLE_SHA256 || '').trim();
      if (!officialManifestFile) {
        errors.push('样票版生产环境必须显式配置 OFFICIAL_SAMPLE_MANIFEST_FILE');
      } else if (!/^[a-f0-9]{64}$/i.test(officialBundleSha256)) {
        errors.push('样票版生产环境必须显式配置 64 位 OFFICIAL_SAMPLE_BUNDLE_SHA256');
      } else {
        try {
          const evidence = require('./sample-template-service').collectOfficialCompareStatus({
            manifestPath: officialManifestFile
          });
          if (!evidence.ok) errors.push(`官方样票 v2 证据未通过：${evidence.status}，${evidence.message}`);
        } catch (error) {
          errors.push(`官方样票 v2 证据校验失败：${error.message}`);
        }
      }
    }
  } else if (config.paymentMode === 'disabled') {
    errors.push('PAYMENT_MODE=disabled 仅允许用于 PRODUCT_MODE=sample_only');
  }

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
    if (String(process.env.DATA_FILE || '').trim()) {
      errors.push('生产环境禁止配置 DATA_FILE 或引导旧 JSON/app_state 数据');
    }
    const configuredImageDigest = process.env.RELEASE_IMAGE_DIGEST
      || process.env.APP_IMAGE_DIGEST
      || process.env.DEPLOYED_IMAGE_DIGEST
      || process.env.IMAGE_DIGEST;
    if (sampleOnlyRuntime && process.env.BUILD_CHANNEL !== 'production_sample_only') {
      errors.push('样票版生产环境要求 BUILD_CHANNEL=production_sample_only');
    }
    if (sampleOnlyRuntime) {
      const releaseSmoke = inspectReleaseSmokeCredential();
      if (!releaseSmoke.configured || !releaseSmoke.valid) {
        errors.push('样票版生产环境要求绑定最长四小时的 release smoke 凭证合同');
      }
      const publicApiHost = String(process.env.PUBLIC_API_HOST || '').trim().toLowerCase();
      const adminHost = String(process.env.ADMIN_HOST || '').trim().toLowerCase();
      if (!validPublicHostname(publicApiHost)) errors.push('样票版生产环境要求有效的 PUBLIC_API_HOST');
      if (!validPublicHostname(adminHost)) errors.push('样票版生产环境要求有效的 ADMIN_HOST');
      if (publicApiHost && adminHost && publicApiHost === adminHost) {
        errors.push('PUBLIC_API_HOST 与 ADMIN_HOST 必须使用独立域名');
      }
      if (!/^[a-f0-9]{64}$/i.test(String(process.env.LAUNCH_APPROVALS_SHA256 || '').trim())) {
        errors.push('样票版生产环境必须配置包外 LAUNCH_APPROVALS_SHA256');
      }
      const wechatEvidence = inspectWechatProductionEvidence({
        expectedAppId: config.wechatAppId,
        expectedPublicApiHost: publicApiHost,
        expectedAdminHost: adminHost,
        expectedPublicBaseUrl: config.publicBaseUrl
      });
      if (!wechatEvidence.ok) {
        errors.push(`正式微信生产配置证据未通过：${wechatEvidence.code}`);
      }
      try {
        const publicBaseUrl = new URL(String(config.publicBaseUrl || ''));
        if (publicBaseUrl.protocol !== 'https:'
          || publicBaseUrl.hostname.toLowerCase() !== publicApiHost
          || publicBaseUrl.username || publicBaseUrl.password || publicBaseUrl.port
          || !['', '/'].includes(publicBaseUrl.pathname)
          || publicBaseUrl.search || publicBaseUrl.hash) {
          errors.push('PUBLIC_BASE_URL 必须是 PUBLIC_API_HOST 对应的无路径 HTTPS origin');
        }
      } catch (_) {
        errors.push('样票版生产环境要求有效的 PUBLIC_BASE_URL');
      }
    }
    if (configuredImageDigest && !runtimeImageDigest()) {
      errors.push('生产镜像 digest 必须为 sha256:<64位十六进制>');
    }
    if (config.authMode === 'demo') errors.push('生产环境禁止使用 AUTH_MODE=demo');
    if (config.productMode === 'full' && config.paymentMode !== 'wechat') errors.push('完整生产模式要求 PAYMENT_MODE=wechat');
    if (config.issuerMode === 'mock') errors.push('生产环境禁止使用 ISSUER_MODE=mock');
    if (config.storageBackend !== 'postgres') errors.push('生产环境必须使用 PostgreSQL，要求 STORAGE_BACKEND=postgres');
    if (config.fileStorageProvider !== 's3') errors.push('生产环境必须使用对象存储，要求 FILE_STORAGE_PROVIDER=s3');
    if (config.coreStoreMode !== 'typed') errors.push('生产环境必须使用 CORE_STORE_MODE=typed');
    if (config.hotStoreMode !== 'direct') errors.push('生产环境必须使用 HOT_STORE_MODE=direct');
    const postgresTls = postgresTlsSettings(config.databaseUrl);
    if (!postgresTls.verifyFull || !postgresTls.caFile) {
      errors.push('生产 PostgreSQL 必须使用 sslmode=verify-full 并配置 sslrootcert');
    } else if (!fs.existsSync(postgresTls.caFile)) {
      errors.push('PostgreSQL sslrootcert 文件不存在');
    }
    if (config.redisUrl && !config.redisUrl.startsWith('rediss://')) errors.push('生产 Tair/Redis 必须使用 rediss:// TLS 连接');
    if (!config.redisCaFile) errors.push('生产 Tair/Redis 必须配置 REDIS_CA_FILE');
    else if (!fs.existsSync(config.redisCaFile)) errors.push('REDIS_CA_FILE 不存在');
    if (config.s3Endpoint && !/^https:\/\//i.test(config.s3Endpoint)) errors.push('生产 OSS/S3 endpoint 必须使用 HTTPS');
    if (config.fileStorageProvider === 's3' && !config.s3ServerSideEncryption) errors.push('生产 OSS/S3 必须配置 S3_SERVER_SIDE_ENCRYPTION');
    if (config.deploymentTarget === 'wechat_cloudrun') {
      if (config.host !== '0.0.0.0' || config.port !== 8787) {
        errors.push('微信云托管要求 HOST=0.0.0.0 且 PORT=8787');
      }
      if (String(config.s3Endpoint || '').replace(/\/+$/, '').toLowerCase() !== 'https://cos.ap-shanghai.myqcloud.com'
        || config.s3Region !== 'ap-shanghai'
        || config.s3ForcePathStyle) {
        errors.push('微信云托管正式 COS 固定使用 ap-shanghai 官方 endpoint、虚拟主机寻址');
      }
      if (!/^https:\/\//i.test(config.clamAvUrl)) errors.push('微信云托管要求 CLAMAV_URL 使用外部 HTTPS 扫描端点');
      if (process.env.LOG_TO_FILE !== '0') errors.push('微信云托管要求 LOG_TO_FILE=0，仅写 stdout/CLS');
    }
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
    if (config.productMode === 'full' && config.paymentMode !== 'wechat') errors.push('完整准生产/生产模式要求 PAYMENT_MODE=wechat');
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
    demoAdminKeyAllowed: !preproductionLike && Boolean(config.adminKey),
    errors,
    warnings,
    modes: {
      deployment: config.deploymentTarget,
      product: sampleOnlyRuntime ? 'sample_only' : config.productMode,
      auth: config.authMode,
      payment: config.paymentMode,
      company: config.companyProvider,
      ocr: config.ocrProvider,
      issuer: config.issuerMode
    },
    storage: {
      backend: config.storageBackend,
      sqliteConfigured: Boolean(config.sqliteFile),
      legacyDataFileConfigured: Boolean(String(process.env.DATA_FILE || '').trim()),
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
  normalizeImageDigest,
  runtimeImageDigest,
  validateRuntimeConfig
};
