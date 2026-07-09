'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `sample-draft-quota-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';
process.env.PRODUCT_MODE = 'sample_only';

const { readStore, updateStore } = require('../src/store');
const { confirmBatch } = require('../src/batch-service');
const { createGeneralInvoiceDraft } = require('../src/invoice-entry-token-service');
const {
  LIMIT,
  dateKey,
  publicQuotaInStore,
  reserveSampleDraftsInStore
} = require('../src/sample-draft-quota-service');

async function run() {
  const tenantId = 'tenant-sample-quota';
  const beforeMidnight = new Date('2026-07-15T15:59:59.000Z');
  const afterMidnight = new Date('2026-07-15T16:00:00.000Z');
  assert.equal(dateKey(beforeMidnight), '2026-07-15');
  assert.equal(dateKey(afterMidnight), '2026-07-16');

  const localStore = { tenantSettings: {} };
  reserveSampleDraftsInStore(localStore, tenantId, LIMIT, beforeMidnight);
  assert.deepEqual(
    Object.fromEntries(['limit', 'used', 'remaining'].map((key) => [key, publicQuotaInStore(localStore, tenantId, beforeMidnight)[key]])),
    { limit: 100, used: 100, remaining: 0 }
  );
  assert.throws(
    () => reserveSampleDraftsInStore(localStore, tenantId, 1, beforeMidnight),
    (error) => error.statusCode === 429 && error.code === 'SAMPLE_DAILY_LIMIT_REACHED'
  );
  assert.equal(publicQuotaInStore(localStore, tenantId, afterMidnight).used, 0);

  await fs.mkdir(temporaryDirectory, { recursive: true });
  const results = await Promise.allSettled(Array.from({ length: LIMIT + 1 }, () => (
    updateStore((store) => reserveSampleDraftsInStore(store, tenantId, 1, beforeMidnight))
  )));
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, LIMIT);
  assert.equal(results.filter((item) => item.status === 'rejected' && item.reason.code === 'SAMPLE_DAILY_LIMIT_REACHED').length, 1);

  const persisted = await readStore();
  assert.equal(publicQuotaInStore(persisted, tenantId, beforeMidnight).used, LIMIT);
  await assert.rejects(
    updateStore((store) => {
      store.invoiceRequests.push({ id: 'must-not-persist' });
      reserveSampleDraftsInStore(store, tenantId, 2, beforeMidnight);
    }),
    (error) => error.code === 'SAMPLE_DAILY_LIMIT_REACHED'
  );
  const unchanged = await readStore();
  assert.equal(unchanged.invoiceRequests.some((item) => item.id === 'must-not-persist'), false);
  assert.equal(publicQuotaInStore(unchanged, tenantId, beforeMidnight).used, LIMIT);

  const batchTenantId = 'tenant-batch-quota';
  const batchId = 'batch-over-daily-limit';
  await updateStore((store) => {
    store.tenantSettings[batchTenantId] = {
      sampleDraftDailyQuota: { date: dateKey(new Date()), used: LIMIT - 1 }
    };
    store.batches.unshift({
      id: batchId,
      accountId: 'account-batch-quota',
      tenantId: batchTenantId,
      status: 'ready',
      invalidCount: 0,
      tasks: [
        { id: 'batch-task-1', status: 'ready' },
        { id: 'batch-task-2', status: 'ready' }
      ]
    });
  });
  await assert.rejects(
    confirmBatch('account-batch-quota', batchTenantId, batchId),
    (error) => error.code === 'SAMPLE_DAILY_LIMIT_REACHED'
  );
  const rejectedBatchStore = await readStore();
  const rejectedBatch = rejectedBatchStore.batches.find((item) => item.id === batchId);
  assert.equal(rejectedBatch.status, 'ready');
  assert.equal(rejectedBatch.tasks.every((item) => item.status === 'ready'), true);
  assert.equal(rejectedBatchStore.invoiceRequests.some((item) => item.sourceBatchId === batchId), false);
  assert.equal(publicQuotaInStore(rejectedBatchStore, batchTenantId).used, LIMIT - 1);

  const scanTenantId = 'tenant-general-scan-quota';
  const scanAccountId = 'account-general-scan-quota';
  await updateStore((store) => {
    store.sellerProfiles[scanTenantId] = {
      tenantId: scanTenantId,
      companyName: '通用码样票销售方有限公司',
      taxNumber: '91320594MA1ABCDE12',
      taxpayerType: 'general',
      taxMethod: 'general',
      industry: '现代服务',
      taxRegion: '江苏省苏州市',
      defaultInvoiceMedium: 'digital',
      defaultInvoiceKind: 'normal',
      defaultBusinessScenario: 'normal',
      address: '苏州市工业园区样票路1号',
      phone: '0512-88886666',
      bankName: '测试银行苏州分行',
      bankAccount: '6222020000000000000',
      drawer: '开票员',
      reviewer: '复核员',
      payee: '收款员',
      verificationStatus: 'approved'
    };
    store.tenantSettings[scanTenantId] = {
      sampleDraftDailyQuota: { date: dateKey(new Date()), used: LIMIT - 1 }
    };
  });
  const scanClaim = {
    type: 'general',
    jti: 'general-scan-quota-token',
    scopedIdentity: { tenantId: scanTenantId, accountId: scanAccountId }
  };
  await createGeneralInvoiceDraft(scanClaim, {
    buyer: { companyName: '通用码购方有限公司', taxNumber: '91320100MA1ABCDE34' }
  });
  await assert.rejects(
    createGeneralInvoiceDraft({ ...scanClaim, jti: 'general-scan-over-limit' }, {
      buyer: { companyName: '超限购方有限公司', taxNumber: '91320100MA1ABCDE35' }
    }),
    (error) => error.code === 'SAMPLE_DAILY_LIMIT_REACHED'
  );
  const scanStore = await readStore();
  assert.equal(scanStore.invoiceRequests.filter((item) => item.tenantId === scanTenantId).length, 1);
  assert.equal(publicQuotaInStore(scanStore, scanTenantId).used, LIMIT);

  await fs.rm(temporaryDirectory, { recursive: true, force: true });
  console.log('sample draft quota test passed');
}

run().catch(async (error) => {
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
  console.error(error);
  process.exitCode = 1;
});
