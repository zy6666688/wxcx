const config = require('./config');

let cachedToken = null;

function configured() {
  return Boolean(
    config.wecomCorpId
    && config.wecomAgentId
    && config.wecomSecret
    && config.wecomOwnerUserId
  );
}

function approvalUrl(approval) {
  const base = String(config.publicBaseUrl || '').replace(/\/+$/, '');
  const path = `/automation/approvals/${encodeURIComponent(approval.token)}`;
  return base ? `${base}${path}` : path;
}

async function getAccessToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60 * 1000) {
    return cachedToken.token;
  }
  const url = new URL('https://qyapi.weixin.qq.com/cgi-bin/gettoken');
  url.searchParams.set('corpid', config.wecomCorpId);
  url.searchParams.set('corpsecret', config.wecomSecret);
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok || data.errcode) {
    const error = new Error(data.errmsg || '企业微信 access_token 获取失败');
    error.statusCode = 502;
    error.code = 'WECOM_TOKEN_FAILED';
    throw error;
  }
  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + Math.max(Number(data.expires_in || 7200) - 120, 60) * 1000
  };
  return cachedToken.token;
}

async function sendTextCard({ title, description, url, btntxt }) {
  if (!configured()) {
    return {
      channel: 'local',
      status: 'created',
      approvalUrl: url || '',
      messageId: '',
      note: '企业微信未配置，未发送应用消息'
    };
  }
  const token = await getAccessToken();
  const endpoint = new URL('https://qyapi.weixin.qq.com/cgi-bin/message/send');
  endpoint.searchParams.set('access_token', token);
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      touser: config.wecomOwnerUserId,
      msgtype: 'textcard',
      agentid: Number(config.wecomAgentId),
      textcard: {
        title,
        description,
        url: url || config.publicBaseUrl || '',
        btntxt: btntxt || '查看'
      },
      safe: 0
    })
  });
  const data = await response.json();
  if (!response.ok || data.errcode) {
    const error = new Error(data.errmsg || '企业微信授权消息发送失败');
    error.statusCode = 502;
    error.code = 'WECOM_MESSAGE_FAILED';
    throw error;
  }
  return {
    channel: 'wecom',
    status: 'sent',
    approvalUrl: url || '',
    messageId: String(data.msgid || ''),
    note: '企业微信应用消息已发送'
  };
}

async function sendAutomationApproval(approval, request) {
  const url = approvalUrl(approval);
  const delivery = await sendTextCard({
    title: '自动开票授权',
    description: [
      `申请编号：${request.requestNo}`,
      `购买方：${request.buyer && request.buyer.companyName || '-'}`,
      `金额：${request.totalAmount || '-'}`,
      '请确认是否允许本次自动登录税务局并开具发票。'
    ].join('<br>'),
    url,
    btntxt: '确认授权'
  });
  if (delivery.channel === 'local') {
    delivery.note = '企业微信未配置，已生成本地授权链接';
  } else {
    delivery.note = '企业微信授权消息已发送';
  }
  return delivery;
}

async function sendAutomationNotice(input = {}) {
  return sendTextCard({
    title: input.title || '自动开票提醒',
    description: input.description || input.message || '自动开票任务需要处理。',
    url: input.url || config.publicBaseUrl || '',
    btntxt: input.btntxt || '查看'
  });
}

module.exports = {
  approvalUrl,
  sendAutomationApproval,
  sendAutomationNotice
};
