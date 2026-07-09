const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-normalized-store-${Date.now()}`);
const sqliteFile = path.join(temporaryDirectory, 'store.sqlite');
const legacyJsonFile = path.join(temporaryDirectory, 'legacy-store.json');

process.env.STORAGE_BACKEND = 'sqlite';
process.env.SQLITE_DB_FILE = sqliteFile;
process.env.DATA_FILE = legacyJsonFile;
process.env.LOCAL_STORAGE_DIR = path.join(temporaryDirectory, 'objects');
process.env.FILE_STORAGE_PROVIDER = 'local';
process.env.ADMIN_KEY = 'normalized-test-key';

const { EMPTY_STORE, readStore } = require('../src/store');
const {
  getStorageHealth,
  importAppState,
  verifyStorage
} = require('../src/db/storage-admin');
const { closeSqliteStore, importJsonStore } = require('../src/db/sqlite-store');
const { collectionRows } = require('../src/db/normalized-store-schema');

const numericTimestampRows = collectionRows({
  ...EMPTY_STORE,
  auditEvents: [{ id: 'epoch_ms', createdAt: 1784687074698, updatedAt: 1784687074 }]
}).get('audit_events');
assert.equal(numericTimestampRows[0].createdAt, '2026-07-22T02:24:34.698Z');
assert.equal(numericTimestampRows[0].updatedAt, '2026-07-22T02:24:34.000Z');

function createSeedStore(idSuffix = 'a') {
  return {
    ...EMPTY_STORE,
    tenants: {
      tenant_normalized: {
        id: 'tenant_normalized',
        name: '正规化测试租户',
        status: 'active',
        createdAt: '2026-06-22T00:00:00.000Z',
        updatedAt: '2026-06-22T00:00:00.000Z'
      }
    },
    tenantMembers: [{
      id: `member_${idSuffix}`,
      tenantId: 'tenant_normalized',
      accountId: `owner_${idSuffix}`,
      displayName: '正规化管理员',
      status: 'active',
      createdAt: '2026-06-22T00:00:00.000Z',
      updatedAt: '2026-06-22T00:00:00.000Z'
    }],
    userConsents: [{
      id: `consent_${idSuffix}`,
      tenantId: 'tenant_normalized',
      accountId: `owner_${idSuffix}`,
      documentType: 'privacy_policy',
      version: idSuffix,
      createdAt: '2026-06-22T00:00:00.000Z'
    }],
    auditEvents: [{
      id: `audit_event_${idSuffix}`,
      tenantId: 'tenant_normalized',
      accountId: `owner_${idSuffix}`,
      action: `seed_${idSuffix}`,
      targetType: 'normalized_store_test',
      targetId: idSuffix,
      createdAt: '2026-06-22T00:00:00.000Z'
    }],
    tenantCompanies: [{
      tenantId: 'tenant_normalized',
      companyName: '重复企业资料有限公司',
      taxNumber: '91320594MA21DUP001',
      source: 'history'
    }, {
      tenantId: 'tenant_normalized',
      companyName: '重复企业资料有限公司',
      taxNumber: '91320594MA21DUP001',
      source: 'qcc'
    }],
    invoiceRequests: [{
      id: `request_${idSuffix}`,
      requestNo: `INV-20260622-${idSuffix.padStart(6, '0')}`,
      tenantId: 'tenant_normalized',
      accountId: `client_${idSuffix}`,
      status: 'pending',
      statusLabel: '待接收',
      invoiceType: '增值税电子普通发票',
      buyer: {
        companyName: '正规化测试客户有限公司',
        taxNumber: '91320594MA21NOR001'
      },
      seller: {
        companyName: '正规化测试销售方有限公司',
        taxNumber: '91320594MA21NOR002'
      },
      items: [{
        sequence: 1,
        name: '*现代服务*正规化测试费',
        unit: '项',
        quantity: 1,
        unitPrice: 100,
        amountWithoutTax: '94.34',
        taxRate: '6%',
        taxAmount: '5.66',
        amount: '100.00'
      }, {
        sequence: 2,
        name: '*现代服务*数据迁移测试费',
        unit: '项',
        quantity: 1,
        unitPrice: 6,
        amountWithoutTax: '5.66',
        taxRate: '6%',
        taxAmount: '0.34',
        amount: '6.00'
      }],
      totalWithoutTax: '100.00',
      totalTax: '6.00',
      totalAmount: '106.00',
      policyChecks: [{
        key: 'buyer_verified',
        title: '购买方已核验',
        status: 'passed'
      }],
      submissionChecks: [{
        key: 'amount_valid',
        title: '金额有效',
        status: 'passed'
      }],
      auditTrail: [{
        id: `audit_${idSuffix}`,
        action: 'submitted',
        operator: `client_${idSuffix}`,
        detail: '测试提交',
        createdAt: '2026-06-22T00:00:00.000Z'
      }],
      createdAt: '2026-06-22T00:00:00.000Z',
      updatedAt: '2026-06-22T00:00:00.000Z'
    }],
    attachments: [{
      id: `attachment_${idSuffix}`,
      tenantId: 'tenant_normalized',
      accountId: `client_${idSuffix}`,
      requestId: `request_${idSuffix}`,
      fileName: '合同.txt',
      mimeType: 'text/plain',
      size: 12,
      objectKey: `tenant_normalized/customer_attachment/${idSuffix}.txt`,
      sha256: 'hash',
      storageProvider: 'local',
      createdAt: '2026-06-22T00:00:00.000Z'
    }],
    invoiceFiles: [{
      id: `invoice_file_${idSuffix}`,
      tenantId: 'tenant_normalized',
      accountId: `client_${idSuffix}`,
      invoiceRequestId: `request_${idSuffix}`,
      role: 'formal_invoice_pdf',
      objectKey: `tenant_normalized/formal_invoice_pdf/${idSuffix}.pdf`,
      originalName: '正式发票.pdf',
      mimeType: 'application/pdf',
      size: 20,
      sha256: 'filehash',
      storageProvider: 'local',
      createdBy: 'issuer',
      createdAt: '2026-06-22T00:00:00.000Z'
    }],
    clientMessages: [{
      id: `message_${idSuffix}`,
      tenantId: 'tenant_normalized',
      accountId: `client_${idSuffix}`,
      requestId: `request_${idSuffix}`,
      title: '测试消息',
      content: '正规化测试',
      createdAt: '2026-06-22T00:00:00.000Z'
    }],
    paymentOrders: [{
      id: `payment_${idSuffix}`,
      tenantId: 'tenant_normalized',
      accountId: `client_${idSuffix}`,
      status: 'PAID',
      amount: '1.00',
      createdAt: '2026-06-22T00:00:00.000Z',
      updatedAt: '2026-06-22T00:00:00.000Z'
    }],
    batches: [{
      id: `batch_${idSuffix}`,
      tenantId: 'tenant_normalized',
      accountId: `client_${idSuffix}`,
      name: '正规化批次',
      tasks: [],
      createdAt: '2026-06-22T00:00:00.000Z',
      updatedAt: '2026-06-22T00:00:00.000Z'
    }]
  };
}

async function seedAppState(store) {
  await fs.mkdir(temporaryDirectory, { recursive: true });
  const db = new DatabaseSync(sqliteFile);
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_state (
      id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  db.prepare(`
    INSERT INTO app_state(id, payload, created_at, updated_at)
    VALUES (?, ?, ?, ?)
  `).run('default', JSON.stringify(store), '2026-06-22T00:00:00.000Z', '2026-06-22T00:00:00.000Z');
  db.close();
}

async function run() {
  await seedAppState(createSeedStore('a'));

  const migratedStore = await readStore();
  assert.equal(migratedStore.invoiceRequests.length, 1);
  assert.equal(migratedStore.invoiceRequests[0].items.length, 2);

  const health = await getStorageHealth();
  assert.equal(health.backend, 'sqlite');
  assert.equal(health.usesFormalTables, true);
  assert.equal(health.appStatePresent, true);
  assert.equal(health.tables.invoice_requests, 1);
  assert.equal(health.tables.invoice_request_items, 2);
  assert.equal(health.tables.invoice_request_checks, 2);

  const importedAgain = await importAppState();
  assert.equal(importedAgain.ok, true);
  const verified = await verifyStorage();
  assert.equal(verified.ok, true, JSON.stringify(verified));
  assert.equal(verified.actual.invoiceRequests, 1);
  assert.equal(verified.actual.invoiceRequestItems, 2);
  assert.equal(verified.actual.attachments, 1);
  assert.equal(verified.actual.invoiceFiles, 1);

  const replacementStore = createSeedStore('b');
  replacementStore.userConsents.unshift({
    ...createSeedStore('a').userConsents[0],
    version: 'tampered'
  });
  replacementStore.auditEvents.unshift({
    ...createSeedStore('a').auditEvents[0],
    action: 'tampered'
  });
  await fs.writeFile(legacyJsonFile, JSON.stringify(replacementStore, null, 2), 'utf8');
  const importedJson = await importJsonStore(legacyJsonFile, EMPTY_STORE);
  assert.equal(importedJson.ok, true);
  await importJsonStore(legacyJsonFile, EMPTY_STORE);
  const verifiedJson = await verifyStorage();
  assert.equal(verifiedJson.ok, true, JSON.stringify(verifiedJson));
  assert.equal(verifiedJson.actual.invoiceRequests, 1);
  assert.equal(verifiedJson.actual.invoiceRequestItems, 2);
  const afterJsonImport = await readStore();
  assert.equal(afterJsonImport.invoiceRequests[0].id, 'request_b');
  assert.equal(afterJsonImport.userConsents.length, 2);
  assert.equal(afterJsonImport.userConsents.find((item) => item.id === 'consent_a').version, 'a');
  assert.equal(afterJsonImport.auditEvents.length, 2);
  assert.equal(afterJsonImport.auditEvents.find((item) => item.id === 'audit_event_a').action, 'seed_a');

  closeSqliteStore();
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
  console.log('正规化存储测试通过：app_state 迁移、JSON 幂等导入、正式表校验及审计证据只追加均正常。');
}

run().catch(async (error) => {
  closeSqliteStore();
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
  console.error(error);
  process.exitCode = 1;
});
