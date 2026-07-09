const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders: adminRequestHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-inventory-reporting-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'test-admin-key';
process.env.AUTH_MODE = 'demo';
process.env.DEMO_SHARED_ACCOUNT_ID = 'inventory_client';
process.env.DEMO_SHARED_TENANT_ID = 'default';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';

const { createServer } = require('../src/server');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

function jsonHeaders(extra = {}) {
  return { 'Content-Type': 'application/json', ...extra };
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const adminLogin = await request(baseUrl, '/admin/auth/login', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        adminKey: 'test-admin-key',
        tenantId: 'default',
        accountId: 'owner',
        displayName: '财务管理员'
      })
    });
    assert.equal(adminLogin.response.status, 200, JSON.stringify(adminLogin.data));
    assert.ok(adminLogin.data.permissions.includes('invoice.inventory.manage'));
    assert.ok(adminLogin.data.permissions.includes('tax_reporting.manage'));
    const adminHeaders = adminRequestHeaders(adminSessionFromLogin(adminLogin), 'POST', {
      'Content-Type': 'application/json'
    });

    const member = await request(baseUrl, '/admin/api/members', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        accountId: 'issuer-only',
        displayName: '普通开票员',
        roles: ['issuer'],
        password: 'ChangeMe123!'
      })
    });
    assert.equal(member.response.status, 201, JSON.stringify(member.data));

    const issuerLogin = await request(baseUrl, '/admin/auth/login', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        tenantId: 'default',
        accountId: 'issuer-only',
        password: 'ChangeMe123!'
      })
    });
    assert.equal(issuerLogin.response.status, 200, JSON.stringify(issuerLogin.data));
    const issuerHeaders = adminRequestHeaders(adminSessionFromLogin(issuerLogin), 'POST', {
      'Content-Type': 'application/json'
    });
    const clientLogin = await request(baseUrl, '/v1/auth/login', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({
        deviceId: 'inventory_client_device',
        legacyAccountId: 'inventory_client'
      })
    });
    assert.equal(clientLogin.response.status, 200, JSON.stringify(clientLogin.data));
    const clientHeaders = jsonHeaders({ Authorization: `Bearer ${clientLogin.data.token}` });

    const inventoryMissingReason = await request(baseUrl, '/issuer/api/invoice-inventory/operations', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ type: 'sync_stock', operator: '财务管理员', quantity: 10 })
    });
    assert.equal(inventoryMissingReason.response.status, 400);

    const inventory = await request(baseUrl, '/issuer/api/invoice-inventory/operations', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        type: 'sync_stock',
        invoiceType: '数电票',
        quantity: 10,
        operator: '财务管理员',
        reason: '月初同步库存'
      })
    });
    assert.equal(inventory.response.status, 201, JSON.stringify(inventory.data));
    assert.equal(inventory.data.operation.reason, '月初同步库存');

    const forbiddenInventory = await request(baseUrl, '/issuer/api/invoice-inventory/operations', {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({
        type: 'blank_void',
        quantity: 1,
        operator: '普通开票员',
        reason: '测试越权'
      })
    });
    assert.equal(forbiddenInventory.response.status, 403);

    const inventoryList = await request(baseUrl, '/issuer/api/invoice-inventory', { headers: issuerHeaders });
    assert.equal(inventoryList.response.status, 200, JSON.stringify(inventoryList.data));
    assert.equal(inventoryList.data.operations.length, 1);
    assert.equal(inventoryList.data.summary.total, 10);
    const clientInventoryList = await request(baseUrl, '/v1/invoice-inventory', { headers: clientHeaders });
    assert.equal(clientInventoryList.response.status, 200, JSON.stringify(clientInventoryList.data));
    assert.equal(clientInventoryList.data.operations.length, 1);
    assert.equal(clientInventoryList.data.summary.total, 10);
    assert.equal(clientInventoryList.data.summary.available, 10);
    assert.equal(clientInventoryList.data.summary.byInvoiceType['数电票'], 10);

    for (const operation of [
      { type: 'online_apply', quantity: 5, reason: '申领到账' },
      { type: 'distribute', quantity: 3, reason: '分发到开票终端' },
      { type: 'blank_void', quantity: 2, reason: '空白票作废' }
    ]) {
      const result = await request(baseUrl, '/issuer/api/invoice-inventory/operations', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          ...operation,
          invoiceType: '数电票',
          operator: '财务管理员'
        })
      });
      assert.equal(result.response.status, 201, JSON.stringify(result.data));
    }

    const balancedInventory = await request(baseUrl, '/issuer/api/invoice-inventory', { headers: issuerHeaders });
    assert.equal(balancedInventory.response.status, 200, JSON.stringify(balancedInventory.data));
    assert.equal(balancedInventory.data.operations.length, 4);
    assert.equal(balancedInventory.data.summary.available, 10);
    assert.equal(balancedInventory.data.summary.inbound, 5);
    assert.equal(balancedInventory.data.summary.outbound, 5);
    assert.equal(balancedInventory.data.operations[0].balanceAfter, 10);

    const insufficientInventory = await request(baseUrl, '/issuer/api/invoice-inventory/operations', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        type: 'distribute',
        invoiceType: '数电票',
        quantity: 11,
        operator: '财务管理员',
        reason: '超过当前结余'
      })
    });
    assert.equal(insufficientInventory.response.status, 409);
    assert.equal(insufficientInventory.data.code, 'INVENTORY_BALANCE_INSUFFICIENT');

    const reporting = await request(baseUrl, '/issuer/api/tax-reporting/records', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        type: 'clear_card',
        period: '2026-07',
        status: 'done',
        operator: '财务管理员',
        reason: '清卡完成截图已留存',
        detail: { source: 'manual' }
      })
    });
    assert.equal(reporting.response.status, 201, JSON.stringify(reporting.data));
    assert.equal(reporting.data.record.period, '2026-07');

    const forbiddenReporting = await request(baseUrl, '/issuer/api/tax-reporting/records', {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({
        type: 'summary',
        operator: '普通开票员',
        reason: '测试越权'
      })
    });
    assert.equal(forbiddenReporting.response.status, 403);

    const reportingList = await request(baseUrl, '/issuer/api/tax-reporting', { headers: issuerHeaders });
    assert.equal(reportingList.response.status, 200, JSON.stringify(reportingList.data));
    assert.equal(reportingList.data.records.length, 1);
    assert.equal(reportingList.data.records[0].reason, '清卡完成截图已留存');
    assert.match(reportingList.data.summary.currentPeriod, /^\d{4}-(0[1-9]|1[0-2])$/);
    assert.equal(reportingList.data.bridge.configured, false);
    assert.equal(reportingList.data.bridge.status, 'not_configured');
    const clientReportingList = await request(baseUrl, '/v1/tax-reporting', { headers: clientHeaders });
    assert.equal(clientReportingList.response.status, 200, JSON.stringify(clientReportingList.data));
    assert.equal(clientReportingList.data.records.length, 1);
    assert.equal(clientReportingList.data.records[0].reason, '清卡完成截图已留存');

    const clientReporting = await request(baseUrl, '/v1/tax-reporting/records', {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({
        type: 'monitoring',
        period: '2026-07',
        status: 'recorded',
        operator: '客户经办人',
        reason: '监控信息已核对'
      })
    });
    assert.equal(clientReporting.response.status, 201, JSON.stringify(clientReporting.data));
    assert.equal(clientReporting.data.record.reason, '监控信息已核对');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run()
  .then(() => console.log('invoice-inventory-reporting.test.js passed'))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
