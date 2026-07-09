'use strict';

const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { assertRealIssuanceAllowed } = require('./product-mode');

const OPERATION_TYPES = new Set(['sync_stock', 'online_apply', 'distribute', 'blank_void']);
const OPERATION_STATUSES = new Set(['recorded', 'pending', 'done', 'failed', 'cancelled', 'canceled', 'rejected']);
const NON_BALANCE_STATUSES = new Set(['pending', 'failed', 'cancelled', 'canceled', 'rejected']);

function nowIso() {
  return new Date().toISOString();
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function cleanText(value, maxLength = 200) {
  return String(value || '').trim().slice(0, maxLength);
}

function tenantIdFor(identity, inputTenantId = '') {
  if (identity.allTenants) return cleanText(inputTenantId || identity.tenantId || 'default', 80) || 'default';
  return identity.tenantId;
}

function publicOperation(item) {
  return {
    id: item.id,
    tenantId: item.tenantId,
    type: item.type,
    invoiceType: item.invoiceType,
    invoiceCode: item.invoiceCode || '',
    startNo: item.startNo || '',
    endNo: item.endNo || '',
    quantity: item.quantity,
    status: item.status,
    operator: item.operator,
    reason: item.reason,
    balanceAfter: Number.isFinite(Number(item.balanceAfter)) ? Number(item.balanceAfter) : undefined,
    evidenceAttachmentId: item.evidenceAttachmentId || '',
    createdAt: item.createdAt
  };
}

function summarize(operations) {
  const balances = {};
  const summary = operations.reduce((result, item) => {
    const quantity = Math.max(0, Math.trunc(Number(item.quantity) || 0));
    const invoiceType = cleanText(item.invoiceType || '数电票', 120) || '数电票';
    const status = cleanText(item.status, 40);
    result.total += quantity;
    result.byType[item.type] = (result.byType[item.type] || 0) + 1;
    result.byStatus[status] = (result.byStatus[status] || 0) + 1;
    if (NON_BALANCE_STATUSES.has(status)) return result;

    if (item.type === 'sync_stock') {
      balances[invoiceType] = quantity;
    } else if (item.type === 'online_apply') {
      balances[invoiceType] = (balances[invoiceType] || 0) + quantity;
      result.inbound += quantity;
    } else if (item.type === 'distribute' || item.type === 'blank_void') {
      balances[invoiceType] = (balances[invoiceType] || 0) - quantity;
      result.outbound += quantity;
    }
    return result;
  }, { total: 0, available: 0, inbound: 0, outbound: 0, byType: {}, byStatus: {}, byInvoiceType: {} });

  summary.byInvoiceType = balances;
  summary.available = Object.values(balances).reduce((total, quantity) => total + quantity, 0);
  summary.hasShortage = Object.values(balances).some((quantity) => quantity < 0);
  return summary;
}

function summarizeNewestFirst(operations) {
  return summarize([...operations].reverse());
}

function availableFor(operations, invoiceType) {
  return Number(summarizeNewestFirst(operations).byInvoiceType[invoiceType]) || 0;
}

async function listInvoiceInventory(identity, filter = {}) {
  const tenantId = tenantIdFor(identity, filter.tenantId);
  const store = await readBusinessState();
  const tenantOperations = (store.invoiceInventoryOperations || [])
    .filter((item) => identity.allTenants || item.tenantId === tenantId)
    .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
  const operations = tenantOperations
    .filter((item) => !filter.type || item.type === filter.type)
    .filter((item) => !filter.status || item.status === filter.status)
    .map(publicOperation);
  return {
    summary: summarizeNewestFirst(tenantOperations),
    operations,
    lots: (store.invoiceInventoryLots || [])
      .filter((item) => identity.allTenants || item.tenantId === tenantId)
  };
}

async function createInvoiceInventoryOperation(identity, input = {}) {
  assertRealIssuanceAllowed();
  const type = cleanText(input.type, 40);
  if (!OPERATION_TYPES.has(type)) {
    throw Object.assign(new Error('库存操作类型不支持'), { statusCode: 400, code: 'INVENTORY_OPERATION_INVALID' });
  }
  const operator = cleanText(input.operator || identity.displayName || identity.accountId, 120);
  const reason = cleanText(input.reason || input.note, 500);
  if (!operator || !reason) {
    throw Object.assign(new Error('库存操作需要操作人和说明'), { statusCode: 400, code: 'INVENTORY_AUDIT_REQUIRED' });
  }
  const rawQuantity = Number(input.quantity);
  const quantity = Math.trunc(rawQuantity);
  if (!Number.isInteger(rawQuantity) || quantity < 0 || (type !== 'sync_stock' && quantity === 0)) {
    throw Object.assign(new Error('库存数量必须是有效的非负整数；申领、分发和作废数量必须大于 0'), {
      statusCode: 400,
      code: 'INVENTORY_QUANTITY_INVALID'
    });
  }
  const invoiceType = cleanText(input.invoiceType || '数电票', 120) || '数电票';
  const status = cleanText(input.status || 'recorded', 40);
  if (!OPERATION_STATUSES.has(status)) {
    throw Object.assign(new Error('库存操作状态不支持'), {
      statusCode: 400,
      code: 'INVENTORY_STATUS_INVALID'
    });
  }
  const operation = {
    id: createId('inv_op'),
    tenantId: tenantIdFor(identity, input.tenantId),
    type,
    invoiceType,
    invoiceCode: cleanText(input.invoiceCode, 80),
    startNo: cleanText(input.startNo, 80),
    endNo: cleanText(input.endNo, 80),
    quantity,
    status,
    operator,
    reason,
    evidenceAttachmentId: cleanText(input.evidenceAttachmentId, 120),
    createdAt: nowIso()
  };
  await updateBusinessState((store) => {
    store.invoiceInventoryOperations = Array.isArray(store.invoiceInventoryOperations) ? store.invoiceInventoryOperations : [];
    const tenantOperations = store.invoiceInventoryOperations
      .filter((item) => item.tenantId === operation.tenantId);
    const affectsBalance = !NON_BALANCE_STATUSES.has(operation.status);
    if (
      affectsBalance
      &&
      (type === 'distribute' || type === 'blank_void')
      && availableFor(tenantOperations, invoiceType) < quantity
    ) {
      throw Object.assign(new Error(`${invoiceType}当前库存不足，不能登记${type === 'distribute' ? '分发' : '空白作废'}`), {
        statusCode: 409,
        code: 'INVENTORY_BALANCE_INSUFFICIENT'
      });
    }
    const currentBalance = availableFor(tenantOperations, invoiceType);
    operation.balanceAfter = !affectsBalance
      ? currentBalance
      : type === 'sync_stock'
        ? quantity
        : currentBalance + (type === 'online_apply' ? quantity : -quantity);
    store.invoiceInventoryOperations.unshift(operation);
    store.invoiceInventoryOperations = store.invoiceInventoryOperations.slice(0, 10000);
    return operation;
  });
  return { operation: publicOperation(operation) };
}

module.exports = {
  createInvoiceInventoryOperation,
  listInvoiceInventory
};
