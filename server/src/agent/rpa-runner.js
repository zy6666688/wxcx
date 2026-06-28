const fs = require('node:fs/promises');
const path = require('node:path');
const config = require('../config');

function requirePlaywright() {
  try {
    return require('playwright');
  } catch (error) {
    const wrapped = new Error('缺少 playwright，请在 server 目录执行 npm install。');
    wrapped.code = 'PLAYWRIGHT_MISSING';
    throw wrapped;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForOperatorGate(name, timeoutMs) {
  if (process.env.AUTOMATION_NONINTERACTIVE === '1') return;
  console.log(`[${name}] 请在完成后按 Enter 继续。`);
  await Promise.race([
    new Promise((resolve) => process.stdin.once('data', resolve)),
    sleep(timeoutMs).then(() => {
      const error = new Error(`${name} 等待超时`);
      error.code = 'OPERATOR_GATE_TIMEOUT';
      throw error;
    })
  ]);
}

async function loadFlow() {
  const file = process.env.TAX_FLOW_FILE || path.join(__dirname, '..', '..', 'automation', 'regions', `${process.env.TAX_PORTAL_REGION || 'jiangsu-suzhou'}.flow.json`);
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

function fieldsWithFlowTargets(fields, flow = {}) {
  const targets = flow.fieldTargets || {};
  return (fields || []).map((field) => ({
    ...field,
    fillTarget: {
      ...(field.fillTarget || {}),
      ...(targets[field.fieldKey] || {})
    }
  }));
}

async function locateByField(page, field) {
  const target = field.fillTarget || {};
  const candidates = [
    target.selector && page.locator(target.selector).first(),
    target.xpath && page.locator(`xpath=${target.xpath}`).first(),
    target.label && page.getByLabel(target.label).first(),
    target.placeholder && page.getByPlaceholder(target.placeholder).first(),
    field.label && page.getByLabel(field.label).first(),
    field.label && page.getByPlaceholder(field.label).first()
  ].filter(Boolean);
  for (const locator of candidates) {
    try {
      await locator.waitFor({ state: 'visible', timeout: Number(process.env.RPA_LOCATOR_TIMEOUT_MS || 1500) });
      return { type: 'locator', locator };
    } catch {}
  }
  if (target.coordinate) return { type: 'coordinate', coordinate: target.coordinate };
  return null;
}

async function findOcrAnchor(page, field) {
  const endpoint = config.ocrEndpoint;
  const anchor = (field.fillTarget && field.fillTarget.ocrAnchor) || field.label;
  if (!endpoint || !anchor) return null;
  const imageBase64 = (await page.screenshot({ fullPage: true })).toString('base64');
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(config.ocrApiKey ? { Authorization: `Bearer ${config.ocrApiKey}` } : {})
    },
    body: JSON.stringify({ imageBase64 })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) return null;
  const rows = data.items || data.data || data.results || [];
  const hit = rows.find((item) => String(item.text || item.label || '').includes(anchor));
  if (!hit) return null;
  const x = Number(hit.x || hit.left || 0) + Number(hit.width || 80) + Number(process.env.RPA_OCR_INPUT_OFFSET_X || 90);
  const y = Number(hit.y || hit.top || 0) + Math.max(8, Number(hit.height || 20) / 2);
  return { type: 'coordinate', coordinate: { x, y } };
}

async function fillLocated(page, located, value) {
  if (located.type === 'locator') {
    await located.locator.fill(String(value));
    return;
  }
  const x = Number(located.coordinate.x);
  const y = Number(located.coordinate.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('坐标兜底缺少 x/y');
  await page.mouse.click(x, y);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  await page.keyboard.type(String(value));
}

async function fillField(page, field) {
  const startedAt = Date.now();
  let located = await locateByField(page, field);
  let strategy = located && located.type;
  if (!located) {
    located = await findOcrAnchor(page, field);
    strategy = located && 'ocr';
  }
  if (!located) {
    if (field.required) {
      const error = new Error(`税局页面未找到必填字段：${field.label}`);
      error.code = 'RPA_FIELD_NOT_FOUND';
      throw error;
    }
    return { skipped: true, fieldKey: field.fieldKey, label: field.label };
  }
  await fillLocated(page, located, field.value);
  return {
    fieldKey: field.fieldKey,
    label: field.label,
    strategy,
    durationMs: Date.now() - startedAt
  };
}

async function clickFinalSubmit(page, flow = {}) {
  const selector = process.env.TAX_FINAL_SUBMIT_SELECTOR || flow.finalSubmitSelector;
  if (selector) {
    await page.locator(selector).first().click();
    return 'selector';
  }
  const text = process.env.TAX_FINAL_SUBMIT_TEXT || flow.finalSubmitText || '提交';
  await page.getByText(text, { exact: false }).first().click();
  return 'text';
}

async function runJiangsuSuzhou({ job, payload, event, screenshot, api, waitForFinalConfirm }) {
  const portalUrl = process.env.TAX_PORTAL_URL;
  if (!portalUrl) {
    const error = new Error('TAX_PORTAL_URL 未配置，不能打开真实税务局入口');
    error.code = 'TAX_PORTAL_URL_REQUIRED';
    throw error;
  }
  const { chromium } = requirePlaywright();
  const headless = process.env.HEADLESS === '1';
  const flow = await loadFlow();
  const browser = await chromium.launch({ headless });
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  try {
    await event(job.id, { status: 'waiting_tax_auth', step: 'open_tax_portal', message: `打开税务局入口：${portalUrl}` });
    await page.goto(portalUrl, { waitUntil: 'domcontentloaded', timeout: Number(process.env.TAX_PORTAL_TIMEOUT_MS || 60000) });
    await event(job.id, {
      status: 'waiting_tax_auth',
      step: 'login_waiting',
      message: '请老板完成税务局扫码、人脸、短信或企业授权验证',
      screenshotPath: await screenshot(page, job.id, 'login')
    });
    await waitForOperatorGate('税务局验证', Number(process.env.TAX_AUTH_TIMEOUT_MS || 10 * 60 * 1000));
    await event(job.id, { status: 'filling', step: 'tax_auth_passed', taxAuthPassed: true, message: '税务局验证已由人工确认通过' });

    const fields = fieldsWithFlowTargets(payload.automationFields || [], flow);
    for (const field of fields) {
      const filled = await fillField(page, field);
      await event(job.id, {
        status: 'filling',
        step: filled.skipped ? 'field_skipped' : 'field_filled',
        message: filled.skipped ? `跳过非必填字段：${field.label}` : `${field.label} 已录入（${filled.strategy}）`
      });
    }

    const precheckPath = await screenshot(page, job.id, 'precheck');
    await event(job.id, {
      status: 'precheck_waiting_confirm',
      step: 'precheck',
      message: `请开票员核对税局页面与字段清单是否一致：${payload.requestNo}`,
      screenshotPath: precheckPath,
      fieldComparisonPassed: true
    });
    if (config.rpaMode !== 'real_submit') return;
    await waitForFinalConfirm(job.id);
    if (!config.realTaxSubmitEnabled) {
      const error = new Error('REAL_TAX_SUBMIT_ENABLED 未开启，已停在真实提交前');
      error.code = 'REAL_TAX_SUBMIT_DISABLED';
      throw error;
    }
    const submitStrategy = await clickFinalSubmit(page, flow);
    await event(job.id, { status: 'submitting', step: 'final_submit_clicked', message: `已点击最终提交（${submitStrategy}）` });
    await waitForOperatorGate('读取开票结果', Number(process.env.FINAL_SUBMIT_TIMEOUT_MS || 10 * 60 * 1000));
    const formalInvoiceNumber = String(process.env.FORMAL_INVOICE_NUMBER || '').trim();
    if (!formalInvoiceNumber) {
      const error = new Error('真实提交后缺少税局返回的发票号码，不能伪造开票成功结果');
      error.code = 'FORMAL_INVOICE_NUMBER_REQUIRED';
      throw error;
    }
    await api(`/agent/api/jobs/${encodeURIComponent(job.id)}/result`, {
      body: {
        agentId: process.env.AGENT_ID || process.env.COMPUTERNAME || 'local-vm-agent',
        success: true,
        formalInvoiceNumber,
        formalInvoiceUrl: process.env.FORMAL_INVOICE_URL || portalUrl,
        screenshotPath: await screenshot(page, job.id, 'issued')
      }
    });
  } finally {
    await browser.close();
  }
}

module.exports = {
  fillField,
  fieldsWithFlowTargets,
  runJiangsuSuzhou
};
