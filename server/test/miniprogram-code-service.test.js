const assert = require('node:assert/strict');

process.env.WECHAT_APP_ID = 'wx_test';
process.env.WECHAT_APP_SECRET = 'secret';
process.env.PUBLIC_BASE_URL = '';

const configPath = require.resolve('../src/config');
const servicePath = require.resolve('../src/miniprogram-code-service');
delete require.cache[configPath];
delete require.cache[servicePath];

const calls = [];
global.fetch = async (url, options = {}) => {
  calls.push({ url: String(url), options });
  if (String(url).includes('/cgi-bin/token')) {
    return new Response(JSON.stringify({ access_token: 'access-token', expires_in: 7200 }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  }
  return new Response(Buffer.from([1, 2, 3]), {
    status: 200,
    headers: { 'content-type': 'image/png' }
  });
};

const { createMiniProgramCode } = require('../src/miniprogram-code-service');
const { imageSourceFromResponse } = require('../../services/miniprogram-code-service');

assert.equal(
  imageSourceFromResponse({ mimeType: 'image/png', contentBase64: 'AQID' }),
  'data:image/png;base64,AQID'
);
assert.equal(imageSourceFromResponse({ imageUrl: 'https://legacy.example/code.png' }), 'https://legacy.example/code.png');

(async () => {
  const result = await createMiniProgramCode(
    { accountId: 'acct', tenantId: 'tenant' },
    { scene: 'source=invoice' },
    { headers: { host: '192.168.1.8:8787' } }
  );

  assert.equal(result.mimeType, 'image/png');
  assert.equal(result.contentBase64, Buffer.from([1, 2, 3]).toString('base64'));
  assert.match(result.imageUrl, /^data:image\/png;base64,/);
  assert.ok(Date.parse(result.expiresAt) > Date.now());
  assert.ok(Date.parse(result.expiresAt) <= Date.now() + 10 * 60 * 1000);
  assert.equal(JSON.parse(calls[1].options.body).check_path, false);
  assert.equal(calls.length, 2);

  const repeated = await createMiniProgramCode(
    { accountId: 'acct', tenantId: 'tenant' },
    { scene: 'source=invoice' },
    { headers: { host: '192.168.1.8:8787' } }
  );
  assert.equal(repeated.contentBase64, result.contentBase64);
  assert.equal(repeated.cached, undefined);
  assert.equal(calls.length, 3);

  await createMiniProgramCode(
    { accountId: 'acct', tenantId: 'tenant' },
    { scene: 'g=ABCDEFGH12' },
    { headers: { host: '192.168.1.8:8787' } }
  );
  assert.equal(JSON.parse(calls[3].options.body).scene, 'g=ABCDEFGH12');
  await assert.rejects(
    () => createMiniProgramCode(
      { accountId: 'acct', tenantId: 'tenant' },
      { scene: 't=tenant_with_long_identifier&e=ABCDEFGH12' },
      { headers: { host: '192.168.1.8:8787' } }
    ),
    (error) => error.code === 'MINIPROGRAM_SCENE_INVALID'
  );
  assert.equal(calls.length, 4);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
