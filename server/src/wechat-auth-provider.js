const config = require('./config');

async function exchangeCode(code) {
  if (!config.wechatAppId || !config.wechatAppSecret) {
    const error = new Error('服务端未配置微信 AppID 或 AppSecret');
    error.statusCode = 503;
    throw error;
  }

  const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
  url.searchParams.set('appid', config.wechatAppId);
  url.searchParams.set('secret', config.wechatAppSecret);
  url.searchParams.set('js_code', code);
  url.searchParams.set('grant_type', 'authorization_code');

  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  const data = await response.json();
  if (!response.ok || data.errcode || !data.openid) {
    const error = new Error(`微信登录失败：${data.errmsg || response.status}`);
    error.statusCode = 401;
    throw error;
  }
  return {
    openid: data.openid,
    unionid: data.unionid || '',
    sessionKey: data.session_key || ''
  };
}

module.exports = { exchangeCode };
