const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-subscription-billing-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';
process.env.PAYMENT_MODE = 'demo';
process.env.DAILY_LIMIT = '2';
delete process.env.SUBSCRIPTION_PLAN_TABLE_JSON;
delete process.env.SUBSCRIPTION_PLAN_TABLE_FILE;

const signedPlanTable = {
  version: 'price-2026-07-approved',
  approvalReference: 'SIGNED-PRICE-2026-07-001',
  approvalDocumentSha256: 'a'.repeat(64),
  approvedBy: '业务负责人测试签字',
  approvedAt: '2026-07-14T00:00:00+08:00',
  currency: 'CNY',
  plans: [
    { id: 'basic', name: '基础版', monthlyPriceFen: 12345, invoiceQuota: 2 },
    { id: 'pro', name: '专业版', monthlyPriceFen: 45678, invoiceQuota: 20 },
    { id: 'enterprise', name: '企业版', monthlyPriceFen: 98765, invoiceQuota: 200 }
  ]
};

const {
  createSubscriptionPaymentOrder,
  getSubscriptionPlans,
  simulatePayment
} = require('../src/payment-service');
const {
  consumeQccQuota,
  getInvoiceQuota,
  getQuota,
  requiresInvoiceQuota,
  reserveInvoiceQuota,
  settleInvoiceQuota
} = require('../src/account-service');
const {
  billingPeriodKey,
  loadSubscriptionPlanTable,
  reserveInvoiceQuotaInStore,
  settleInvoiceQuotaInStore
} = require('../src/subscription-billing-service');
const { updateBusinessState } = require('../src/repositories/business-repository');
const { getProductionReadiness } = require('../src/production-readiness-service');

async function rejectsCode(promise, code) {
  await assert.rejects(promise, (error) => error && error.code === code);
}

async function run() {
  await fs.mkdir(temporaryDirectory, { recursive: true });
  try {
    const unavailable = getSubscriptionPlans();
    assert.equal(unavailable.available, false);
    assert.equal(unavailable.code, 'SUBSCRIPTION_PLAN_TABLE_MISSING');

    const readiness = await getProductionReadiness({ strict: true, profile: 'infrastructure' });
    const priceGate = readiness.checks.find((check) => check.name === 'subscription_plan_table');
    assert.equal(priceGate.status, 'fail');

    const tableFile = path.join(temporaryDirectory, 'signed-price-table.json');
    await fs.writeFile(tableFile, JSON.stringify(signedPlanTable), 'utf8');
    process.env.SUBSCRIPTION_PLAN_TABLE_FILE = tableFile;
    const filePlans = loadSubscriptionPlanTable();
    assert.equal(filePlans.available, true);
    assert.equal(filePlans.source, 'file');
    assert.equal(filePlans.plans.length, 3);

    delete process.env.SUBSCRIPTION_PLAN_TABLE_FILE;
    process.env.SUBSCRIPTION_PLAN_TABLE_JSON = JSON.stringify(signedPlanTable);
    const plans = getSubscriptionPlans();
    assert.equal(plans.available, true);
    assert.equal(plans.autoRenew, false);
    assert.equal(plans.carryOver, false);
    assert.equal(plans.postpaid, false);

    const identity = { accountId: 'billing-account-a', tenantId: 'billing-tenant-a' };
    const billingPeriod = billingPeriodKey();
    const created = await createSubscriptionPaymentOrder(identity, { planId: 'basic', billingPeriod });
    assert.equal(created.order.type, 'subscription');
    assert.equal(created.order.amountFen, 12345);
    assert.equal(created.order.invoiceQuota, 2);
    assert.equal(created.order.approvalDocumentSha256, 'a'.repeat(64));
    assert.equal(created.order.billingPeriod, billingPeriod);
    assert.equal(created.order.refundMode, 'manual');
    assert.equal(created.paymentParams, null);

    const reused = await createSubscriptionPaymentOrder(identity, { planId: 'basic', billingPeriod });
    assert.equal(reused.order.id, created.order.id);
    await rejectsCode(
      createSubscriptionPaymentOrder(identity, { planId: 'pro', billingPeriod }),
      'SUBSCRIPTION_PERIOD_ORDER_EXISTS'
    );

    const paid = await simulatePayment(identity, created.order.id);
    assert.equal(paid.status, 'PAID');
    assert.ok(paid.entitlementActivatedAt);
    const paidAgain = await simulatePayment(identity, created.order.id);
    assert.equal(paidAgain.entitlementActivatedAt, paid.entitlementActivatedAt);

    const initialQuota = await getInvoiceQuota(identity.tenantId);
    assert.equal(initialQuota.limit, 2);
    assert.equal(initialQuota.remaining, 2);
    assert.equal(initialQuota.type, 'invoice');

    const qcc = await consumeQccQuota(identity.accountId);
    assert.equal(qcc.qccCalls, 1);
    assert.equal((await getQuota(identity.accountId)).remaining, 1);
    assert.equal((await getInvoiceQuota(identity.tenantId)).remaining, 2);

    assert.equal(requiresInvoiceQuota('blue_issue'), true);
    assert.equal(requiresInvoiceQuota('red_letter'), false);
    const redBypass = await reserveInvoiceQuota({
      tenantId: 'tenant-without-subscription',
      invoiceRequestId: 'red-1',
      operation: 'red_letter'
    });
    assert.equal(redBypass.status, 'not_applicable');

    const first = await reserveInvoiceQuota({
      tenantId: identity.tenantId,
      invoiceRequestId: 'blue-1',
      operation: 'blue_issue'
    });
    assert.equal(first.quota.reserved, 1);
    assert.equal(first.quota.remaining, 1);
    const firstAgain = await reserveInvoiceQuota({
      tenantId: identity.tenantId,
      invoiceRequestId: 'blue-1',
      operation: 'blue_issue'
    });
    assert.equal(firstAgain.quota.reserved, 1);

    await reserveInvoiceQuota({
      tenantId: identity.tenantId,
      invoiceRequestId: 'blue-2',
      operation: 'blue_issue'
    });
    await rejectsCode(reserveInvoiceQuota({
      tenantId: identity.tenantId,
      invoiceRequestId: 'blue-3',
      operation: 'blue_issue'
    }), 'INVOICE_QUOTA_EXHAUSTED');

    const issued = await settleInvoiceQuota({
      tenantId: identity.tenantId,
      invoiceRequestId: 'blue-1',
      outcome: 'issued'
    });
    assert.equal(issued.quota.consumed, 1);
    await rejectsCode(reserveInvoiceQuota({
      tenantId: identity.tenantId,
      invoiceRequestId: 'blue-1',
      operation: 'blue_issue'
    }), 'INVOICE_QUOTA_ALREADY_CONSUMED');

    const released = await settleInvoiceQuota({
      tenantId: identity.tenantId,
      invoiceRequestId: 'blue-2',
      outcome: 'issue_failed'
    });
    assert.equal(released.quota.remaining, 1);
    await reserveInvoiceQuota({
      tenantId: identity.tenantId,
      invoiceRequestId: 'blue-3',
      operation: 'blue_issue'
    });
    const frozen = await settleInvoiceQuota({
      tenantId: identity.tenantId,
      invoiceRequestId: 'blue-3',
      outcome: 'result_unknown'
    });
    assert.equal(frozen.quota.frozen, 1);
    assert.equal(frozen.quota.remaining, 0);
    await rejectsCode(reserveInvoiceQuota({
      tenantId: identity.tenantId,
      invoiceRequestId: 'blue-3',
      operation: 'blue_issue'
    }), 'INVOICE_QUOTA_FROZEN');
    const resolvedFailed = await settleInvoiceQuota({
      tenantId: identity.tenantId,
      invoiceRequestId: 'blue-3',
      outcome: 'failed'
    });
    assert.equal(resolvedFailed.quota.frozen, 0);
    assert.equal(resolvedFailed.quota.remaining, 1);

    const sameTransaction = await updateBusinessState((store) => {
      const reserved = reserveInvoiceQuotaInStore(store, {
        tenantId: identity.tenantId,
        invoiceRequestId: 'blue-same-transaction',
        operation: 'blue_issue'
      });
      const settled = settleInvoiceQuotaInStore(store, {
        tenantId: identity.tenantId,
        invoiceRequestId: 'blue-same-transaction',
        outcome: 'failed'
      });
      return { reserved, settled };
    });
    assert.equal(sameTransaction.reserved.quota.remaining, 0);
    assert.equal(sameTransaction.settled.reservation.status, 'released');
    assert.equal(sameTransaction.settled.quota.remaining, 1);

    delete process.env.SUBSCRIPTION_PLAN_TABLE_JSON;
    await rejectsCode(
      createSubscriptionPaymentOrder(
        { accountId: 'billing-account-b', tenantId: 'billing-tenant-b' },
        { planId: 'basic', billingPeriod }
      ),
      'SUBSCRIPTION_PLAN_TABLE_MISSING'
    );

    console.log('订阅与开票额度账本测试通过：正式价格门禁、月付激活、原子预留及终态结算正常。');
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
