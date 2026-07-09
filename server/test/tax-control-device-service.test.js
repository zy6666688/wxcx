const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `tax-control-device-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';
process.env.TAX_CONTROL_REPORT_ENABLED = '1';
process.env.TAX_CONTROL_REPORT_TIMEOUT_MS = '10000';

async function run() {
  await fs.mkdir(temporaryDirectory, { recursive: true });
  const bridgeScript = path.join(temporaryDirectory, 'bridge.js');
  await fs.writeFile(bridgeScript, `
let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const payload = JSON.parse(input || '{}');
  process.stdout.write(JSON.stringify({
    type: payload.type,
    period: payload.period,
    status: 'done',
    reason: '真实税控盘桥模拟完成',
    detail: { lockDate: '2026-08-15' }
  }));
});
`, 'utf8');
  process.env.TAX_CONTROL_REPORT_COMMAND = process.execPath;
  process.env.TAX_CONTROL_REPORT_ARGS = JSON.stringify([bridgeScript]);

  const { getTaxControlReportStatus, runTaxControlAutoReport } = require('../src/tax-control-device-service');
  const { listTaxReportingRecords } = require('../src/tax-reporting-service');
  const identity = { accountId: 'device-client', tenantId: 'tenant-device' };

  try {
    assert.equal(getTaxControlReportStatus().configured, true);
    assert.equal(getTaxControlReportStatus().command, path.basename(process.execPath));
    const result = await runTaxControlAutoReport(identity, {
      type: 'clear_card',
      period: '2026-07',
      operator: '自动抄报'
    });
    assert.equal(result.record.status, 'done');
    assert.equal(result.record.reason, '真实税控盘桥模拟完成');
    assert.equal(result.record.detail.lockDate, '2026-08-15');
    assert.equal(result.record.detail.automated, true);

    const list = await listTaxReportingRecords(identity);
    assert.equal(list.records.length, 1);
    assert.equal(list.records[0].type, 'clear_card');

    await fs.writeFile(bridgeScript, `
let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const payload = JSON.parse(input || '{}');
  process.stdout.write(JSON.stringify({
    type: payload.type,
    period: payload.period,
    status: 'failed',
    code: 'TAX_BUREAU_REJECTED',
    reason: '税局未确认清卡'
  }));
});
`, 'utf8');
    await assert.rejects(
      () => runTaxControlAutoReport(identity, {
        type: 'clear_card',
        period: '2026-07',
        operator: '自动抄报'
      }),
      (error) => error.code === 'TAX_BUREAU_REJECTED'
    );
    const afterFailure = await listTaxReportingRecords(identity);
    assert.equal(afterFailure.records.length, 2);
    assert.equal(afterFailure.records[0].status, 'failed');
    assert.equal(afterFailure.records[0].detail.automated, true);
    assert.equal(afterFailure.records[0].detail.errorCode, 'TAX_BUREAU_REJECTED');

    console.log('tax-control-device-service.test.js passed');
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
