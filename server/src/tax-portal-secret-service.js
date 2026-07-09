const crypto = require('node:crypto');

const TENCENT_KMS_PROVIDER = 'tencent_kms';
const KMS_PURPOSE = 'tax-portal-credentials';

let cachedKmsKey = null;
let cachedKmsSignature = '';
let cachedKmsStatus = null;

function cleanText(value, limit = 500) {
  return String(value || '').trim().slice(0, limit);
}

function providerOf(environment = process.env) {
  return cleanText(environment.TAX_PORTAL_SECRET_PROVIDER || 'local', 40).toLowerCase();
}

function localKeyFromEnv(environment = process.env) {
  const raw = cleanText(environment.TAX_PORTAL_SECRET_KEY, 200);
  if (!raw) return null;
  const key = Buffer.from(raw, 'base64');
  if (key.length === 32) return key;
  const utf8 = Buffer.from(raw);
  return utf8.length === 32 ? utf8 : null;
}

function kmsConfig(environment = process.env) {
  const contextText = cleanText(environment.TAX_PORTAL_KMS_ENCRYPTION_CONTEXT, 1024);
  let context = null;
  try {
    context = contextText ? JSON.parse(contextText) : null;
  } catch (_) {
    context = null;
  }
  const config = {
    provider: providerOf(environment),
    region: cleanText(environment.TENCENTCLOUD_REGION, 80),
    secretId: cleanText(environment.TENCENTCLOUD_SECRET_ID, 200),
    secretKey: cleanText(environment.TENCENTCLOUD_SECRET_KEY, 300),
    sessionToken: cleanText(environment.TENCENTCLOUD_TOKEN, 2000),
    keyId: cleanText(environment.TAX_PORTAL_KMS_KEY_ID, 200),
    encryptedDataKey: cleanText(environment.TAX_PORTAL_KMS_ENCRYPTED_DATA_KEY, 8000),
    contextText,
    context
  };
  config.valid = config.provider === TENCENT_KMS_PROVIDER
    && Boolean(config.region && config.secretId && config.secretKey && config.keyId && config.encryptedDataKey)
    && Boolean(context && context.purpose === KMS_PURPOSE && context.environment === 'production');
  config.signature = crypto.createHash('sha256').update(JSON.stringify({
    region: config.region,
    secretId: config.secretId,
    secretKey: config.secretKey,
    sessionToken: config.sessionToken,
    keyId: config.keyId,
    encryptedDataKey: config.encryptedDataKey,
    contextText: config.contextText
  })).digest('hex');
  return config;
}

function providerError(code, message, statusCode = 503) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function publicKmsStatus(config, overrides = {}) {
  return {
    provider: config.provider,
    productionReady: false,
    code: 'TAX_PORTAL_KMS_ADAPTER_REQUIRED',
    message: '已选择腾讯云 KMS 并完成真实解密探针后才能放行生产税局凭证',
    region: config.region,
    keyConfigured: Boolean(config.keyId),
    encryptedDataKeyConfigured: Boolean(config.encryptedDataKey),
    credentialsConfigured: Boolean(config.secretId && config.secretKey),
    encryptionContextValid: Boolean(config.context
      && config.context.purpose === KMS_PURPOSE
      && config.context.environment === 'production'),
    ...overrides
  };
}

function createTencentKmsClient(config) {
  const { kms } = require('tencentcloud-sdk-nodejs-kms');
  const KmsClient = kms.v20190118.Client;
  return new KmsClient({
    credential: {
      secretId: config.secretId,
      secretKey: config.secretKey,
      token: config.sessionToken || undefined
    },
    region: config.region,
    profile: {
      httpProfile: {
        endpoint: 'kms.tencentcloudapi.com'
      }
    }
  });
}

async function initializeSecretProvider(options = {}) {
  const environment = options.environment || process.env;
  const provider = providerOf(environment);
  if (provider === 'local') {
    const key = localKeyFromEnv(environment);
    const status = {
      provider,
      productionReady: false,
      code: 'TAX_PORTAL_KMS_ADAPTER_REQUIRED',
      message: '生产税局凭证不得使用本地环境密钥',
      credentialsConfigured: Boolean(key)
    };
    if (options.required) throw providerError(status.code, status.message);
    return status;
  }
  if (provider !== TENCENT_KMS_PROVIDER) {
    const status = {
      provider,
      productionReady: false,
      code: 'TAX_PORTAL_KMS_PROVIDER_UNSUPPORTED',
      message: `不支持的税局凭证密钥提供方：${provider || '(empty)'}`
    };
    if (options.required) throw providerError(status.code, status.message);
    return status;
  }

  const config = kmsConfig(environment);
  if (!config.valid) {
    const status = publicKmsStatus(config, {
      code: 'TAX_PORTAL_KMS_CONFIG_INCOMPLETE',
      message: '腾讯云 KMS 需要地域、独立访问凭证、CMK KeyId、加密数据密钥及 production 用途绑定'
    });
    cachedKmsKey = null;
    cachedKmsSignature = '';
    cachedKmsStatus = status;
    if (options.required) throw providerError(status.code, status.message);
    return status;
  }
  if (cachedKmsKey && cachedKmsSignature === config.signature && cachedKmsStatus?.productionReady) {
    return { ...cachedKmsStatus };
  }

  try {
    const client = options.client || createTencentKmsClient(config);
    const response = await client.Decrypt({
      CiphertextBlob: config.encryptedDataKey,
      EncryptionContext: config.contextText
    });
    const key = Buffer.from(cleanText(response && response.Plaintext, 8000), 'base64');
    if (key.length !== 32) {
      throw providerError('TAX_PORTAL_KMS_DATA_KEY_INVALID', 'KMS 解开的数据密钥不是 32 字节');
    }
    if (cleanText(response && response.KeyId, 200) !== config.keyId) {
      throw providerError('TAX_PORTAL_KMS_KEY_MISMATCH', 'KMS 返回 KeyId 与配置的 CMK 不一致');
    }
    cachedKmsKey = Buffer.from(key);
    cachedKmsSignature = config.signature;
    cachedKmsStatus = publicKmsStatus(config, {
      productionReady: true,
      code: 'TAX_PORTAL_KMS_READY',
      message: '腾讯云 KMS 数据密钥解密探针通过',
      checkedAt: new Date().toISOString()
    });
    return { ...cachedKmsStatus };
  } catch (error) {
    cachedKmsKey = null;
    cachedKmsSignature = '';
    cachedKmsStatus = publicKmsStatus(config, {
      code: error.code || 'TAX_PORTAL_KMS_PROBE_FAILED',
      message: `腾讯云 KMS 解密探针失败：${cleanText(error.message, 300)}`
    });
    if (options.required) throw providerError(cachedKmsStatus.code, cachedKmsStatus.message);
    return { ...cachedKmsStatus };
  }
}

async function getSecretProviderStatus(options = {}) {
  return initializeSecretProvider(options);
}

function requireKey() {
  const provider = providerOf();
  if (provider === TENCENT_KMS_PROVIDER) {
    const config = kmsConfig();
    if (!cachedKmsKey || cachedKmsSignature !== config.signature) {
      throw providerError('TAX_PORTAL_KMS_NOT_INITIALIZED', '腾讯云 KMS 数据密钥尚未完成启动解密');
    }
    return { key: cachedKmsKey, version: 'v2' };
  }
  if (process.env.NODE_ENV === 'production' || provider !== 'local') {
    throw providerError('TAX_PORTAL_KMS_ADAPTER_REQUIRED', '生产税局凭证必须使用腾讯云 KMS，禁止使用本地环境密钥');
  }
  const key = localKeyFromEnv();
  if (key) return { key, version: 'v1' };
  throw providerError(
    'TAX_PORTAL_SECRET_KEY_REQUIRED',
    'TAX_PORTAL_SECRET_KEY 必须配置为 32 字节 base64 或 32 字符密钥',
    400
  );
}

function encryptPassword(password) {
  const text = cleanText(password, 500);
  if (!text) return '';
  const { key, version } = requireKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return [
    version,
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    encrypted.toString('base64')
  ].join(':');
}

function decryptPassword(passwordCipher) {
  const value = cleanText(passwordCipher, 4000);
  if (!value) return '';
  const [version, iv, tag, encrypted] = value.split(':');
  if (!['v1', 'v2'].includes(version) || !iv || !tag || !encrypted) {
    throw providerError('TAX_PORTAL_PASSWORD_INVALID', '税局登录密码密文格式无效', 500);
  }
  const resolved = requireKey();
  if (resolved.version !== version) {
    throw providerError('TAX_PORTAL_PASSWORD_PROVIDER_MISMATCH', '税局登录密码密文与当前密钥提供方不一致', 500);
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', resolved.key, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted, 'base64')),
    decipher.final()
  ]).toString('utf8');
}

function publicTaxPortalLogin(input = {}) {
  return {
    account: cleanText(input.account, 120),
    region: cleanText(input.region, 80),
    loginMode: cleanText(input.loginMode || 'password_sms', 40),
    portalUrl: cleanText(input.portalUrl, 500),
    passwordEnvKey: cleanText(input.passwordEnvKey, 80),
    hasPassword: Boolean(input.passwordCipher || input.hasPassword)
  };
}

module.exports = {
  decryptPassword,
  encryptPassword,
  getSecretProviderStatus,
  initializeSecretProvider,
  kmsConfig,
  publicTaxPortalLogin
};
