const assert = require('node:assert/strict');

const { fieldsWithFlowTargets, fillField, runJiangsuSuzhou } = require('../src/agent/rpa-runner');

function missingLocator() {
  return {
    first() { return this; },
    async waitFor() { throw new Error('missing'); }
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
  console.log('RPA runner 测试通过：必填字段缺定位会阻断，非必填缺定位会跳过。');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
