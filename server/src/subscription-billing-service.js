const fs = require('node:fs');
const path = require('node:path');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { assertRealIssuanceAllowed } = require('./product-mode');

const BILLABLE_OPERATION = 'blue_issue';
const NON_BILLABLE_OPERATIONS = new Set([
  'red_issue',
  'red_letter',
  'reconcile',
  'verify',
  'history',
  'export'
]);

function serviceError(message, code, statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function billingPeriodKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit'
  }).formatToParts(new Date(date));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}`;
}

function unavailable(code, reason) {
  return {
    available: false,
    code,
    reason,
    billingCycle: 'monthly_prepaid',
    autoRenew: false,
    carryOver: false,
    postpaid: false,
    refundMode: 'manual',
    plans: []
  };
}

function validatePlanTable(input, source) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return unavailable('SUBSCRIPTION_PLAN_TABLE_INVALID', '正式套餐价格表必须是 JSON 对象');
  }
  const version = String(input.version || '').trim();
  const approvalReference = String(input.approvalReference || '').trim();
  const approvedBy = String(input.approvedBy || '').trim();
  const approvedAt = String(input.approvedAt || '').trim();
  const approvalDocumentSha256 = String(input.approvalDocumentSha256 || '').trim().toLowerCase();
  if (!version || !approvalReference || !approvedBy || !approvedAt || !Number.isFinite(Date.parse(approvedAt))
    || !/^[a-f0-9]{64}$/.test(approvalDocumentSha256)) {
    return unavailable(
      'SUBSCRIPTION_PLAN_APPROVAL_MISSING',
      '正式套餐价格表缺少 version、approvalReference、approvedBy、有效 approvedAt 或签字凭证 SHA-256'
    );
  }
  if (input.currency !== 'CNY') {
    return unavailable('SUBSCRIPTION_PLAN_CURRENCY_INVALID', '正式套餐价格表 currency 必须为 CNY');
  }
  if (!Array.isArray(input.plans) || input.plans.length !== 3) {
    return unavailable('SUBSCRIPTION_PLAN_COUNT_INVALID', '正式套餐价格表必须且只能包含三档套餐');
  }

  const ids = new Set();
  const plans = [];
  for (const item of input.plans) {
    const id = String(item && item.id || '').trim();
    const name = String(item && item.name || '').trim();
    const monthlyPriceFen = Number(item && item.monthlyPriceFen);
    const invoiceQuota = Number(item && item.invoiceQuota);
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(id) || !name || ids.has(id)
      || !Number.isSafeInteger(monthlyPriceFen) || monthlyPriceFen <= 0
      || !Number.isSafeInteger(invoiceQuota) || invoiceQuota <= 0) {
      return unavailable(
        'SUBSCRIPTION_PLAN_ITEM_INVALID',
        '每档套餐必须具有唯一合法 id、名称、正整数 monthlyPriceFen 和正整数 invoiceQuota'
      );
    }
    ids.add(id);
    plans.push({
      id,
      name,
      monthlyPriceFen,
      monthlyPrice: (monthlyPriceFen / 100).toFixed(2),
      invoiceQuota
    });
  }
  return {
    available: true,
    source,
    version,
    approvalReference,
    approvalDocumentSha256,
    approvedBy,
    approvedAt: new Date(approvedAt).toISOString(),
    currency: 'CNY',
    billingCycle: 'monthly_prepaid',
    autoRenew: false,
    carryOver: false,
    postpaid: false,
    refundMode: 'manual',
    plans
  };
}

function loadSubscriptionPlanTable(env = process.env) {
  let raw = String(env.SUBSCRIPTION_PLAN_TABLE_JSON || '').trim();
  let source = 'env';
  if (!raw) {
    const file = String(env.SUBSCRIPTION_PLAN_TABLE_FILE || '').trim();
    if (!file) {
      return unavailable(
        'SUBSCRIPTION_PLAN_TABLE_MISSING',
        '未导入经业务签字的三档套餐价格额度表'
      );
    }
    source = 'file';
    try {
      raw = fs.readFileSync(path.resolve(file), 'utf8');
    } catch {
      return unavailable('SUBSCRIPTION_PLAN_TABLE_UNREADABLE', '正式套餐价格表文件不可读取');
    }
  }
  try {
    return validatePlanTable(JSON.parse(raw), source);
  } catch (error) {
    return unavailable('SUBSCRIPTION_PLAN_TABLE_INVALID_JSON', `正式套餐价格表 JSON 无效：${error.message}`);
  }
}

function getSubscriptionPlans() {
  const table = loadSubscriptionPlanTable();
  if (!table.available) return table;
  return {
    available: true,
    version: table.version,
    currency: table.currency,
    billingCycle: table.billingCycle,
    autoRenew: false,
    carryOver: false,
    postpaid: false,
    refundMode: 'manual',
    plans: table.plans
  };
}

function requireSubscriptionPlan(planId) {
  const table = loadSubscriptionPlanTable();
  if (!table.available) {
    throw serviceError(table.reason, table.code, 503);
  }
  const plan = table.plans.find((item) => item.id === String(planId || ''));
  if (!plan) throw serviceError('套餐不存在或未在正式价格表中启用', 'SUBSCRIPTION_PLAN_NOT_FOUND', 404);
  return { table, plan };
}

function validateBillingPeriod(value, now = new Date()) {
  const period = String(value || billingPeriodKey(now)).trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    throw serviceError('billingPeriod 必须为 YYYY-MM', 'BILLING_PERIOD_INVALID');
  }
  if (period < billingPeriodKey(now)) {
    throw serviceError('不能购买已经结束的账期', 'BILLING_PERIOD_ENDED', 409);
  }
  return period;
}

function tenantBillingRoot(store, tenantId, create = false) {
  store.billingAccounts = store.billingAccounts && typeof store.billingAccounts === 'object'
    ? store.billingAccounts
    : {};
  let root = store.billingAccounts[tenantId];
  if (!root && create) {
    root = { tenantId, periods: {}, createdAt: new Date().toISOString() };
    store.billingAccounts[tenantId] = root;
  }
  if (root && (!root.periods || typeof root.periods !== 'object')) root.periods = {};
  return root || null;
}

function refreshCounts(period) {
  const reservations = Object.values(period.reservations || {});
  period.reservedCount = reservations.filter((item) => item.status === 'reserved').length;
  period.consumedCount = reservations.filter((item) => item.status === 'consumed').length;
  period.frozenCount = reservations.filter((item) => item.status === 'frozen').length;
  period.remaining = Math.max(
    Number(period.invoiceQuota || 0) - period.reservedCount - period.consumedCount - period.frozenCount,
    0
  );
  return period;
}

function publicInvoiceQuota(tenantId, billingPeriod, period) {
  if (!period) {
    return {
      type: 'invoice',
      tenantId,
      billingPeriod,
      status: 'inactive',
      limit: 0,
      reserved: 0,
      consumed: 0,
      frozen: 0,
      remaining: 0,
      autoRenew: false,
      carryOver: false,
      postpaid: false
    };
  }
  refreshCounts(period);
  return {
    type: 'invoice',
    tenantId,
    billingPeriod,
    status: period.status,
    planId: period.planId,
    planName: period.planName,
    planVersion: period.planVersion,
    limit: period.invoiceQuota,
    reserved: period.reservedCount,
    consumed: period.consumedCount,
    frozen: period.frozenCount,
    remaining: period.remaining,
    autoRenew: false,
    carryOver: false,
    postpaid: false
  };
}

function activateSubscriptionInStore(store, order, at = new Date()) {
  assertRealIssuanceAllowed();
  if (!order || order.type !== 'subscription' || !order.tenantId || !order.billingPeriod) {
    throw serviceError('支付订单不是有效的订阅订单', 'SUBSCRIPTION_ORDER_INVALID', 409);
  }
  const root = tenantBillingRoot(store, order.tenantId, true);
  const existing = root.periods[order.billingPeriod];
  if (existing) {
    if (existing.paymentOrderId !== order.id) {
      throw serviceError('该账期已有其他生效套餐，退款需人工处理', 'SUBSCRIPTION_PERIOD_CONFLICT', 409);
    }
    order.entitlementActivatedAt = order.entitlementActivatedAt || existing.activatedAt;
    return publicInvoiceQuota(order.tenantId, order.billingPeriod, existing);
  }
  const activatedAt = new Date(at).toISOString();
  const period = {
    tenantId: order.tenantId,
    billingPeriod: order.billingPeriod,
    status: 'active',
    planId: order.planId,
    planName: order.planName,
    planVersion: order.planVersion,
    approvalReference: order.approvalReference,
    approvalDocumentSha256: order.approvalDocumentSha256,
    invoiceQuota: order.invoiceQuota,
    paymentOrderId: order.id,
    activatedAt,
    reservations: {}
  };
  root.periods[order.billingPeriod] = period;
  root.updatedAt = activatedAt;
  order.entitlementActivatedAt = activatedAt;
  return publicInvoiceQuota(order.tenantId, order.billingPeriod, period);
}

function invoiceQuotaDisposition(operation) {
  if (operation === BILLABLE_OPERATION) return { billable: true, operation };
  if (NON_BILLABLE_OPERATIONS.has(operation)) return { billable: false, operation };
  throw serviceError('未知开票额度操作类型', 'INVOICE_QUOTA_OPERATION_INVALID');
}

function requiresInvoiceQuota(operation) {
  return invoiceQuotaDisposition(operation).billable;
}

async function getInvoiceQuota(tenantId, options = {}) {
  const billingPeriod = billingPeriodKey(options.at || new Date());
  const store = await readBusinessState();
  const root = tenantBillingRoot(store, tenantId, false);
  return publicInvoiceQuota(tenantId, billingPeriod, root && root.periods[billingPeriod]);
}

function reserveInvoiceQuotaInStore(store, input = {}) {
  assertRealIssuanceAllowed();
  const disposition = invoiceQuotaDisposition(input.operation);
  if (!disposition.billable) {
    return { billable: false, operation: disposition.operation, status: 'not_applicable' };
  }
  const tenantId = String(input.tenantId || '').trim();
  const invoiceRequestId = String(input.invoiceRequestId || '').trim();
  if (!tenantId || !invoiceRequestId) {
    throw serviceError('预留开票额度需要 tenantId 和 invoiceRequestId', 'INVOICE_QUOTA_IDENTITY_REQUIRED');
  }
  const billingPeriod = billingPeriodKey(input.at || new Date());
  const root = tenantBillingRoot(store, tenantId, false);
  const period = root && root.periods[billingPeriod];
  if (!period || period.status !== 'active') {
    throw serviceError('当前账期没有生效订阅，不能创建蓝票执行许可', 'SUBSCRIPTION_REQUIRED', 402);
  }
  period.reservations = period.reservations || {};
  let reservation = period.reservations[invoiceRequestId];
  if (reservation && reservation.status === 'frozen') {
    throw serviceError('税局结果未知，额度已冻结，禁止重复开票', 'INVOICE_QUOTA_FROZEN', 409);
  }
  if (reservation && reservation.status === 'consumed') {
    throw serviceError('该蓝票额度已核销，禁止重复开票', 'INVOICE_QUOTA_ALREADY_CONSUMED', 409);
  }
  if (reservation && reservation.status === 'reserved') {
    return {
      billable: true,
      reservation: { ...reservation },
      quota: publicInvoiceQuota(tenantId, billingPeriod, period)
    };
  }
  refreshCounts(period);
  if (period.remaining <= 0) {
    throw serviceError('本月开票额度已用完，不支持超额后付', 'INVOICE_QUOTA_EXHAUSTED', 402);
  }
  const now = new Date(input.at || new Date()).toISOString();
  reservation = {
    invoiceRequestId,
    billingPeriod,
    status: 'reserved',
    attempts: Number(reservation && reservation.attempts || 0) + 1,
    reservedAt: now,
    updatedAt: now
  };
  period.reservations[invoiceRequestId] = reservation;
  root.updatedAt = now;
  return {
    billable: true,
    reservation: { ...reservation },
    quota: publicInvoiceQuota(tenantId, billingPeriod, period)
  };
}

async function reserveInvoiceQuota(input = {}) {
  return updateBusinessState((store) => reserveInvoiceQuotaInStore(store, input));
}

function settlementStatus(outcome) {
  if (outcome === 'issued') return 'consumed';
  if (['failed', 'issue_failed', 'cancelled', 'canceled'].includes(outcome)) return 'released';
  if (outcome === 'result_unknown') return 'frozen';
  throw serviceError('未知开票额度结算结果', 'INVOICE_QUOTA_OUTCOME_INVALID');
}

function settleInvoiceQuotaInStore(store, input = {}) {
  if (settlementStatus(input.outcome) === 'consumed') assertRealIssuanceAllowed();
  const tenantId = String(input.tenantId || '').trim();
  const invoiceRequestId = String(input.invoiceRequestId || '').trim();
  if (!tenantId || !invoiceRequestId) {
    throw serviceError('结算开票额度需要 tenantId 和 invoiceRequestId', 'INVOICE_QUOTA_IDENTITY_REQUIRED');
  }
  const targetStatus = settlementStatus(input.outcome);
  if (input.billingPeriod && !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(input.billingPeriod))) {
    throw serviceError('billingPeriod 必须为 YYYY-MM', 'BILLING_PERIOD_INVALID');
  }
  const root = tenantBillingRoot(store, tenantId, false);
  const billingPeriod = input.billingPeriod
    ? String(input.billingPeriod)
    : Object.keys(root && root.periods || {}).find((periodKey) => (
      root.periods[periodKey].reservations
      && root.periods[periodKey].reservations[invoiceRequestId]
    )) || billingPeriodKey(input.at || new Date());
  const period = root && root.periods[billingPeriod];
  const reservation = period && period.reservations && period.reservations[invoiceRequestId];
  if (!reservation) {
    throw serviceError('未找到该蓝票的额度预留记录', 'INVOICE_QUOTA_RESERVATION_MISSING', 409);
  }
  if (reservation.status === targetStatus) {
    return {
      reservation: { ...reservation },
      quota: publicInvoiceQuota(tenantId, billingPeriod, period)
    };
  }
  const allowed = reservation.status === 'reserved'
    || (reservation.status === 'frozen' && ['consumed', 'released'].includes(targetStatus));
  if (!allowed) {
    throw serviceError(
      `额度记录不能从 ${reservation.status} 变更为 ${targetStatus}`,
      'INVOICE_QUOTA_TRANSITION_INVALID',
      409
    );
  }
  const now = new Date(input.at || new Date()).toISOString();
  reservation.status = targetStatus;
  reservation.updatedAt = now;
  reservation[`${targetStatus}At`] = now;
  root.updatedAt = now;
  return {
    reservation: { ...reservation },
    quota: publicInvoiceQuota(tenantId, billingPeriod, period)
  };
}

async function settleInvoiceQuota(input = {}) {
  return updateBusinessState((store) => settleInvoiceQuotaInStore(store, input));
}

module.exports = {
  BILLABLE_OPERATION,
  activateSubscriptionInStore,
  billingPeriodKey,
  getInvoiceQuota,
  getSubscriptionPlans,
  loadSubscriptionPlanTable,
  requireSubscriptionPlan,
  requiresInvoiceQuota,
  reserveInvoiceQuota,
  reserveInvoiceQuotaInStore,
  settleInvoiceQuota,
  settleInvoiceQuotaInStore,
  validateBillingPeriod
};
