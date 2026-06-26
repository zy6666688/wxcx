const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Blob } = require('node:buffer');
const XLSX = require('xlsx');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-batch-import-test-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';

const { createServer } = require('../src/server');
const { parseImportFile } = require('../src/batch-import-service');

function csv(rows) {
  return rows
    .map((row) => row.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
}

function workbookBuffer(rows, decorateSheet) {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  if (decorateSheet) decorateSheet(sheet);
  XLSX.utils.book_append_sheet(workbook, sheet, '导入模板');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function login(baseUrl) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId: 'batch_import_device_12345678',
      legacyAccountId: 'batch_import_account'
    })
  });
  assert.equal(result.response.status, 200);
  return `Bearer ${result.data.token}`;
}

async function getTenantId(baseUrl, token) {
  const result = await request(baseUrl, '/v1/tenant/preferences', {
    headers: { Authorization: token }
  });
  assert.equal(result.response.status, 200);
  return result.data.account.tenantId;
}

async function uploadImport(baseUrl, token, fileName, content, mimeType) {
  const form = new FormData();
  form.append('file', new Blob([content], { type: mimeType }), fileName);
  const response = await fetch(`${baseUrl}/v1/batches/import`, {
    method: 'POST',
    headers: { Authorization: token },
    body: form
  });
  const data = await response.json();
  return { response, data };
}

function runParserAssertions() {
  const parsed = parseImportFile({
    fileName: 'invalid-rate.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv([
      ['发票序号', '购买方全称', '信用代码', '项目名称', '单位', '数量', '单价', '税率'],
      ['A1', '税率异常客户有限公司', '91320594MA21ABCD12', '*现代服务*咨询服务费', '项', '1', '100', '3%-13%']
    ]), 'utf8')
  });
  assert.equal(parsed.tasks.length, 1);
  assert.equal(parsed.importReport.errorRows.length, 1);
  assert.match(parsed.tasks[0].importErrors[0], /税率/);

  const numericRate = parseImportFile({
    fileName: 'numeric-rate.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: workbookBuffer([
      ['发票序号', '购买方全称', '信用代码', '项目名称', '单位', '数量', '单价', '税率'],
      ['A1', '百分比客户有限公司', '91320594MA21ABCD19', '*现代服务*咨询服务费', '项', '1', '1000', 0.06]
    ], (sheet) => {
      sheet.H2.z = '0%';
    })
  });
  assert.equal(numericRate.tasks[0].items[0].taxRate, '6%');

  const noRateColumn = parseImportFile({
    fileName: 'no-rate.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv([
      ['发票序号', '购买方全称', '信用代码', '项目名称', '单位', '数量', '单价'],
      ['A1', '无税率列客户有限公司', '91320594MA21ABCD20', '*现代服务*咨询服务费', '项', '1', '1000']
    ]), 'utf8')
  });
  assert.equal(noRateColumn.tasks[0].items[0].taxRate, '');

  assert.throws(() => parseImportFile({
    fileName: 'missing-core.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv([
      ['购买方全称', '信用代码', '项目名称'],
      ['缺列客户有限公司', '91320594MA21ABCD13', '*现代服务*咨询服务费']
    ]), 'utf8')
  }), /缺少核心列/);

  const priceModes = parseImportFile({
    fileName: 'price-mode.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv([
      ['发票序号', '购买方全称', '信用代码', '项目名称', '单位', '数量', '含税单价', '税率'],
      ['A1', '含税客户有限公司', '91320594MA21ABCD15', '*现代服务*咨询服务费', '项', '1', '1060', '6%'],
      ['A2', '不含税客户有限公司', '91320594MA21ABCD16', '*现代服务*咨询服务费', '项', '1', '1000', '6%']
    ]), 'utf8')
  });
  assert.equal(priceModes.tasks[0].priceMode, 'tax_included');
  assert.equal(priceModes.tasks[0].includeTax, true);

  const excluded = parseImportFile({
    fileName: 'excluded-price.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv([
      ['发票序号', '购买方全称', '信用代码', '项目名称', '单位', '数量', '不含税单价', '税率'],
      ['A1', '不含税客户有限公司', '91320594MA21ABCD16', '*现代服务*咨询服务费', '项', '1', '1000', '6%']
    ]), 'utf8')
  });
  assert.equal(excluded.tasks[0].priceMode, 'tax_excluded');
  assert.equal(excluded.tasks[0].includeTax, false);

  const businessTag = parseImportFile({
    fileName: 'business-tag.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv([
      ['发票序号', '购买方全称', '信用代码', '发票类型', '特定业务标签', '项目名称', '单位', '数量', '不含税单价', '税率'],
      ['A1', '建筑客户有限公司', '91320594MA21ABCD18', '数电票（普通）', '建筑服务', '*建筑服务*工程服务费', '项', '1', '1000', '9%']
    ]), 'utf8')
  });
  assert.equal(businessTag.tasks[0].businessTag, 'building_service');

  const conflict = parseImportFile({
    fileName: 'conflict-price.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv([
      ['发票序号', '购买方全称', '信用代码', '项目名称', '单位', '数量', '含税', '不含税单价', '税率'],
      ['A1', '冲突客户有限公司', '91320594MA21ABCD17', '*现代服务*咨询服务费', '项', '1', '是', '1000', '6%']
    ]), 'utf8')
  });
  assert.equal(conflict.importReport.errorRows.length, 1);
  assert.match(conflict.tasks[0].importErrors[0], /价格口径/);
}

async function run() {
  runParserAssertions();

  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const token = await login(baseUrl);
    const jsonHeaders = { Authorization: token, 'Content-Type': 'application/json' };

    const seller = await request(baseUrl, '/admin/api/tenant/seller-profile', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: await getTenantId(baseUrl, token),
        companyName: '批量导入销售方有限公司',
        taxNumber: '91320594MA21TE5TA1',
        address: '苏州市工业园区导入路1号',
        phone: '0512-88889999'
      })
    });
    assert.equal(seller.response.status, 200);

    const csvImport = await uploadImport(
      baseUrl,
      token,
      'batch.csv',
      csv([
        ['发票序号', '购买方全称', '信用代码', '地址', '发票类型', '项目名称', '规格型号', '单位', '数量', '单价', '税率', '备注'],
        ['IMP-1', '批量导入客户有限公司', '91320594MA21ABCD11', '苏州市测试路88号', '增值税电子普通发票', '*现代服务*咨询服务费', '标准', '项', '1', '106', '3%', '首行备注'],
        ['IMP-1', '批量导入客户有限公司', '91320594MA21ABCD11', '苏州市测试路88号', '增值税电子普通发票', '*信息技术服务*技术服务费', '标准', '项', '1', '212', '6%', '第二行备注']
      ]),
      'text/csv'
    );
    assert.equal(csvImport.response.status, 201, JSON.stringify(csvImport.data));
    assert.equal(csvImport.data.importReport.totalRows, 2);
    assert.equal(csvImport.data.importReport.createdInvoiceCount, 1);
    assert.equal(csvImport.data.batch.taskCount, 1);
    assert.equal(csvImport.data.batch.tasks[0].items.length, 2);
    assert.equal(csvImport.data.batch.tasks[0].priceMode, 'tax_included');
    assert.equal(csvImport.data.batch.tasks[0].items[0].taxRate, '6%');
    assert.match(csvImport.data.batch.tasks[0].warnings.join('；'), /原填税率 3% 已按政策库锁定为 6%/);
    assert.equal(csvImport.data.batch.tasks[0].items[0].standardUnitPrice, '100.00');
    assert.equal(csvImport.data.batch.tasks[0].items[0].taxClassificationCode, '3040603990000000000');
    assert.equal(csvImport.data.batch.invalidCount, 0);

    const batchId = csvImport.data.batch.id;
    const taskId = csvImport.data.batch.tasks[0].id;
    const repaired = await request(baseUrl, `/v1/batches/${batchId}/tasks/${taskId}`, {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({
        buyerAddress: '苏州市测试路99号'
      })
    });
    assert.equal(repaired.response.status, 200);
    assert.equal(repaired.data.batch.invalidCount, 0);

    const payment = await request(baseUrl, '/v1/payments/orders', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ batchId, riskAccepted: true })
    });
    assert.equal(payment.response.status, 201, JSON.stringify(payment.data));

    const paid = await request(baseUrl, `/v1/payments/orders/${payment.data.order.id}/demo-pay`, {
      method: 'POST',
      headers: jsonHeaders
    });
    assert.equal(paid.response.status, 200);

    const submitted = await request(baseUrl, `/v1/batches/${batchId}/confirm`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ paymentOrderId: payment.data.order.id })
    });
    assert.equal(submitted.response.status, 200, JSON.stringify(submitted.data));
    assert.equal(submitted.data.invoiceRequests.length, 1);
    assert.equal(submitted.data.invoiceRequests[0].items[0].accountSubjectCode, '600101');

    const exported = await fetch(`${baseUrl}/issuer/api/requests/export.csv`, {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(exported.status, 200);
    const exportText = await exported.text();
    assert.match(exportText, /税收分类编码/);
    assert.match(exportText, /会计科目编码/);
    assert.match(exportText, /价格口径/);
    assert.match(exportText, /标准单价/);
    assert.match(exportText, /3040603990000000000/);

    const xlsxImport = await uploadImport(
      baseUrl,
      token,
      'batch.xlsx',
      workbookBuffer([
        ['发票序号', '购买方全称', '信用代码', '地址', '发票类型', '项目名称', '单位', '数量', '单价', '税率', '入口收费站', '出口收费站', '未知业务列'],
        ['TOLL-1', '通行费客户有限公司', '91320594MA21ABCD14', '苏州市高速路1号', '数电票（通行费）', '*通行费*高速通行费', '次', '1', '30', '3%', '苏州东', '南京南', '保留信息']
      ]),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    assert.equal(xlsxImport.response.status, 201, JSON.stringify(xlsxImport.data));
    assert.equal(xlsxImport.data.batch.tasks[0].special.tollEntry, '苏州东');
    assert.equal(xlsxImport.data.batch.tasks[0].special.tollExit, '南京南');
    assert.match(xlsxImport.data.batch.tasks[0].remark, /未知业务列=保留信息/);

    const mappingGet = await request(baseUrl, '/issuer/api/tax-mappings', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(mappingGet.response.status, 200);
    assert.ok(mappingGet.data.mappings.length >= 5);

    const mappingPut = await request(baseUrl, '/issuer/api/tax-mappings', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operator: '映射管理员',
        mappings: mappingGet.data.mappings
      })
    });
    assert.equal(mappingPut.response.status, 200);
    assert.equal(mappingPut.data.updatedBy, '映射管理员');

    console.log('批量导入测试通过：CSV/XLSX 上传、分组、映射、支付提交和接收端 CSV 导出均正常。');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
