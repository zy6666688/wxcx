'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const root = path.join(os.tmpdir(), `sample-only-batch-runtime-${Date.now()}`);
process.env.NODE_ENV = 'test';
process.env.PRODUCT_MODE = 'sample_only';
process.env.BUILD_CHANNEL = 'production_sample_only';
process.env.DATA_FILE = path.join(root, 'store.json');
process.env.STORAGE_BACKEND = 'json';

const builderPath = require.resolve('../src/invoice-request-builder-runtime');
require.cache[builderPath] = {
  id: builderPath,
  filename: builderPath,
  loaded: true,
  exports: {
    createBatchRequestsInStore(store, batch) {
      store.invoiceRequests = store.invoiceRequests || [];
      return batch.tasks.map((task) => {
        const existing = store.invoiceRequests.find((item) => (
          item.sourceBatchId === batch.id && item.sourceTaskId === task.id
        ));
        if (existing) return existing;
        const request = {
          id: `request-${task.id}`,
          requestNo: `SAMPLE-${task.sequence}`,
          accountId: batch.accountId,
          tenantId: batch.tenantId,
          productMode: 'sample_only',
          sourceBatchId: batch.id,
          sourceTaskId: task.id,
          status: 'pending',
          sampleRevision: 1
        };
        store.invoiceRequests.unshift(request);
        return request;
      });
    }
  }
};

const { readStore, updateStore } = require('../src/store');
const { dateKey, LIMIT, publicQuotaInStore } = require('../src/sample-draft-quota-service');
const {
  bulkUpdateBatchTasks,
  confirmBatch,
  createBatch,
  getBatch,
  getBatchResults,
  listBatches,
  updateBatchTask
} = require('../src/batch-runtime');

function seller(tenantId) {
  return {
    tenantId,
    companyName: '样票批量销售方有限公司',
    taxNumber: '91320594MA21BATCH01',
    address: '江苏省苏州市样票路1号',
    phone: '0512-88886666',
    bankName: '测试银行苏州分行',
    bankAccount: '6222000000000000000',
    payee: '收款员',
    reviewer: '复核员',
    drawer: '开票员',
    taxpayerType: 'general',
    industry: '现代服务',
    taxRegion: '江苏苏州',
    taxMethod: 'general',
    defaultInvoiceMedium: 'digital',
    defaultInvoiceKind: 'normal',
    defaultBusinessScenario: 'normal',
    verificationStatus: 'approved'
  };
}

function task(suffix, unitPrice = '106') {
  return {
    buyerName: `样票购方${suffix}有限公司`,
    buyerTaxNumber: `91320594MA21BUY${String(suffix).padStart(3, '0')}`,
    invoiceMedium: 'digital',
    invoiceKind: 'normal',
    businessScenario: 'normal',
    priceMode: 'tax_included',
    items: [{
      name: '*现代服务*咨询服务费',
      specification: '标准服务',
      unit: '项',
      quantity: '1',
      unitPrice
    }]
  };
}

async function run() {
  await fs.mkdir(root, { recursive: true });
  const tenantId = 'tenant-sample-batch';
  const accountId = 'account-sample-batch';
  await updateStore((store) => {
    store.sellerProfiles[tenantId] = seller(tenantId);
  });

  const batch = await createBatch(accountId, tenantId, {
    name: '样票批次',
    tasks: [task(1)]
  });
  assert.equal(batch.productMode, 'sample_only');
  assert.equal(batch.readyCount, 1);
  assert.equal(batch.quotaEstimate.paymentRequired, false);
  assert.equal(Object.hasOwn(batch, 'quote'), false);
  assert.equal(batch.tasks[0].sellerTaxpayerType, 'general');
  assert.equal(batch.tasks[0].taxMethod, 'general');

  await assert.rejects(
    createBatch(accountId, tenantId, { tasks: [{ ...task(2), taxMethod: 'small_scale' }] }),
    (error) => error.code === 'CLIENT_SELLER_FIELDS_FORBIDDEN'
  );
  assert.equal((await listBatches(accountId, tenantId)).length, 1);
  await assert.rejects(
    getBatch(accountId, 'tenant-other', batch.id),
    (error) => error.code === 'BATCH_NOT_FOUND'
  );

  const updated = await updateBatchTask(accountId, tenantId, batch.id, batch.tasks[0].id, {
    buyerAddress: '江苏省苏州市修正路99号'
  });
  assert.equal(updated.tasks[0].buyerAddress, '江苏省苏州市修正路99号');
  const bulk = await bulkUpdateBatchTasks(accountId, tenantId, batch.id, {
    taskIds: [batch.tasks[0].id],
    patch: { priceMode: 'tax_excluded' }
  });
  assert.equal(bulk.updatedCount, 1);
  assert.equal(bulk.batch.tasks[0].priceMode, 'tax_excluded');

  await assert.rejects(
    confirmBatch(accountId, tenantId, batch.id, 'payment-not-allowed'),
    (error) => error.statusCode === 403 && error.code === 'PRODUCT_SAMPLE_ONLY'
  );
  const confirmed = await confirmBatch(accountId, tenantId, batch.id);
  assert.equal(confirmed.submitted, true);
  assert.equal(confirmed.invoiceRequests.length, 1);
  assert.equal(confirmed.invoiceRequests[0].productMode, 'sample_only');
  assert.equal(publicQuotaInStore(await readStore(), tenantId).used, 1);

  const repeated = await confirmBatch(accountId, tenantId, batch.id);
  assert.equal(repeated.submitted, false);
  assert.equal(publicQuotaInStore(await readStore(), tenantId).used, 1);
  const results = await getBatchResults(accountId, tenantId, batch.id);
  assert.equal(results.results[0].invoiceRequestId, confirmed.invoiceRequests[0].id);
  assert.equal(Object.hasOwn(results.results[0], 'formalInvoiceNumber'), false);
  assert.equal(Object.hasOwn(results.results[0], 'formalInvoiceUrl'), false);
  assert.equal(Object.hasOwn(results.results[0], 'formalInvoiceFileId'), false);

  const limitedTenantId = 'tenant-sample-batch-limited';
  const limitedAccountId = 'account-sample-batch-limited';
  await updateStore((store) => {
    store.sellerProfiles[limitedTenantId] = seller(limitedTenantId);
    store.tenantSettings[limitedTenantId] = {
      sampleDraftDailyQuota: { date: dateKey(new Date()), used: LIMIT - 1 }
    };
  });
  const limited = await createBatch(limitedAccountId, limitedTenantId, {
    tasks: [task(3), task(4)]
  });
  await assert.rejects(
    confirmBatch(limitedAccountId, limitedTenantId, limited.id),
    (error) => error.code === 'SAMPLE_DAILY_LIMIT_REACHED'
  );
  const afterLimit = await readStore();
  const rejected = afterLimit.batches.find((item) => item.id === limited.id);
  assert.equal(rejected.status, 'ready');
  assert.equal(rejected.tasks.every((item) => item.status === 'ready'), true);
  assert.equal(afterLimit.invoiceRequests.some((item) => item.sourceBatchId === limited.id), false);
  assert.equal(publicQuotaInStore(afterLimit, limitedTenantId).used, LIMIT - 1);

  const loadedModules = Object.keys(require.cache).map((entry) => entry.replace(/\\/g, '/'));
  assert.equal(loadedModules.some((entry) => entry.endsWith('/src/batch-service.js')), false);
  assert.equal(loadedModules.some((entry) => entry.endsWith('/src/sample-only-batch-service.js')), true);

  await fs.rm(root, { recursive: true, force: true });
  console.log('sample-only batch runtime tests passed');
}

run().catch(async (error) => {
  await fs.rm(root, { recursive: true, force: true });
  console.error(error);
  process.exitCode = 1;
});
