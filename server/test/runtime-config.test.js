'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { validateRuntimeConfig } = require('../src/runtime-config');

const demo = validateRuntimeConfig();
assert.equal(demo.ok, true);
assert.equal(demo.modes.auth, 'demo');
assert.ok(demo.warnings.some((message) => message.includes('Demo 管理员密钥')));

const configPath = path.join(__dirname, '..', 'src', 'runtime-config.js');
const child = spawnSync(
  process.execPath,
  ['-e', `const r=require(${JSON.stringify(configPath)}).validateRuntimeConfig();console.log(JSON.stringify(r))`],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      AUTH_MODE: 'wechat',
      PAYMENT_MODE: 'wechat',
      COMPANY_PROVIDER: 'qcc',
      OCR_PROVIDER: 'remote',
      ADMIN_KEY: 'demo-admin-key',
      WECHAT_APP_ID: '',
      WECHAT_APP_SECRET: '',
      QCC_APP_KEY: '',
      QCC_SECRET_KEY: '',
      OCR_ENDPOINT: 'http://example.com/ocr',
      OCR_API_KEY: '',
      WECHAT_PAY_NOTIFY_URL: 'http://example.com/notify'
    }
  }
);

assert.equal(child.status, 0);
const production = JSON.parse(child.stdout.trim());
assert.equal(production.ok, false);
assert.ok(production.errors.some((message) => message.includes('微信登录配置缺失')));
assert.ok(production.errors.some((message) => message.includes('企查查配置缺失')));
assert.ok(production.errors.some((message) => message.includes('OCR_ENDPOINT 必须使用 HTTPS')));
assert.ok(production.errors.some((message) => message.includes('正式模式不能继续使用默认 ADMIN_KEY')));

const localOcr = spawnSync(
  process.execPath,
  ['-e', `const r=require(${JSON.stringify(configPath)}).validateRuntimeConfig();console.log(JSON.stringify(r))`],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      ADMIN_KEY: 'local-ocr-test-admin-key',
      OCR_PROVIDER: 'remote',
      OCR_ENDPOINT: 'http://127.0.0.1:8791/ocr',
      OCR_API_KEY: 'local-paddleocr-dev-key'
    }
  }
);
assert.equal(localOcr.status, 0);
const localOcrResult = JSON.parse(localOcr.stdout.trim());
assert.equal(localOcrResult.ok, true);
assert.ok(!localOcrResult.errors.some((message) => message.includes('OCR_ENDPOINT 必须使用 HTTPS')));

console.log('运行配置测试通过：Demo 可启动，正式模式缺失配置会被阻断。');
