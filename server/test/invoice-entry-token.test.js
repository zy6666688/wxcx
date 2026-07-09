'use strict';

const assert = require('node:assert/strict');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-entry-token-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'invoice-entry-test-admin-key';
process.env.INVOICE_ENTRY_TOKEN_SECRET = 'invoice-entry-test-secret-32-bytes-minimum';
process.env.TAX_CLASSIFICATION_CATALOG_FILE = path.join(temporaryDirectory, 'tax-classification-catalog.json');

const catalogSourceSha256 = 'a'.repeat(64);
fsSync.mkdirSync(temporaryDirectory, { recursive: true });
fsSync.writeFileSync(process.env.TAX_CLASSIFICATION_CATALOG_FILE, JSON.stringify({
  metadata: {
    version: '2026-07-test',
    sourceSha256: catalogSourceSha256
  },
  items: [{ code: '3040603990000000000', name: '其他商务辅助服务' }]
}), 'utf8');

const { createServer } = require('../src/server');
const { readStore, updateStore } = require('../src/store');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function login(baseUrl, accountId, deviceId) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ legacyAccountId: accountId, deviceId })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return {
    headers: {
      Authorization: `Bearer ${result.data.token}`,
      'Content-Type': 'application/json'
    },
    tenantId: result.data.account.tenantId,
    accountId: result.data.account.accountId
  };
}

async function saveSeller(baseUrl, tenantId) {
  const result = await request(baseUrl, '/admin/api/tenant/seller-profile', {
    method: 'PUT',
    headers: { 'X-Admin-Key': process.env.ADMIN_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tenantId,
      companyName: '订单扫码销售方有限公司',
      taxNumber: '91320594MA21ABC001',
      address: '江苏省苏州市工业园区订单路1号',
      phone: '0512-88889999',
      bankName: '测试银行苏州分行',
      bankAccount: '6214830210000000000',
      payee: '订单收款人',
      reviewer: '订单复核人',
      drawer: '订单开票人',
      taxpayerType: 'general',
      industry: '现代服务',
      taxRegion: '江苏苏州',
      taxMethod: 'general',
      defaultInvoiceMedium: 'digital',
      defaultInvoiceKind: 'normal',
      defaultBusinessScenario: 'normal'
    })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const seller = await login(baseUrl, 'entry_token_seller', 'entry_token_seller_device');
    const buyer = await login(baseUrl, 'entry_token_buyer', 'entry_token_buyer_device');
    await saveSeller(baseUrl, seller.tenantId);
    const savedStore = await readStore();
    assert.equal(savedStore.sellerProfiles[seller.tenantId].companyName, '订单扫码销售方有限公司');

    const schemaResult = await request(
      baseUrl,
      '/v1/invoice-schema?invoiceType=%E6%95%B0%E7%94%B5%E7%A5%A8%EF%BC%88%E6%99%AE%E9%80%9A%EF%BC%89&businessScenario=normal&entryMode=scan_order&actionType=blue&amount=10000.00',
      { headers: seller.headers }
    );
    assert.equal(schemaResult.response.status, 200, JSON.stringify(schemaResult.data));
    assert.equal(schemaResult.data.capability.mode, 'auto');
    assert.equal(schemaResult.data.capabilityCatalog.invoiceTypes.length, 14);
    assert.equal(schemaResult.data.capabilityCatalog.invoiceTypes.every((item) => item.productVisible), true);
    assert.equal(schemaResult.data.capability.requiredFields.some((item) => item.fieldPath === 'form.companyName'), true);

    const changedSchema = await request(
      baseUrl,
      `/v1/invoice-schema?invoiceType=%E6%95%B0%E7%94%B5%E7%A5%A8%EF%BC%88%E6%99%AE%E9%80%9A%EF%BC%89&businessScenario=normal&entryMode=scan_order&actionType=blue&amount=10000.00&previousCapabilityKey=${encodeURIComponent('old-key')}`,
      { headers: seller.headers }
    );
    assert.equal(changedSchema.data.capability.precheckRequired, true);

    const orderTokenInput = {
      type: 'order',
      orderId: 'ORDER-20260714-001',
      invoiceType: '数电票（普通）',
      businessScenario: 'normal',
      priceMode: 'tax_included',
      totalAmount: '106.00',
      ttlSeconds: 3600,
      items: [{
        name: '*现代服务*订单服务费',
        unit: '项',
        quantity: 1,
        unitPrice: 106,
        taxRate: '6%',
        taxClassificationCode: '3040603990000000000',
        taxClassificationName: '其他商务辅助服务'
      }]
    };
    const unknownCode = await request(baseUrl, '/v1/invoice-entry-tokens', {
      method: 'POST',
      headers: seller.headers,
      body: JSON.stringify({
        ...orderTokenInput,
        orderId: 'ORDER-UNKNOWN-CODE',
        items: [{
          ...orderTokenInput.items[0],
          taxClassificationCode: '9999999999999999999',
          taxClassificationName: '伪造服务'
        }]
      })
    });
    assert.equal(unknownCode.response.status, 400);
    assert.equal(unknownCode.data.code, 'INVOICE_ENTRY_TAX_CODE_UNKNOWN');

    const mismatchedName = await request(baseUrl, '/v1/invoice-entry-tokens', {
      method: 'POST',
      headers: seller.headers,
      body: JSON.stringify({
        ...orderTokenInput,
        orderId: 'ORDER-MISMATCHED-NAME',
        items: [{ ...orderTokenInput.items[0], taxClassificationName: '其他咨询服务' }]
      })
    });
    assert.equal(mismatchedName.response.status, 400);
    assert.equal(mismatchedName.data.code, 'INVOICE_ENTRY_TAX_CODE_NAME_MISMATCH');

    const builtInMapping = await request(baseUrl, '/v1/invoice-entry-tokens', {
      method: 'POST',
      headers: seller.headers,
      body: JSON.stringify({
        ...orderTokenInput,
        orderId: 'ORDER-BUILT-IN-MAPPING',
        items: [{
          ...orderTokenInput.items[0],
          taxClassificationCode: '1070101010100000000',
          taxClassificationName: '汽油'
        }]
      })
    });
    assert.equal(builtInMapping.response.status, 201, JSON.stringify(builtInMapping.data));

    const issued = await request(baseUrl, '/v1/invoice-entry-tokens', {
      method: 'POST',
      headers: seller.headers,
      body: JSON.stringify(orderTokenInput)
    });
    assert.equal(issued.response.status, 201, JSON.stringify(issued.data));
    assert.equal(issued.data.entryMode, 'scan_order');
    assert.ok(`o=${issued.data.entryCode}`.length <= 32);
    assert.equal(issued.data.lockedFields.includes('items.*.taxClassificationCode'), true);
    assert.equal(issued.data.lockedFields.includes('items.*.taxClassificationName'), true);
    const claims = JSON.parse(Buffer.from(issued.data.token.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(claims.tenantId, seller.tenantId);

    await updateStore((store) => {
      const record = store.idempotencyKeys.find((item) => item.jti === claims.jti);
      record.claims = Object.fromEntries(
        Object.entries(record.claims).sort(([left], [right]) => left.localeCompare(right))
      );
    });

    const tamperedToken = `${issued.data.token.slice(0, -1)}${issued.data.token.endsWith('A') ? 'B' : 'A'}`;
    const tampered = await request(baseUrl, '/v1/invoice-entry-tokens/resolve', {
      method: 'POST',
      headers: buyer.headers,
      body: JSON.stringify({ type: 'order', token: tamperedToken })
    });
    assert.equal(tampered.response.status, 401);
    assert.equal(tampered.data.code, 'INVOICE_ENTRY_TOKEN_INVALID');

    const resolved = await request(baseUrl, '/v1/invoice-entry-tokens/resolve', {
      method: 'POST',
      headers: buyer.headers,
      body: JSON.stringify({ type: 'order', code: issued.data.entryCode })
    });
    assert.equal(resolved.response.status, 200, JSON.stringify(resolved.data));
    assert.equal(resolved.data.entryToken, issued.data.token);
    assert.equal(resolved.data.scannedTenantDiffers, true);
    assert.equal(resolved.data.lockedDraft.order.id, 'ORDER-20260714-001');
    assert.equal(resolved.data.lockedDraft.items[0].taxRate, '6%');
    assert.deepEqual(resolved.data.lockedDraft.items[0].taxClassificationSource, {
      type: 'tax_catalog',
      version: '2026-07-test',
      sourceSha256: catalogSourceSha256
    });

    const created = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: buyer.headers,
      body: JSON.stringify({
        entryToken: resolved.data.entryToken,
        invoiceType: '火车票',
        totalAmount: '1.00',
        buyer: {
          companyName: '订单扫码购买方有限公司',
          taxNumber: '91320594MA21ABC002'
        },
        items: [{ name: '客户端不得覆盖', quantity: 1, unitPrice: 1, taxRate: '0%' }],
        buyerMeta: {
          headerType: 'company',
          verified: true,
          selectedCompanyId: '91320594MA21ABC002',
          sourceLabel: '企业查询',
          matchStatus: '已核验',
          verifiedAt: '2026-07-14T00:00:00.000Z'
        }
      })
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.request.tenantId, seller.tenantId);
    assert.equal(created.data.request.accountId, buyer.accountId);
    assert.equal(created.data.request.entryMode, 'scan_order');
    assert.equal(created.data.request.invoiceType, '数电票（普通）');
    assert.equal(created.data.request.items[0].name, '*现代服务*订单服务费');
    assert.equal(created.data.request.totalAmount, '106.00');
    assert.equal(created.data.request.executionDecision.mode, 'auto');
    assert.equal(created.data.request.billingReservationId, '');
    assert.equal(created.data.request.sampleSnapshot.contractVersion, 'invoice-sample-2026-07-v1');
    assert.equal(created.data.request.sampleSnapshot.fieldHash.length, 64);

    const reused = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: buyer.headers,
      body: JSON.stringify({ entryToken: resolved.data.entryToken })
    });
    assert.equal(reused.response.status, 409);
    assert.equal(reused.data.code, 'INVOICE_ENTRY_TOKEN_USED');

    const unscopedGeneral = await request(baseUrl, '/v1/invoice-entry-tokens/resolve', {
      method: 'POST',
      headers: buyer.headers,
      body: JSON.stringify({ type: 'general' })
    });
    assert.equal(unscopedGeneral.response.status, 400);
    assert.equal(unscopedGeneral.data.code, 'GENERAL_ENTRY_SCOPE_REQUIRED');

    const generalIssued = await request(baseUrl, '/v1/invoice-entry-tokens', {
      method: 'POST',
      headers: seller.headers,
      body: JSON.stringify({ type: 'general', ttlSeconds: 3600 })
    });
    assert.equal(generalIssued.response.status, 201, JSON.stringify(generalIssued.data));
    assert.ok(`g=${generalIssued.data.entryCode}`.length <= 32);
    const general = await request(baseUrl, '/v1/invoice-entry-tokens/resolve', {
      method: 'POST',
      headers: buyer.headers,
      body: JSON.stringify({ type: 'general', code: generalIssued.data.entryCode })
    });
    assert.equal(general.response.status, 200, JSON.stringify(general.data));
    assert.equal(general.data.entryMode, 'scan_general');
    assert.equal(general.data.entryToken, generalIssued.data.token);
    assert.equal(general.data.seller.companyName, '订单扫码销售方有限公司');
    assert.equal(general.data.draft.status, 'draft');
    assert.deepEqual(Object.keys(general.data.draft), ['buyer', 'status']);

    const emptyGeneralDraft = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: buyer.headers,
      body: JSON.stringify({ entryToken: general.data.entryToken, entryMode: 'scan_general' })
    });
    assert.equal(emptyGeneralDraft.response.status, 400);
    assert.equal(emptyGeneralDraft.data.code, 'GENERAL_ENTRY_BUYER_REQUIRED');

    const generalDraft = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: buyer.headers,
      body: JSON.stringify({
        entryToken: general.data.entryToken,
        entryMode: 'scan_general',
        buyer: {
          companyName: '通用码购买方有限公司',
          taxNumber: '91320594MA21ABC004'
        },
        recipientEmail: 'buyer@example.com',
        invoiceType: '火车票',
        totalAmount: '999999.00',
        items: [{ name: '购方不得填写', quantity: 1, unitPrice: 999999, taxRate: '13%' }]
      })
    });
    assert.equal(generalDraft.response.status, 201, JSON.stringify(generalDraft.data));
    assert.equal(generalDraft.data.request.tenantId, seller.tenantId);
    assert.equal(generalDraft.data.request.accountId, buyer.accountId);
    assert.equal(generalDraft.data.request.status, 'draft');
    assert.equal(generalDraft.data.request.entryMode, 'scan_general');
    assert.deepEqual(generalDraft.data.request.items, []);
    assert.equal(generalDraft.data.request.totalAmount, '0.00');
    assert.equal(generalDraft.data.request.executionDecision.mode, 'manual');

    await updateStore((store) => {
      store.tenantCustomers = store.tenantCustomers || [];
      store.tenantCustomers.push({
        id: 'customer_entry_1',
        tenantId: seller.tenantId,
        companyName: '客户专属码购买方有限公司',
        taxNumber: '91320594MA21ABC003',
        entryCode: 'CUSTOMER01',
        status: 'active',
        defaultBusinessScenario: 'normal',
        defaultInvoiceMedium: 'digital',
        defaultInvoiceKind: 'normal',
        createdAt: '2026-07-14T00:00:00.000Z',
        updatedAt: '2026-07-14T00:00:00.000Z'
      });
    });
    const customer = await request(baseUrl, '/v1/invoice-entry-tokens/resolve', {
      method: 'POST',
      headers: buyer.headers,
      body: JSON.stringify({ type: 'customer', code: 'CUSTOMER01', tenantId: seller.tenantId })
    });
    assert.equal(customer.response.status, 200, JSON.stringify(customer.data));
    assert.equal(customer.data.entryType, 'customer');
    assert.equal(customer.data.entryMode, 'scan_general');
    assert.equal(customer.data.draft.buyer.companyName, '客户专属码购买方有限公司');

    console.log('invoice entry token route test passed');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
