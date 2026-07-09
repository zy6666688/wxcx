const config = require('./config');

let accessToken = null;

function cleanText(value, maxLength) {
  return String(value || '').trim().slice(0, maxLength);
}

function requireWechatConfig() {
  if (!config.wechatAppId || !config.wechatAppSecret) {
    const error = new Error('WECHAT_APP_ID and WECHAT_APP_SECRET are required to generate mini-program codes');
    error.statusCode = 503;
    throw error;
  }
}

async function readWechatJson(response) {
  const data = await response.json();
  if (!response.ok || data.errcode) {
    const error = new Error(data.errmsg || `WeChat API failed: ${response.status}`);
    error.statusCode = 502;
    error.details = { errcode: data.errcode || response.status };
    throw error;
  }
  return data;
}

async function getAccessToken() {
  requireWechatConfig();
  if (accessToken && accessToken.expiresAt > Date.now() + 60000) return accessToken.token;

  const url = new URL('https://api.weixin.qq.com/cgi-bin/token');
  url.searchParams.set('grant_type', 'client_credential');
  url.searchParams.set('appid', config.wechatAppId);
  url.searchParams.set('secret', config.wechatAppSecret);

  const data = await readWechatJson(await fetch(url, { signal: AbortSignal.timeout(8000) }));
  accessToken = {
    token: data.access_token,
    expiresAt: Date.now() + Math.max(60, Number(data.expires_in || 7200) - 300) * 1000
  };
  return accessToken.token;
}

async function createMiniProgramCode(_identity, input = {}) {
  const scene = cleanText(input.scene || 'source=invoice', 128);
  if (!scene || scene.length > 32) {
    throw Object.assign(new Error('微信小程序码 scene 必须为 1-32 个字符'), {
      statusCode: 400,
      code: 'MINIPROGRAM_SCENE_INVALID'
    });
  }
  const page = cleanText(input.page || 'pages/invoice/index', 128);
  const width = Math.min(1280, Math.max(280, Number(input.width || 430)));
  const token = await getAccessToken();
  const url = new URL('https://api.weixin.qq.com/wxa/getwxacodeunlimit');
  url.searchParams.set('access_token', token);

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      scene,
      page,
      check_path: false,
      width
    })
  });

  const contentType = String(response.headers.get('content-type') || '');
  if (contentType.includes('application/json')) {
    await readWechatJson(response);
    const error = new Error('WeChat API returned JSON instead of a mini-program code image');
    error.statusCode = 502;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(`WeChat mini-program code failed: ${response.status}`);
    error.statusCode = 502;
    throw error;
  }

  const mimeType = contentType.split(';', 1)[0].trim().toLowerCase() || 'image/png';
  if (!mimeType.startsWith('image/')) {
    const error = new Error(`WeChat mini-program code returned unsupported content type: ${mimeType}`);
    error.statusCode = 502;
    throw error;
  }
  const contentBase64 = Buffer.from(await response.arrayBuffer()).toString('base64');
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  return {
    mimeType,
    contentBase64,
    expiresAt,
    // Transitional response field for existing mini-program and issuer clients.
    // It contains the image itself and never exposes an anonymous server route.
    imageUrl: `data:${mimeType};base64,${contentBase64}`
  };
}

module.exports = {
  createMiniProgramCode
};
