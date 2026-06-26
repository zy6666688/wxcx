const crypto = require('node:crypto');
const fs = require('node:fs');
const config = require('./config');

function requireConfig() {
  const required = {
    WECHAT_APP_ID: config.wechatAppId,
    WECHAT_PAY_MCH_ID: config.wechatPayMchId,
    WECHAT_PAY_CERT_SERIAL: config.wechatPayCertSerial,
    WECHAT_PAY_PRIVATE_KEY_PATH: config.wechatPayPrivateKeyPath,
    WECHAT_PAY_API_V3_KEY: config.wechatPayApiV3Key,
    WECHAT_PAY_PLATFORM_CERT_PATH: config.wechatPayPlatformCertPath,
    WECHAT_PAY_PLATFORM_CERT_SERIAL: config.wechatPayPlatformCertSerial,
    WECHAT_PAY_NOTIFY_URL: config.wechatPayNotifyUrl
  };
  const missing = Object.entries(required).filter(([, value]) => !value).map(([key]) => key);
  if (missing.length) {
    const error = new Error(`微信支付配置不完整：${missing.join(', ')}`);
    error.statusCode = 503;
    throw error;
  }
  if (Buffer.byteLength(config.wechatPayApiV3Key) !== 32) {
    const error = new Error('WECHAT_PAY_API_V3_KEY 必须为 32 字节');
    error.statusCode = 503;
    throw error;
  }
}

function readPrivateKey() {
  return fs.readFileSync(config.wechatPayPrivateKeyPath, 'utf8');
}

function sign(message) {
  return crypto.sign('RSA-SHA256', Buffer.from(message), readPrivateKey()).toString('base64');
}

function randomNonce() {
  return crypto.randomBytes(16).toString('hex');
}

async function createJsapiOrder(order, openid) {
  requireConfig();
  if (!openid) {
    const error = new Error('当前登录身份没有微信 openid，不能发起真实支付');
    error.statusCode = 409;
    throw error;
  }
  const pathname = '/v3/pay/transactions/jsapi';
  const body = JSON.stringify({
    appid: config.wechatAppId,
    mchid: config.wechatPayMchId,
    description: order.description,
    out_trade_no: order.outTradeNo,
    notify_url: config.wechatPayNotifyUrl,
    amount: { total: order.amountFen, currency: 'CNY' },
    payer: { openid }
  });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = randomNonce();
  const signature = sign(`POST\n${pathname}\n${timestamp}\n${nonce}\n${body}\n`);
  const authorization = [
    'WECHATPAY2-SHA256-RSA2048',
    `mchid="${config.wechatPayMchId}"`,
    `nonce_str="${nonce}"`,
    `timestamp="${timestamp}"`,
    `serial_no="${config.wechatPayCertSerial}"`,
    `signature="${signature}"`
  ].join(',');
  const response = await fetch(`https://api.mch.weixin.qq.com${pathname}`, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'invoice-confirm-miniprogram/1.0'
    },
    body,
    signal: AbortSignal.timeout(10000)
  });
  const data = await response.json();
  if (!response.ok || !data.prepay_id) {
    const error = new Error(`微信支付下单失败：${data.message || response.status}`);
    error.statusCode = 502;
    throw error;
  }

  const payTimestamp = Math.floor(Date.now() / 1000).toString();
  const payNonce = randomNonce();
  const packageValue = `prepay_id=${data.prepay_id}`;
  return {
    timeStamp: payTimestamp,
    nonceStr: payNonce,
    package: packageValue,
    signType: 'RSA',
    paySign: sign(
      `${config.wechatAppId}\n${payTimestamp}\n${payNonce}\n${packageValue}\n`
    )
  };
}

function verifyNotification(headers, rawBody) {
  requireConfig();
  const timestamp = String(headers['wechatpay-timestamp'] || '');
  const nonce = String(headers['wechatpay-nonce'] || '');
  const signature = String(headers['wechatpay-signature'] || '');
  const serial = String(headers['wechatpay-serial'] || '');
  const timestampNumber = Number(timestamp);
  if (!timestamp || !nonce || !signature || serial !== config.wechatPayPlatformCertSerial) {
    return false;
  }
  if (!Number.isFinite(timestampNumber) || Math.abs(Date.now() / 1000 - timestampNumber) > 300) {
    return false;
  }
  const certificate = fs.readFileSync(config.wechatPayPlatformCertPath, 'utf8');
  return crypto.verify(
    'RSA-SHA256',
    Buffer.from(`${timestamp}\n${nonce}\n${rawBody}\n`),
    certificate,
    Buffer.from(signature, 'base64')
  );
}

function decryptResource(resource) {
  const ciphertext = Buffer.from(resource.ciphertext, 'base64');
  const authTag = ciphertext.subarray(ciphertext.length - 16);
  const encrypted = ciphertext.subarray(0, ciphertext.length - 16);
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    Buffer.from(config.wechatPayApiV3Key),
    Buffer.from(resource.nonce)
  );
  decipher.setAuthTag(authTag);
  decipher.setAAD(Buffer.from(resource.associated_data || ''));
  return JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8'));
}

module.exports = {
  createJsapiOrder,
  decryptResource,
  verifyNotification
};
