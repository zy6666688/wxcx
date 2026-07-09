'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const XLSX = require('xlsx');
const config = require('../src/config');
const { transitionInvoiceRequest } = require('../src/invoice-request-transition-service');

const baseUrl = String(process.env.E2E_BASE_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
const outputDirectory = path.join(__dirname, '..', 'test-data');
const taxCode = '3040603990000000000';
const taxName = '其他咨询服务';

function stamp(date = new Date()) {
  return date.toISOString().replace(/\D/g, '').slice(0, 14);
}

async function request(pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const contentType = response.headers.get('content-type') || '';
  const body = contentType.includes('application/json')
    ? await response.json()
    : await response.text();
  if (!response.ok) {
    const error = new Error(body.displayMessage || body.message || `${response.status} ${pathname}`);
    error.statusCode = response.status;
    error.code = body.code || `HTTP_${response.status}`;
    throw error;
  }
  return body;
}

function jsonHeaders(token, extra = {}) {
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra
  };
}

function adminHeaders() {
  return jsonHeaders('', { 'X-Admin-Key': config.adminKey });
}

async function createClientSession() {
  const configuredLegacyAccountId = process.env.E2E_LEGACY_ACCOUNT_ID;
  const legacyAccountId = configuredLegacyAccountId === '-'
    ? ''
    : configuredLegacyAccountId === undefined
      ? config.demoSharedAccountId
      : String(configuredLegacyAccountId || '').trim();
  const input = {
    code: 'local-e2e-seed',
    deviceId: String(process.env.E2E_DEVICE_ID || 'local_e2e_seed_device')
  };
  if (legacyAccountId) input.legacyAccountId = legacyAccountId;
  return request('/v1/auth/login', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify(input)
  });
}

async function resolveQualifiedInvoiceType(token) {
  const seller = await request('/v1/tenant/seller-profile', {
    headers: jsonHeaders(token)
  });
  const profile = seller.profile || {};
  const qualifiedTypes = Array.isArray(profile.qualifiedInvoiceTypes)
    ? profile.qualifiedInvoiceTypes.filter(Boolean)
    : [];
  if (!qualifiedTypes.length) {
    throw Object.assign(
      new Error('当前销售方没有可用于正式开具链路的合格票种，请先完成销售方资质配置'),
      { code: 'SELLER_QUALIFICATION_REQUIRED' }
    );
  }
  const preferred = process.env.E2E_INVOICE_TYPE;
  if (preferred) {
    if (!qualifiedTypes.includes(preferred)) {
      throw Object.assign(
        new Error(`指定票种 ${preferred} 不在当前销售方合格票种中：${qualifiedTypes.join('、')}`),
        { code: 'E2E_INVOICE_TYPE_NOT_QUALIFIED' }
      );
    }
    return preferred;
  }
  return qualifiedTypes.includes('数电票（普通）')
    ? '数电票（普通）'
    : qualifiedTypes[0];
}

function invoiceInput(runId, role, index, invoiceType) {
  const buyerTaxNumber = `91320594MA21${runId.slice(-5)}${index}`;
  return {
    submissionId: `${runId}-${role}`,
    invoiceType,
    includeTax: true,
    buyer: {
      companyName: `E2E-TEST-${runId.slice(-6)}-${role}-购方有限公司`,
      taxNumber: buyerTaxNumber
    },
    items: [{
      name: '*现代服务*E2E测试服务费',
      unit: '项',
      quantity: 1,
      unitPrice: 106,
      taxRate: '6%',
      taxClassificationCode: taxCode,
      taxClassificationName: taxName,
      amountWithoutTax: '100.00',
      taxAmount: '6.00',
      amount: '106.00'
    }],
    totalAmount: '106.00',
    remark: `E2E-TEST ${runId}，仅限本地开发验收`,
    buyerMeta: {
      headerType: 'company',
      verified: true,
      selectedCompanyId: buyerTaxNumber,
      sourceLabel: 'E2E测试数据',
      matchStatus: '本地测试数据',
      verifiedAt: new Date().toISOString()
    }
  };
}

async function createInvoice(token, runId, role, index, invoiceType) {
  const input = invoiceInput(runId, role, index, invoiceType);
  const result = await request('/v1/invoice-requests', {
    method: 'POST',
    headers: jsonHeaders(token, { 'Idempotency-Key': `seed:${runId}:invoice:${index}` }),
    body: JSON.stringify(input)
  });
  return result.request;
}

async function issuerRequest(requestId) {
  return (await request(`/issuer/api/requests/${encodeURIComponent(requestId)}`, {
    headers: adminHeaders()
  })).request;
}

async function markIssued(requestId, formalInvoiceNumber) {
  await request(`/issuer/api/compliance/reviews/${encodeURIComponent(requestId)}/approve`, {
    method: 'POST',
    headers: adminHeaders(),
    body: JSON.stringify({ operator: 'E2E测试会计', note: '仅限本地开发验收' })
  });
  const current = await issuerRequest(requestId);
  try {
    const result = await request(`/issuer/api/requests/${encodeURIComponent(requestId)}`, {
      method: 'PATCH',
      headers: adminHeaders(),
      body: JSON.stringify({
        expectedVersion: current.version,
        operator: 'E2E测试开票员',
        status: 'issued',
        formalInvoiceNumber,
        formalInvoiceUrl: `https://example.test/${encodeURIComponent(formalInvoiceNumber)}.pdf`,
        reason: 'E2E测试数据：模拟正式发票回传'
      })
    });
    return result.request || result;
  } catch (error) {
    if (error.code !== 'REAL_ISSUE_CAPABILITY_UNAVAILABLE') throw error;
    const fixture = await transitionInvoiceRequest({
      tenantId: current.tenantId,
      requestId,
      toStatus: 'issued',
      expectedVersion: current.version,
      actor: { displayName: 'E2E本地测试夹具', role: 'test_fixture' },
      reason: '本地开发验收夹具：未调用真实税局或 Provider，不作为正式开票证据',
      metadata: {
        fixture: true,
        officialEvidence: false,
        capabilityReasonCodes: current.executionDecision?.reasonCodes || []
      },
      mutate(target) {
        target.formalInvoiceNumber = formalInvoiceNumber;
        target.formalInvoiceUrl = `https://example.test/${encodeURIComponent(formalInvoiceNumber)}.pdf`;
        target.issuedAt = new Date().toISOString();
        target.testFixture = true;
      }
    });
    return fixture.request;
  }
}

async function createRedRequest(token, runId, blueRequest, role, confirmationStatus) {
  const result = await request(
    `/v1/invoice-requests/${encodeURIComponent(blueRequest.id)}/red-letter-request`,
    {
      method: 'POST',
      headers: jsonHeaders(token, { 'Idempotency-Key': `seed:${runId}:red:${confirmationStatus}` }),
      body: JSON.stringify({
        reason: 'sales_return',
        mode: 'full',
        buyerConfirmationStatus: confirmationStatus,
        note: `E2E-TEST ${role}，仅限本地开发验收`
      })
    }
  );
  return result;
}

async function issueEntryTokens(token, runId, invoiceType) {
  const general = await request('/v1/invoice-entry-tokens', {
    method: 'POST',
    headers: jsonHeaders(token),
    body: JSON.stringify({ type: 'general', ttlSeconds: 7 * 24 * 60 * 60 })
  });
  const order = await request('/v1/invoice-entry-tokens', {
    method: 'POST',
    headers: jsonHeaders(token),
    body: JSON.stringify({
      type: 'order',
      orderId: `E2E-ORDER-${runId}`,
      invoiceType,
      businessScenario: 'normal',
      priceMode: 'tax_included',
      totalAmount: '106.00',
      ttlSeconds: 7 * 24 * 60 * 60,
      items: [{
        name: '*现代服务*E2E扫码订单服务费',
        unit: '项',
        quantity: 1,
        unitPrice: 106,
        taxRate: '6%',
        taxClassificationCode: taxCode,
        taxClassificationName: taxName
      }]
    })
  });
  return {
    general: {
      entryCode: general.entryCode,
      scene: `g=${general.entryCode}`,
      expiresAt: general.expiresAt
    },
    order: {
      entryCode: order.entryCode,
      scene: `o=${order.entryCode}`,
      orderId: order.orderId,
      expiresAt: order.expiresAt
    }
  };
}

async function writeBatchFiles(runId, invoiceType) {
  await fs.mkdir(outputDirectory, { recursive: true });
  const headers = [
    '发票序号', '购买方全称', '信用代码', '发票类型', '业务场景',
    '项目名称', '单位', '数量', '含税单价', '税率', '备注'
  ];
  const validRows = [
    headers,
    ['A1', 'E2E-TEST-批量购方甲有限公司', '91320594MA21E2E101', invoiceType, '普通业务', '*现代服务*技术服务费', '项', 1, 106, '6%', runId],
    ['A1', 'E2E-TEST-批量购方甲有限公司', '91320594MA21E2E101', invoiceType, '普通业务', '*现代服务*维护服务费', '项', 2, 53, '6%', '同一发票两行明细'],
    ['A2', 'E2E-TEST-批量购方乙有限公司', '91320594MA21E2E102', invoiceType, '普通业务', '*现代服务*咨询服务费', '项', 1, 212, '6%', runId]
  ];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(validRows), 'E2E批量导入');
  const xlsxPath = path.join(outputDirectory, `E2E批量导入-全通过-${runId}.xlsx`);
  XLSX.writeFile(workbook, xlsxPath);

  const csvRows = [
    headers,
    ['B1', 'E2E-TEST-纠错购方有限公司', '', invoiceType, '普通业务', '*现代服务*纠错服务费', '项', 1, 106, '3%-13%', '故意缺税号且税率非法'],
    ['B2', 'E2E-TEST-正常购方有限公司', '91320594MA21E2E103', invoiceType, '普通业务', '*现代服务*正常服务费', '项', 1, 106, '6%', runId]
  ];
  const csvPath = path.join(outputDirectory, `E2E批量导入-纠错用-${runId}.csv`);
  const csv = csvRows
    .map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
  await fs.writeFile(csvPath, `\uFEFF${csv}`, 'utf8');
  return { validXlsx: xlsxPath, correctionCsv: csvPath };
}

async function main() {
  if (!['development', 'test'].includes(config.nodeEnv)) {
    throw new Error(`拒绝生成测试数据：NODE_ENV=${config.nodeEnv}`);
  }
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(baseUrl)) {
    throw new Error(`拒绝生成测试数据：仅允许本机地址，当前为 ${baseUrl}`);
  }
  if (!config.adminKey) throw new Error('本地 ADMIN_KEY 未配置');

  const runId = stamp();
  await request('/health');
  const session = await createClientSession();
  const token = session.token;
  const invoiceType = await resolveQualifiedInvoiceType(token);
  const entryTokens = await issueEntryTokens(token, runId, invoiceType);
  const batchFiles = await writeBatchFiles(runId, invoiceType);

  const eligibleBlue = await createInvoice(token, runId, '可冲红', 1, invoiceType);
  const pendingSourceBlue = await createInvoice(token, runId, '处理中', 2, invoiceType);
  const completedSourceBlue = await createInvoice(token, runId, '已完成', 3, invoiceType);
  const blueNumbers = {
    eligible: `E2E-BLUE-READY-${runId}`,
    pending: `E2E-BLUE-PENDING-${runId}`,
    completed: `E2E-BLUE-DONE-${runId}`
  };
  await markIssued(eligibleBlue.id, blueNumbers.eligible);
  await markIssued(pendingSourceBlue.id, blueNumbers.pending);
  await markIssued(completedSourceBlue.id, blueNumbers.completed);

  const pendingRed = await createRedRequest(
    token,
    runId,
    pendingSourceBlue,
    '处理中',
    'usage_confirmed'
  );
  const completedRed = await createRedRequest(
    token,
    runId,
    completedSourceBlue,
    '已完成',
    'not_confirmed'
  );
  await markIssued(completedRed.request.id, `E2E-RED-DONE-${runId}`);

  const manifest = {
    runId,
    generatedAt: new Date().toISOString(),
    environment: 'local-development-only',
    accountId: session.account.accountId,
    tenantId: session.account.tenantId,
    invoiceType,
    scan: entryTokens,
    batchFiles,
    redLetter: {
      eligibleBlue: {
        requestId: eligibleBlue.id,
        formalInvoiceNumber: blueNumbers.eligible
      },
      processing: {
        blueRequestId: pendingSourceBlue.id,
        redRequestId: pendingRed.request.id,
        lifecycleStatus: pendingRed.lifecycleAction.status
      },
      completed: {
        blueRequestId: completedSourceBlue.id,
        redRequestId: completedRed.request.id,
        formalInvoiceNumber: `E2E-RED-DONE-${runId}`
      }
    }
  };
  const manifestPath = path.join(outputDirectory, `E2E测试数据-${runId}.json`);
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  await fs.writeFile(
    path.join(outputDirectory, 'E2E测试数据-latest.json'),
    JSON.stringify(manifest, null, 2),
    'utf8'
  );
  console.log(JSON.stringify({ ...manifest, manifestPath }, null, 2));
}

main().catch((error) => {
  console.error(`${error.code || 'E2E_SEED_FAILED'}: ${error.message}`);
  process.exitCode = 1;
});
