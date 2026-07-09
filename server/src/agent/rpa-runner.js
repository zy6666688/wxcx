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

async function waitForTaxAuth(page, payload, flow, timeoutMs) {
  const selector = process.env.TAX_LOGIN_SUCCESS_SELECTOR || flow.loginSuccessSelector;
  const enterpriseSelector = process.env.TAX_ENTERPRISE_TAX_NUMBER_SELECTOR || flow.enterpriseTaxNumberSelector;
  const pageReadySelector = process.env.TAX_INVOICE_PAGE_READY_SELECTOR || flow.invoicePageReadySelector;
  const taxNumber = String(payload.seller && payload.seller.taxNumber || '').trim();
  try {
    if (!selector || !enterpriseSelector || !pageReadySelector || !taxNumber) {
      throw new Error('flow 缺少登录成功、当前企业或开票页面就绪选择器');
    }
    await page.locator(selector).first().waitFor({ state: 'visible', timeout: timeoutMs });
    const enterprise = page.locator(enterpriseSelector).first();
    await enterprise.waitFor({ state: 'visible', timeout: timeoutMs });
    const actualTaxNumber = String(await enterprise.textContent() || await enterprise.inputValue().catch(() => '')).replace(/\s/g, '');
    if (!actualTaxNumber.includes(taxNumber.replace(/\s/g, ''))) {
      const error = new Error(`当前税局企业税号不匹配：期望 ${taxNumber}，实际 ${actualTaxNumber || '空'}`);
      error.code = 'TAX_ENTERPRISE_MISMATCH';
      throw error;
    }
    await page.locator(pageReadySelector).first().waitFor({ state: 'visible', timeout: timeoutMs });
    return { taxNumber, actualTaxNumber, pageUrl: page.url() };
  } catch (cause) {
    const error = new Error(`税局人工验证等待超时或企业身份不匹配：${cause.message}`);
    error.code = cause.code || 'TAX_AUTH_TIMEOUT';
    error.errorType = 'auth_or_vm';
    throw error;
  }
}

async function loadFlow(payload = {}) {
  const region = payload.sourceChannel === 'red_letter'
    ? 'jiangsu-suzhou-red-letter'
    : (process.env.TAX_PORTAL_REGION || 'jiangsu-suzhou');
  const file = process.env.TAX_FLOW_FILE || path.join(__dirname, '..', '..', 'automation', 'regions', `${region}.flow.json`);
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
  if (field.required && located.type !== 'locator') {
    const error = new Error(`必填字段禁止使用坐标或 OCR 盲填：${field.label}`);
    error.code = 'RPA_CRITICAL_FIELD_UNSAFE_TARGET';
    throw error;
  }
  await fillLocated(page, located, field.value);
  return {
    fieldKey: field.fieldKey,
    label: field.label,
    strategy,
    durationMs: Date.now() - startedAt
  };
}

function normalizeFieldValue(field, value) {
  const text = String(value ?? '').replace(/\u00a0/g, ' ').trim();
  if (field.validationRule === 'money' || /amount|金额|价税合计/i.test(`${field.fieldKey} ${field.label}`)) {
    const number = Number(text.replace(/[￥¥,，\s]/g, ''));
    return Number.isFinite(number) ? number.toFixed(2) : text;
  }
  if (/taxRate|税率/i.test(`${field.fieldKey} ${field.label}`)) {
    const number = Number(text.replace(/[%％\s]/g, ''));
    return Number.isFinite(number) ? `${number}%` : text;
  }
  return text.replace(/\s+/g, ' ');
}

async function readField(page, field) {
  const target = field.fillTarget || {};
  let located;
  if (target.readSelector) {
    const locator = page.locator(target.readSelector).first();
    await locator.waitFor({ state: 'visible', timeout: Number(process.env.RPA_LOCATOR_TIMEOUT_MS || 1500) });
    located = { type: 'locator', locator };
  } else {
    located = await locateByField(page, field);
  }
  if (!located || located.type !== 'locator') {
    return { fieldKey: field.fieldKey, expected: normalizeFieldValue(field, field.value), actual: '', passed: false, reason: 'unreadable' };
  }
  const actual = await located.locator.inputValue().catch(async () => String(await located.locator.textContent() || ''));
  const expectedValue = normalizeFieldValue(field, field.value);
  const actualValue = normalizeFieldValue(field, actual);
  return { fieldKey: field.fieldKey, label: field.label, expected: expectedValue, actual: actualValue, passed: expectedValue === actualValue };
}

async function compareFields(page, fields) {
  const comparisons = [];
  for (const field of fields.filter((item) => item.required || String(item.value || '').trim())) {
    comparisons.push(await readField(page, field));
  }
  return { passed: comparisons.every((item) => item.passed), differences: comparisons.filter((item) => !item.passed), comparisons };
}

async function firstVisible(candidates, timeoutMs = Number(process.env.RPA_LOCATOR_TIMEOUT_MS || 1500)) {
  for (const locator of candidates.filter(Boolean)) {
    try {
      const first = locator.first ? locator.first() : locator;
      await first.waitFor({ state: 'visible', timeout: timeoutMs });
      return first;
    } catch {}
  }
  return null;
}

function loginCandidates(page, selectorEnv, fallbacks) {
  const selector = process.env[selectorEnv];
  const candidates = selector ? [page.locator(selector)] : [];
  for (const fallback of fallbacks) {
    if (fallback.selector) candidates.push(page.locator(fallback.selector));
    if (fallback.label) candidates.push(page.getByLabel(fallback.label));
    if (fallback.placeholder) candidates.push(page.getByPlaceholder(fallback.placeholder));
    if (fallback.text) candidates.push(page.getByText(fallback.text, { exact: false }));
  }
  return candidates;
}

async function fillLoginValue(page, selectorEnv, fallbacks, value) {
  const locator = await firstVisible(loginCandidates(page, selectorEnv, fallbacks), Number(process.env.TAX_LOGIN_LOCATOR_TIMEOUT_MS || 1200));
  if (!locator) return false;
  await locator.fill(String(value));
  return true;
}

async function clickLoginAction(page, selectorEnv, fallbacks) {
  const locator = await firstVisible(loginCandidates(page, selectorEnv, fallbacks), Number(process.env.TAX_LOGIN_LOCATOR_TIMEOUT_MS || 1200));
  if (!locator) return false;
  await locator.click();
  return true;
}

async function tryAutoLogin(page, job, event, screenshot, payload = {}) {
  const taxPortalLogin = payload.taxPortalLogin || {};
  const username = taxPortalLogin.account || process.env.TAX_LOGIN_USERNAME || process.env.TAX_PORTAL_USERNAME;
  const passwordEnvKey = String(taxPortalLogin.passwordEnvKey || '').trim();
  const password = taxPortalLogin.password
    || (passwordEnvKey && process.env[passwordEnvKey])
    || process.env.TAX_LOGIN_PASSWORD
    || process.env.TAX_PORTAL_PASSWORD;
  if (!username || !password) return { attempted: false, reason: 'credentials_missing' };

  try {
    const usernameFilled = await fillLoginValue(page, 'TAX_LOGIN_USERNAME_SELECTOR', [
      { label: '手机号' },
      { label: '账号' },
      { label: '用户名' },
      { label: '手机号或证件号码' },
      { placeholder: '手机号' },
      { placeholder: '账号' },
      { placeholder: '用户名' },
      { placeholder: '手机号或证件号码' },
      { selector: 'input[type="tel"]' },
      { selector: 'input[name*="phone" i]' },
      { selector: 'input[name*="user" i]' }
    ], username);
    const passwordFilled = await fillLoginValue(page, 'TAX_LOGIN_PASSWORD_SELECTOR', [
      { label: '密码' },
      { label: '登录密码' },
      { label: '个人用户密码' },
      { placeholder: '密码' },
      { placeholder: '登录密码' },
      { selector: 'input[type="password"]' }
    ], password);

    if (!usernameFilled || !passwordFilled) {
      await event(job.id, {
        status: 'waiting_tax_auth',
        step: 'login_auto_failed',
        message: '未定位到账号或密码输入框，已切回人工登录',
        evidenceFileId: (await screenshot(page, job.id, 'login-auto-failed')).id
      });
      return { attempted: true, ok: false, usernameFilled, passwordFilled };
    }

    await event(job.id, {
      status: 'waiting_tax_auth',
      step: 'login_credentials_filled',
      message: '已自动填入登录账号和密码，等待触发验证码或人工授权'
    });

    const loginClicked = await clickLoginAction(page, 'TAX_LOGIN_SUBMIT_SELECTOR', [
      { text: '登录' },
      { text: '下一步' },
      { text: '确定' }
    ]);
    if (loginClicked) {
      await event(job.id, { status: 'waiting_tax_auth', step: 'login_submit_clicked', message: '已点击登录/下一步' });
      await page.waitForTimeout(Number(process.env.TAX_LOGIN_AFTER_SUBMIT_MS || 1500));
    }

    const codeClicked = await clickLoginAction(page, 'TAX_LOGIN_SEND_CODE_SELECTOR', [
      { text: '获取验证码' },
      { text: '发送验证码' },
      { text: '获取短信验证码' },
      { text: '发送短信验证码' }
    ]);
    if (codeClicked) {
      await event(job.id, {
        status: 'waiting_tax_auth',
        step: 'verification_code_requested',
        message: '已点击发送验证码，请在手机端完成验证码/授权',
        evidenceFileId: (await screenshot(page, job.id, 'verification-code-requested')).id
      });
    }
    return { attempted: true, ok: true, usernameFilled, passwordFilled, loginClicked, codeClicked };
  } catch (error) {
    await event(job.id, {
      status: 'waiting_tax_auth',
      step: 'login_auto_failed',
      message: `自动登录尝试失败，已切回人工登录：${error.message}`,
      evidenceFileId: (await screenshot(page, job.id, 'login-auto-error')).id
    });
    return { attempted: true, ok: false, error: error.message };
  }
}

async function clickFinalSubmit(page, flow) {
  const selector = process.env.TAX_FINAL_SUBMIT_SELECTOR || flow.finalSubmitSelector;
  if (!selector) {
    const error = new Error('真实提交缺少经过标定的 finalSubmitSelector');
    error.code = 'FINAL_SUBMIT_SELECTOR_REQUIRED';
    throw error;
  }
  const button = page.locator(selector).first();
  await button.waitFor({ state: 'visible', timeout: Number(process.env.FINAL_SUBMIT_TIMEOUT_MS || 60000) });
  if (await button.isDisabled().catch(() => false)) {
    const error = new Error('税局最终提交按钮不可用');
    error.code = 'FINAL_SUBMIT_DISABLED';
    throw error;
  }
  await button.click();
}

async function extractInvoiceNumber(page, flow) {
  const successSelector = process.env.TAX_RESULT_SUCCESS_SELECTOR || flow.resultSuccessSelector;
  const numberSelector = process.env.TAX_INVOICE_NUMBER_SELECTOR || flow.invoiceNumberSelector;
  if (!successSelector || !numberSelector) {
    const error = new Error('真实结果页缺少成功标记或票号选择器');
    error.code = 'TAX_RESULT_SELECTOR_REQUIRED';
    throw error;
  }
  await page.locator(successSelector).first().waitFor({ state: 'visible', timeout: Number(process.env.FINAL_SUBMIT_TIMEOUT_MS || 10 * 60 * 1000) });
  const locator = page.locator(numberSelector).first();
  await locator.waitFor({ state: 'visible', timeout: Number(process.env.RPA_LOCATOR_TIMEOUT_MS || 1500) });
  const number = String(await locator.inputValue().catch(async () => await locator.textContent()) || '').trim();
  if (!number) {
    const error = new Error('税局结果页未读取到正式发票号码');
    error.code = 'FORMAL_INVOICE_NUMBER_REQUIRED';
    throw error;
  }
  return number;
}

async function downloadBuffer(download) {
  const stream = await download.createReadStream();
  if (!stream) throw new Error('税局下载未返回文件流');
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function formalDownloadTargets(flow = {}) {
  const targets = Array.isArray(flow.formalFileDownloads) ? flow.formalFileDownloads : [];
  const pdfSelector = process.env.TAX_FORMAL_PDF_SELECTOR;
  const ofdSelector = process.env.TAX_FORMAL_OFD_SELECTOR;
  const xmlSelector = process.env.TAX_FORMAL_XML_SELECTOR;
  return [
    ...targets,
    ...(pdfSelector ? [{ role: 'formal_invoice_pdf', selector: pdfSelector, mimeType: 'application/pdf' }] : []),
    ...(ofdSelector ? [{ role: 'formal_invoice_ofd', selector: ofdSelector, mimeType: 'application/ofd' }] : []),
    ...(xmlSelector ? [{ role: 'formal_invoice_xml', selector: xmlSelector, mimeType: 'application/xml' }] : [])
  ].filter((item, index, list) => item.selector && list.findIndex((entry) => entry.role === item.role) === index);
}

async function uploadFormalFiles(page, job, api, flow) {
  const targets = formalDownloadTargets(flow);
  if (!targets.length) {
    const error = new Error('真实开票缺少正式文件下载选择器');
    error.code = 'FORMAL_FILE_SELECTOR_REQUIRED';
    throw error;
  }
  const fileIds = [];
  for (const target of targets) {
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: Number(process.env.FORMAL_FILE_DOWNLOAD_TIMEOUT_MS || 120000) }),
      page.locator(target.selector).first().click()
    ]);
    const buffer = await downloadBuffer(download);
    const uploaded = await api(`/agent/api/jobs/${encodeURIComponent(job.id)}/files`, {
      body: {
        agentId: process.env.AGENT_ID || process.env.COMPUTERNAME || 'local-vm-agent',
        role: target.role,
        fileName: download.suggestedFilename(),
        mimeType: target.mimeType || ({ formal_invoice_pdf: 'application/pdf', formal_invoice_ofd: 'application/ofd', formal_invoice_xml: 'application/xml' }[target.role]),
        contentBase64: buffer.toString('base64'),
        message: '税局正式发票文件'
      }
    });
    fileIds.push(uploaded.file.id);
  }
  return fileIds;
}

async function clickConfigured(page, selector, code) {
  if (!selector) {
    const error = new Error(`税局适配器缺少选择器：${code}`);
    error.code = code;
    throw error;
  }
  const locator = page.locator(selector).first();
  await locator.waitFor({ state: 'visible', timeout: Number(process.env.RPA_LOCATOR_TIMEOUT_MS || 1500) });
  await locator.click();
}

async function openRedConfirmationPage(page, flow) {
  const entrySelector = process.env.TAX_RED_CONFIRMATION_ENTRY_SELECTOR || flow.redConfirmationEntrySelector;
  if (entrySelector) await clickConfigured(page, entrySelector, 'RED_CONFIRMATION_ENTRY_SELECTOR_REQUIRED');
  const pageSelector = process.env.TAX_RED_CONFIRMATION_PAGE_SELECTOR || flow.redConfirmationPageSelector;
  if (!pageSelector) throw Object.assign(new Error('红字确认单页面缺少标定选择器'), { code: 'RED_CONFIRMATION_PAGE_SELECTOR_REQUIRED' });
  await page.locator(pageSelector).first().waitFor({ state: 'visible', timeout: Number(process.env.TAX_PORTAL_TIMEOUT_MS || 60000) });
}

async function enterRedInvoicePage(page, flow) {
  const entrySelector = process.env.TAX_RED_INVOICE_ENTRY_SELECTOR || flow.redInvoiceEntrySelector;
  if (entrySelector) await clickConfigured(page, entrySelector, 'RED_INVOICE_ENTRY_SELECTOR_REQUIRED');
  const readySelector = process.env.TAX_RED_INVOICE_PAGE_READY_SELECTOR || flow.redInvoicePageReadySelector || flow.invoicePageReadySelector;
  if (!readySelector) throw Object.assign(new Error('红字发票页面缺少就绪选择器'), { code: 'RED_INVOICE_PAGE_SELECTOR_REQUIRED' });
  await page.locator(readySelector).first().waitFor({ state: 'visible', timeout: Number(process.env.TAX_PORTAL_TIMEOUT_MS || 60000) });
}

async function prepareRedLetter(page, job, payload, flow, event, screenshot, api) {
  await openRedConfirmationPage(page, flow);
  if (job.resumeAction === 'check_counterparty') {
    const statusSelector = process.env.TAX_COUNTERPARTY_STATUS_SELECTOR || flow.counterpartyStatusSelector;
    const confirmedValue = String(process.env.TAX_COUNTERPARTY_CONFIRMED_VALUE || flow.counterpartyConfirmedValue || 'confirmed').trim().toLowerCase();
    const statusLocator = page.locator(statusSelector).first();
    await statusLocator.waitFor({ state: 'visible', timeout: Number(process.env.TAX_PORTAL_TIMEOUT_MS || 60000) });
    const status = String(await statusLocator.getAttribute('data-counterparty-status') || await statusLocator.textContent() || '').trim().toLowerCase();
    const evidence = await screenshot(page, job.id, 'red-confirmation-check');
    const result = await api(`/agent/api/jobs/${encodeURIComponent(job.id)}/red-confirmation-check`, {
      body: { agentId: process.env.AGENT_ID || process.env.COMPUTERNAME || 'local-vm-agent', confirmed: status === confirmedValue, evidenceFileId: evidence.id }
    });
    if (!result.canContinue) return false;
    await enterRedInvoicePage(page, flow);
    return true;
  }

  await event(job.id, { status: 'creating_confirmation', step: 'red_confirmation_filling', taxAuthPassed: true, message: '正在创建红字发票信息确认单' });
  const confirmationFields = fieldsWithFlowTargets(payload.automationFields || [], flow)
    .filter((field) => field.fieldKey === 'blueInvoice.number' || field.fieldKey === 'redLetter.reason');
  for (const field of confirmationFields) await fillField(page, field);
  const submitSelector = process.env.TAX_RED_CONFIRMATION_SUBMIT_SELECTOR || flow.redConfirmationSubmitSelector;
  await clickConfigured(page, submitSelector, 'RED_CONFIRMATION_SUBMIT_SELECTOR_REQUIRED');
  const numberSelector = process.env.TAX_RED_CONFIRMATION_NUMBER_SELECTOR || flow.redConfirmationNumberSelector;
  const numberLocator = page.locator(numberSelector).first();
  await numberLocator.waitFor({ state: 'visible', timeout: Number(process.env.FINAL_SUBMIT_TIMEOUT_MS || 60000) });
  const redConfirmationNo = String(await numberLocator.inputValue().catch(async () => await numberLocator.textContent()) || '').trim();
  if (!redConfirmationNo) throw Object.assign(new Error('税局未返回红字确认单编号'), { code: 'RED_CONFIRMATION_NUMBER_REQUIRED' });
  const evidence = await screenshot(page, job.id, 'red-confirmation-created');
  const result = await api(`/agent/api/jobs/${encodeURIComponent(job.id)}/red-confirmation-result`, {
    body: { agentId: process.env.AGENT_ID || process.env.COMPUTERNAME || 'local-vm-agent', redConfirmationNo, evidenceFileId: evidence.id }
  });
  if (!result.canContinue) return false;
  await enterRedInvoicePage(page, flow);
  return true;
}

async function runJiangsuSuzhou({ job, payload, event, screenshot, api, waitForFinalConfirm }) {
  const portalUrl = (payload.taxPortalLogin && payload.taxPortalLogin.portalUrl) || process.env.TAX_PORTAL_URL;
  if (!portalUrl) {
    const error = new Error('TAX_PORTAL_URL 未配置，不能打开真实税务局入口');
    error.code = 'TAX_PORTAL_URL_REQUIRED';
    throw error;
  }
  const { chromium } = requirePlaywright();
  const headless = process.env.HEADLESS === '1';
  const flow = await loadFlow(payload);
  const userDataDir = process.env.AGENT_USER_DATA_DIR || path.join(process.cwd(), 'logs', 'agent-profile');
  await fs.mkdir(userDataDir, { recursive: true });
  const browser = await chromium.launchPersistentContext(userDataDir, { headless, viewport: flow.viewport || { width: 1366, height: 900 }, acceptDownloads: true });
  const page = browser.pages()[0] || await browser.newPage();
  try {
    await event(job.id, { status: 'waiting_tax_auth', step: 'open_tax_portal', message: `打开税务局入口：${portalUrl}` });
    await page.goto(portalUrl, { waitUntil: 'domcontentloaded', timeout: Number(process.env.TAX_PORTAL_TIMEOUT_MS || 60000) });
    const secret = await api(`/agent/api/jobs/${encodeURIComponent(job.id)}/tax-login-secret`, {
      body: { agentId: process.env.AGENT_ID || process.env.COMPUTERNAME || 'local-vm-agent' }
    });
    await tryAutoLogin(page, job, event, screenshot, {
      ...payload,
      taxPortalLogin: {
        ...(payload.taxPortalLogin || {}),
        ...((secret && secret.taxPortalLogin) || {})
      }
    });
    const loginEvidence = await screenshot(page, job.id, 'login');
    await event(job.id, {
      status: 'waiting_tax_auth',
      step: 'login_waiting',
      message: '请老板完成税务局扫码、人脸、短信或企业授权验证',
      evidenceFileId: loginEvidence.id
    });
    const auth = await waitForTaxAuth(page, payload, flow, Number(process.env.TAX_AUTH_TIMEOUT_MS || 10 * 60 * 1000));
    const isRedLetter = payload.sourceChannel === 'red_letter';
    if (isRedLetter) {
      const canContinue = await prepareRedLetter(page, job, payload, flow, event, screenshot, api);
      if (!canContinue) return;
    }
    await event(job.id, {
      status: 'filling', step: 'tax_auth_passed', taxAuthPassed: true,
      message: `税局登录和企业身份校验通过：${auth.actualTaxNumber}`, pageUrl: auth.pageUrl, adapterVersion: flow.version
    });

    const fields = fieldsWithFlowTargets(payload.automationFields || [], flow)
      .filter((field) => !isRedLetter || !['blueInvoice.number', 'redLetter.reason'].includes(field.fieldKey));
    for (const field of fields) {
      const filled = await fillField(page, field);
      await event(job.id, {
        status: 'filling',
        step: filled.skipped ? 'field_skipped' : 'field_filled',
        message: filled.skipped ? `跳过非必填字段：${field.label}` : `${field.label} 已录入（${filled.strategy}）`
      });
    }

    const comparison = await compareFields(page, fields);
    const precheckFile = await screenshot(page, job.id, 'precheck');
    const precheckStatus = config.rpaMode === 'real_submit' ? 'precheck_waiting_confirm' : 'precheck_completed';
    await event(job.id, {
      status: precheckStatus,
      step: 'precheck',
      message: `请开票员核对税局页面与字段清单是否一致：${payload.requestNo}`,
      evidenceFileId: precheckFile.id,
      fieldComparisonPassed: comparison.passed,
      differences: comparison.differences,
      comparisons: comparison.comparisons,
      adapterVersion: flow.version,
      pageUrl: page.url()
    });
    if (!comparison.passed) {
      const error = new Error(`税局字段读回比对失败：${comparison.differences.map((item) => item.label || item.fieldKey).join('、')}`);
      error.code = 'FIELD_COMPARISON_FAILED';
      throw error;
    }
    if (config.rpaMode !== 'real_submit') return;
    const confirmed = await waitForFinalConfirm(job.id);
    if (!confirmed.submitAuthorization || !confirmed.submitAuthorization.submitPermitId) {
      const error = new Error('中控最终放行未返回一次性提交许可');
      error.code = 'SUBMIT_PERMIT_REQUIRED';
      throw error;
    }
    const preSubmitFile = await screenshot(page, job.id, 'pre-submit');
    await event(job.id, { status: 'submitting', step: 'pre_submit_evidence', evidenceFileId: preSubmitFile.id, message: '已保存最终提交前证据' });
    let submitAttempted = false;
    try {
      submitAttempted = true;
      await clickFinalSubmit(page, flow);
      await event(job.id, { status: 'submitting', step: 'final_submit_clicked', submitAttempted: true, message: '已点击税局最终提交' });
      const formalInvoiceNumber = await extractInvoiceNumber(page, flow);
      const resultEvidenceFile = await screenshot(page, job.id, 'issued');
      const formalInvoiceFileIds = await uploadFormalFiles(page, job, api, flow);
      await api(`/agent/api/jobs/${encodeURIComponent(job.id)}/result`, {
        body: {
          agentId: process.env.AGENT_ID || process.env.COMPUTERNAME || 'local-vm-agent',
          success: true,
          submitPermitId: confirmed.submitAuthorization.submitPermitId,
          formalInvoiceNumber,
          formalInvoiceFileIds,
          resultEvidenceFileId: resultEvidenceFile.id
        }
      });
    } catch (error) {
      error.submitAttempted = submitAttempted;
      throw error;
    }
  } finally {
    await browser.close();
  }
}

module.exports = {
  fillField,
  compareFields,
  extractInvoiceNumber,
  fieldsWithFlowTargets,
  formalDownloadTargets,
  prepareRedLetter,
  waitForTaxAuth,
  tryAutoLogin,
  runJiangsuSuzhou
};
