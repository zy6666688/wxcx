const assert = require('node:assert/strict');

const { compareFields, fieldsWithFlowTargets, fillField, runJiangsuSuzhou, tryAutoLogin, waitForTaxAuth } = require('../src/agent/rpa-runner');

function missingLocator() {
  return {
    first() { return this; },
    async waitFor() { throw new Error('missing'); }
  };
}

function visibleLocator(name, calls) {
  return {
    first() { return this; },
    async waitFor() {},
    async fill(value) { calls.push(['fill', name, value]); },
    async click() { calls.push(['click', name]); }
  };
}

async function run() {
  const page = {
    locator: () => missingLocator(),
    getByLabel: () => missingLocator(),
    getByPlaceholder: () => missingLocator()
  };
  await assert.rejects(
    () => fillField(page, {
      fieldKey: 'buyer.companyName',
      label: '购买方名称',
      value: '测试公司',
      required: true
    }),
    /税局页面未找到必填字段/
  );
  const skipped = await fillField(page, {
    fieldKey: 'remark',
    label: '备注',
    value: '',
    required: false
  });
  assert.equal(skipped.skipped, true);
  const [merged] = fieldsWithFlowTargets([{
    fieldKey: 'buyer.companyName',
    label: '购买方名称',
    fillTarget: { label: '旧标签' }
  }], {
    fieldTargets: {
      'buyer.companyName': { selector: '#buyerName', label: '新标签' }
    }
  });
  assert.equal(merged.fillTarget.selector, '#buyerName');
  assert.equal(merged.fillTarget.label, '新标签');
  const oldPortalUrl = process.env.TAX_PORTAL_URL;
  delete process.env.TAX_PORTAL_URL;
  await assert.rejects(
    () => runJiangsuSuzhou({
      job: { id: 'job-test' },
      payload: { automationFields: [] },
      event: async () => {},
      screenshot: async () => '',
      api: async () => {},
      waitForFinalConfirm: async () => {}
    }),
    (error) => error && error.code === 'TAX_PORTAL_URL_REQUIRED'
  );
  if (oldPortalUrl) process.env.TAX_PORTAL_URL = oldPortalUrl;

  const oldLoginEnv = {
    TAX_LOGIN_USERNAME: process.env.TAX_LOGIN_USERNAME,
    TAX_LOGIN_PASSWORD: process.env.TAX_LOGIN_PASSWORD,
    TAX_LOGIN_USERNAME_SELECTOR: process.env.TAX_LOGIN_USERNAME_SELECTOR,
    TAX_LOGIN_PASSWORD_SELECTOR: process.env.TAX_LOGIN_PASSWORD_SELECTOR,
    TAX_LOGIN_SUBMIT_SELECTOR: process.env.TAX_LOGIN_SUBMIT_SELECTOR,
    TAX_LOGIN_SEND_CODE_SELECTOR: process.env.TAX_LOGIN_SEND_CODE_SELECTOR,
    TENANT_TAX_PASSWORD: process.env.TENANT_TAX_PASSWORD
  };
  delete process.env.TAX_LOGIN_USERNAME;
  delete process.env.TAX_LOGIN_PASSWORD;
  const notAttempted = await tryAutoLogin(page, { id: 'job-test' }, async () => {}, async () => '');
  assert.equal(notAttempted.attempted, false);

  const calls = [];
  const events = [];
  process.env.TAX_LOGIN_USERNAME_SELECTOR = '#user';
  process.env.TAX_LOGIN_PASSWORD_SELECTOR = '#password';
  process.env.TAX_LOGIN_SUBMIT_SELECTOR = '#login';
  process.env.TAX_LOGIN_SEND_CODE_SELECTOR = '#send-code';
  const loginPage = {
    locator: (selector) => visibleLocator(selector, calls),
    getByLabel: () => missingLocator(),
    getByPlaceholder: () => missingLocator(),
    getByText: () => missingLocator(),
    async waitForTimeout() {}
  };
  const loginResult = await tryAutoLogin(
    loginPage,
    { id: 'job-test' },
    async (jobId, event) => events.push({ jobId, event }),
    async () => '',
    { taxPortalLogin: { account: 'tenant-tax-account', password: 'test-password' } }
  );
  assert.equal(loginResult.attempted, true);
  assert.equal(loginResult.codeClicked, true);
  assert.deepEqual(calls, [
    ['fill', '#user', 'tenant-tax-account'],
    ['fill', '#password', 'test-password'],
    ['click', '#login'],
    ['click', '#send-code']
  ]);
  assert.ok(events.some(({ event }) => event.step === 'verification_code_requested'));

  const authLocators = {
    '#logged-in': visibleLocator('#logged-in', []),
    '#enterprise': {
      ...visibleLocator('#enterprise', []),
      async textContent() { return '91320594MA21TE5TA1'; },
      async inputValue() { return ''; }
    },
    '#invoice-page': visibleLocator('#invoice-page', [])
  };
  const authPage = {
    locator(selector) { return authLocators[selector] || missingLocator(); },
    url() { return 'https://tax.example/invoice'; }
  };
  await waitForTaxAuth(authPage, { seller: { taxNumber: '91320594MA21TE5TA1' } }, {
    loginSuccessSelector: '#logged-in',
    enterpriseTaxNumberSelector: '#enterprise',
    invoicePageReadySelector: '#invoice-page'
  }, 100);
  await assert.rejects(
    () => waitForTaxAuth(authPage, { seller: { taxNumber: 'WRONG' } }, {
      loginSuccessSelector: '#logged-in', enterpriseTaxNumberSelector: '#enterprise', invoicePageReadySelector: '#invoice-page'
    }, 100),
    (error) => error.code === 'TAX_ENTERPRISE_MISMATCH'
  );

  const comparisonLocator = {
    first() { return this; }, async waitFor() {}, async inputValue() { return '106.00'; }
  };
  const comparison = await compareFields({ locator: () => comparisonLocator, getByLabel: () => comparisonLocator, getByPlaceholder: () => comparisonLocator }, [{
    fieldKey: 'totals.amountWithTax', label: '价税合计', value: '106', required: true, validationRule: 'money', fillTarget: { selector: '#amount' }
  }]);
  assert.equal(comparison.passed, true);
  for (const [key, value] of Object.entries(oldLoginEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  console.log('RPA runner 测试通过：必填字段缺定位会阻断，非必填缺定位会跳过。');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
