const fs = require('node:fs/promises');
const path = require('node:path');
const { runJiangsuSuzhou } = require('./rpa-runner');

const agentId = process.env.AGENT_ID || process.env.COMPUTERNAME || 'local-vm-agent';
const agentToken = process.env.AGENT_TOKEN || 'local-vm-agent-token';
const serverBaseUrl = String(process.env.SERVER_BASE_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '');
const region = process.env.TAX_PORTAL_REGION || 'jiangsu-suzhou';
const pollMs = Number(process.env.AGENT_POLL_MS || 5000);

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
  const dir = path.join(__dirname, '..', '..', 'logs', 'automation', jobId);
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  return file;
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
    if (current.job && current.job.status === 'submitting') return current.job;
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
      region,
      status: 'idle',
      capabilities: ['playwright', region]
    }
  });
  while (true) {
    try {
      const claimed = await api('/agent/api/jobs/claim', {
        body: { agentId, region }
      });
      if (claimed.job) {
        console.log(`领取自动化任务 ${claimed.job.id} / ${claimed.payload.requestNo}`);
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
              errorCode: error.code || 'RPA_FAILED',
              errorMessage: error.message,
              manualActionRequired: '请开票员转人工或修正税局适配器后重试'
            }
          }).catch((reportError) => console.error(reportError));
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
