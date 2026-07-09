'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sample-tax-catalog-binding-'));
process.env.NODE_ENV = 'production';
process.env.BUILD_CHANNEL = 'production_sample_only';
process.env.PRODUCT_MODE = 'sample_only';
process.env.PAYMENT_MODE = 'disabled';
process.env.RPA_MODE = 'precheck_only';
process.env.REAL_TAX_SUBMIT_ENABLED = '0';
process.env.VM_PROVISION_ENABLED = '0';
process.env.TAX_CONTROL_REPORT_ENABLED = '0';
process.env.DATA_FILE = path.join(root, 'store.json');
process.env.STORAGE_BACKEND = 'json';
process.env.INVOICE_ENTRY_TOKEN_SECRET = 'sample-tax-catalog-test-secret-32-bytes';
process.env.TAX_CLASSIFICATION_CATALOG_FILE = path.join(root, 'tax-classification-catalog.json');
process.env.LEGAL_DOCUMENTS_FILE = path.join(root, 'legal-documents.json');

const CATALOG_CODE = '3040203000000000000';
const CATALOG_NAME = '信息技术服务';
const CATALOG_VERSION = '2026-07-production-sample-test';
const SOURCE_SHA256 = 'a'.repeat(64);
const LEGAL_DOCUMENTS = [
  {
    documentType: 'service_agreement',
    version: 'sample-tax-test-v1',
    url: 'https://legal.example.test/service',
    sha256: 'b'.repeat(64)
  },
  {
    documentType: 'privacy_policy',
    version: 'sample-tax-test-v1',
    url: 'https://legal.example.test/privacy',
    sha256: 'c'.repeat(64)
  }
];

function buildCatalogItems() {
  const items = [{ code: CATALOG_CODE, name: CATALOG_NAME }];
  for (let index = 0; index < 1001; index += 1) {
    items.push({ code: `8${String(index).padStart(18, '0')}`, name: `测试目录项目${index}` });
  }
  return items;
}

const catalogItems = buildCatalogItems();
fs.writeFileSync(process.env.TAX_CLASSIFICATION_CATALOG_FILE, JSON.stringify({
  metadata: {
    version: CATALOG_VERSION,
    sourceUrl: 'https://www.chinatax.gov.cn/sample-test',
    sourceSha256: SOURCE_SHA256,
    catalogSha256: crypto.createHash('sha256').update(JSON.stringify(catalogItems)).digest('hex'),
    importedAt: '2026-07-15T00:00:00.000Z',
    itemCount: catalogItems.length,
    sourceRowCount: catalogItems.length,
    acceptedCount: catalogItems.length,
    rejectedCount: 0,
    duplicateCount: 0
  },
  items: catalogItems
}), 'utf8');
fs.writeFileSync(process.env.LEGAL_DOCUMENTS_FILE, JSON.stringify({
  manifestVersion: 'sample-tax-test-v1',
  documents: LEGAL_DOCUMENTS
}), 'utf8');

const {
  createInvoiceRequest,
  supplementClientRequest,
  updateIssuerSample
} = require('../src/invoice-request-builder-runtime');
const { applyInvoiceRequestContract } = require('../src/invoice-request-contract-service');
const {
  buildLockedInvoiceRequestInput,
  claimInvoiceEntryToken,
  issueInvoiceEntryToken
} = require('../src/invoice-entry-token-service');
const {
  readBusinessState,
  updateBusinessState
} = require('../src/repositories/business-repository');
const { bindTaxClassificationCatalogItems } = require('../src/tax-classification-catalog');

const tenantId = 'tenant-sample-tax-catalog';
const identity = { tenantId, accountId: 'account-sample-tax-catalog', roles: ['tenant_owner'] };
const binding = { version: CATALOG_VERSION, sourceSha256: SOURCE_SHA256 };

function sellerProfile() {
  return {
    tenantId,
    companyName: '正式目录样票销售方有限公司',
    taxNumber: '91320594MA21CAT001',
    address: '江苏省苏州市目录路1号',
    phone: '0512-88886666',
    bankName: '测试银行苏州分行',
    bankAccount: '6222000000000000000',
    payee: '收款人',
    reviewer: '复核人',
    drawer: '开票人',
    taxpayerType: 'general',
    industry: '生产生活服务',
    taxRegion: '江苏苏州',
    taxMethod: 'general',
    defaultInvoiceMedium: 'digital',
    defaultInvoiceKind: 'normal',
    defaultBusinessScenario: 'normal',
    verificationStatus: 'approved'
  };
}

function requestInput(suffix, itemPatch = {}) {
  return {
    entryMode: 'manual',
    invoiceType: '数电票（普通）',
    invoiceMedium: 'digital',
    invoiceKind: 'normal',
    businessScenario: 'normal',
    buyer: {
      companyName: `正式目录购买方${suffix}有限公司`,
      taxNumber: `91320594MA21${String(suffix).padStart(6, '0')}`
    },
    buyerMeta: {
      headerType: 'company',
      verified: true,
      selectedCompanyId: `buyer-${suffix}`,
      sourceLabel: '测试企业查询',
      matchStatus: '已核验',
      verifiedAt: '2026-07-15T00:00:00.000Z'
    },
    items: [{
      name: '*生产生活服务*技术服务',
      unit: '项',
      quantity: 1,
      unitPrice: 106,
      taxRate: '6%',
      taxClassificationCode: CATALOG_CODE,
      taxClassificationName: CATALOG_NAME,
      ...itemPatch
    }]
  };
}

function orderInput(orderId, itemPatch = {}) {
  return {
    type: 'order',
    orderId,
    invoiceType: '数电票（普通）',
    businessScenario: 'normal',
    priceMode: 'tax_included',
    totalAmount: '106.00',
    items: [{
      name: '*生产生活服务*技术服务',
      unit: '项',
      quantity: 1,
      unitPrice: 106,
      taxRate: '6%',
      taxClassificationCode: CATALOG_CODE,
      taxClassificationName: CATALOG_NAME,
      ...itemPatch
    }]
  };
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => error.code === code && error.statusCode >= 400);
}

async function run() {
  try {
    assert.throws(
      () => bindTaxClassificationCatalogItems(requestInput('000').items, {
        catalog: { items: [], metadata: {} }
      }),
      (error) => error.code === 'TAX_CLASSIFICATION_CATALOG_REQUIRED' && error.statusCode === 503
    );
    await updateBusinessState((store) => {
      store.sellerProfiles = { ...(store.sellerProfiles || {}), [tenantId]: sellerProfile() };
      store.sellerProfileChangeRequests = [];
      store.tenants = {
        ...(store.tenants || {}),
        [tenantId]: {
          id: tenantId,
          tenantId,
          status: 'active',
          onboardingStatus: 'sample_enabled'
        }
      };
      store.tenantMembers = [{
        id: `${tenantId}:owner-member`,
        tenantId,
        accountId: identity.accountId,
        status: 'active'
      }];
      store.memberRoles = [{
        tenantId,
        memberId: `${tenantId}:owner-member`,
        roleId: `${tenantId}:tenant_owner`
      }];
      store.userConsents = LEGAL_DOCUMENTS.map((document, index) => ({
        id: `consent-${index + 1}`,
        tenantId,
        accountId: identity.accountId,
        documentType: document.documentType,
        version: document.version,
        sha256: document.sha256,
        acceptedAt: '2026-07-15T00:00:00.000Z'
      }));
    });

    const created = await createInvoiceRequest(identity, requestInput('001'));
    const contracted = (await applyInvoiceRequestContract(identity, created.id, {
      entryMode: 'manual',
      requireAccount: true
    })).request;
    assert.deepEqual(contracted.taxClassificationCatalog, binding);
    assert.deepEqual(contracted.sampleSnapshot.taxClassificationCatalog, binding);

    await expectCode(
      createInvoiceRequest(identity, requestInput('002', {
        taxClassificationCode: '123',
        taxClassificationName: '伪造税收分类'
      })),
      'TAX_CLASSIFICATION_CODE_INVALID'
    );
    await expectCode(
      createInvoiceRequest(identity, requestInput('003', { taxClassificationName: '错误分类名称' })),
      'TAX_CLASSIFICATION_NAME_MISMATCH'
    );
    await expectCode(
      createInvoiceRequest(identity, {
        ...requestInput('004'),
        items: [{ name: '*成品油*汽油', unit: '升', quantity: 1, unitPrice: 106, taxRate: '13%' }]
      }),
      'TAX_CLASSIFICATION_CODE_UNKNOWN'
    );

    const clientEdited = await supplementClientRequest(identity, contracted.id, { remark: '客户目录绑定编辑' });
    assert.deepEqual(clientEdited.taxClassificationCatalog, binding);
    assert.deepEqual(clientEdited.sampleSnapshot.taxClassificationCatalog, binding);
    await expectCode(
      supplementClientRequest(identity, contracted.id, { items: { 0: { name: '*成品油*汽油' } } }),
      'TAX_CLASSIFICATION_CODE_UNKNOWN'
    );

    const issuerEdited = await updateIssuerSample(contracted.id, {
      operator: '目录审核员',
      remark: '开票员目录绑定编辑'
    }, { allTenants: true, accountId: 'issuer-tax-catalog', roles: ['issuer'] });
    assert.deepEqual(issuerEdited.taxClassificationCatalog, binding);
    assert.deepEqual(issuerEdited.sampleSnapshot.taxClassificationCatalog, binding);
    await expectCode(
      updateIssuerSample(contracted.id, {
        operator: '目录审核员',
        items: { 0: { name: '*成品油*汽油' } }
      }, { allTenants: true, accountId: 'issuer-tax-catalog', roles: ['issuer'] }),
      'TAX_CLASSIFICATION_CODE_UNKNOWN'
    );

    await expectCode(
      issueInvoiceEntryToken(identity, orderInput('ORDER-CODE-123', {
        taxClassificationCode: '123',
        taxClassificationName: '伪造税收分类'
      })),
      'INVOICE_ENTRY_TAX_CODE_INVALID'
    );
    await expectCode(
      issueInvoiceEntryToken(identity, orderInput('ORDER-NAME-MISMATCH', {
        taxClassificationName: '错误分类名称'
      })),
      'INVOICE_ENTRY_TAX_CODE_NAME_MISMATCH'
    );
    await expectCode(
      issueInvoiceEntryToken(identity, orderInput('ORDER-BUILT-IN-FALLBACK', {
        name: '*成品油*汽油',
        taxClassificationCode: '1070101010100000000',
        taxClassificationName: '汽油',
        taxRate: '13%'
      })),
      'INVOICE_ENTRY_TAX_CODE_UNKNOWN'
    );

    const token = await issueInvoiceEntryToken(identity, orderInput('ORDER-VALID'));
    assert.ok(token.lockedFields.includes('taxClassificationCatalog.version'));
    const stored = await readBusinessState();
    const tokenRecord = stored.idempotencyKeys.find((item) => item.entryCode === token.entryCode || item.jti === token.entryCode);
    assert.ok(tokenRecord);
    assert.deepEqual(tokenRecord.payload.taxClassificationCatalog, binding);

    const claim = await claimInvoiceEntryToken(
      { tenantId: 'buyer-tenant', accountId: 'order-buyer-account' },
      token.token
    );
    const orderRequest = await createInvoiceRequest(claim.scopedIdentity, buildLockedInvoiceRequestInput(claim, {
      buyer: { companyName: '订单码购买方有限公司', taxNumber: '91320594MA21CAT002' },
      buyerMeta: {
        headerType: 'company',
        verified: true,
        selectedCompanyId: 'order-buyer',
        sourceLabel: '订单码测试',
        matchStatus: '已核验',
        verifiedAt: '2026-07-15T00:00:00.000Z'
      }
    }));
    const frozenOrder = (await applyInvoiceRequestContract(claim.scopedIdentity, orderRequest.id, {
      entryMode: 'scan_order',
      requireAccount: true
    })).request;
    assert.deepEqual(frozenOrder.taxClassificationCatalog, binding);
    assert.deepEqual(frozenOrder.sampleSnapshot.taxClassificationCatalog, binding);

    console.log('sample tax catalog binding test passed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
