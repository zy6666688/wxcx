const { runJiangsuSuzhou } = require('./rpa-runner');

const agentId = process.env.AGENT_ID || process.env.COMPUTERNAME || 'local-vm-agent';
const agentToken = process.env.AGENT_TOKEN;
if (!agentToken) throw new Error('AGENT_TOKEN is required');
const serverBaseUrl = String(process.env.SERVER_BASE_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const region = process.env.TAX_PORTAL_REGION || 'jiangsu-suzhou';
const pollMs = Number(process.env.AGENT_POLL_MS || 5000);
const terminalId = process.env.TERMINAL_ID || '';
const sellerTaxNumber = process.env.SELLER_TAX_NUMBER || '';
const agentBuildVersion = process.env.AGENT_BUILD_VERSION || require('../../package.json').version;
const browserVersion = process.env.BROWSER_VERSION || require('playwright/package.json').version;
const adapterVersion = process.env.TAX_ADAPTER_VERSION || '';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function api(pathname, options = {}) {
  const response = await fetch(`${serverBaseUrl}${pathname}`, {
    method: options.method || 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Agent-Token': agentToken
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.displayMessage || data.message || `Agent API failed ${response.status}`);
    error.code = data.code || `HTTP_${response.status}`;
    throw error;
  }
  return data;
}

async function event(jobId, input) {
  return api(`/agent/api/jobs/${encodeURIComponent(jobId)}/events`, {
    body: { agentId, ...input }
  });
}

async function screenshot(page, jobId, name) {
  const buffer = await page.screenshot({ fullPage: true });
  const role = name === 'issued'
    ? 'result_evidence'
    : name.startsWith('red-confirmation')
      ? 'red_confirmation_evidence'
      : (name === 'precheck' || name === 'pre-submit')
        ? 'precheck_evidence'
        : 'login_evidence';
  const uploaded = await api(`/agent/api/jobs/${encodeURIComponent(jobId)}/files`, {
    body: {
      agentId,
      role,
      fileName: `${Date.now()}-${name}.png`,
      mimeType: 'image/png',
      contentBase64: buffer.toString('base64'),
      message: name
    }
  });
  return uploaded.file;
}

async function waitForFinalConfirm(jobId, timeoutMs = Number(process.env.FINAL_CONFIRM_TIMEOUT_MS || 30 * 60 * 1000)) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const current = await fetch(`${serverBaseUrl}/agent/api/jobs/${encodeURIComponent(jobId)}?agentId=${encodeURIComponent(agentId)}`, {
      headers: { 'X-Agent-Token': agentToken }
    }).then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.displayMessage || data.message || '任务状态查询失败');
      return data;
    });
    if (current.job && current.job.status === 'submitting' && current.submitAuthorization) return current;
    await sleep(3000);
  }
  const error = new Error('等待开票员最终提交确认超时');
  error.code = 'FINAL_CONFIRM_TIMEOUT';
  throw error;
}

async function loop() {
  await api('/agent/api/bootstrap', {
    body: {
      agentId,
      vmId: process.env.VM_ID || agentId,
      terminalId,
      sellerTaxNumber,
      region,
      ecsInstanceId: process.env.ECS_INSTANCE_ID || '',
      agentBuildVersion,
      browserVersion,
      adapterVersion,
      status: 'idle',
      capabilities: ['playwright', region]
    }
  });
  while (true) {
    try {
      const claimed = await api('/agent/api/jobs/claim', {
        body: { agentId, terminalId, sellerTaxNumber, region }
      });
      if (claimed.job) {
        console.log(`领取自动化任务 ${claimed.job.id} / ${claimed.payload.requestNo}`);
        const heartbeat = setInterval(() => {
          api('/agent/api/heartbeat', {
            body: { agentId, vmId: process.env.VM_ID || agentId, terminalId, sellerTaxNumber, region, jobId: claimed.job.id, status: 'busy' }
          }).catch((error) => console.error(error));
        }, Math.max(5000, Number(process.env.AGENT_HEARTBEAT_MS || 30000)));
        try {
          await runJiangsuSuzhou({
            job: claimed.job,
            payload: claimed.payload,
            event,
            screenshot,
            api,
            waitForFinalConfirm
          });
        } catch (error) {
          await api(`/agent/api/jobs/${encodeURIComponent(claimed.job.id)}/result`, {
            body: {
              agentId,
              success: false,
              submitPermitId: error.submitPermitId || '',
              errorType: error.submitAttempted ? 'unknown' : (error.errorType || 'data_invalid'),
              errorCode: error.code || 'RPA_FAILED',
              errorMessage: error.message,
              manualActionRequired: '请开票员转人工或修正税局适配器后重试'
            }
          }).catch((reportError) => console.error(reportError));
        } finally {
          clearInterval(heartbeat);
        }
      } else {
        await sleep(pollMs);
      }
    } catch (error) {
      console.error(error);
      await sleep(pollMs);
    }
  }
}

loop().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
