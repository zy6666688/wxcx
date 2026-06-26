'use strict';

const { invoiceAdjustmentDefinitions } = require('../../utils/tax-standard-config');

function money(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round((number + Number.EPSILON) * 100) / 100 : 0;
}

function formatMoney(value) {
  return money(value).toFixed(2);
}

function toCents(value) {
  return Math.round(money(value) * 100);
}

function formatCents(value) {
  return (Math.round(value) / 100).toFixed(2);
}

function itemGrossAmount(item = {}) {
  return money(
    item.amountWithTax
      || item.totalAmount
      || item.amount
      || money(item.quantity || 1) * money(item.unitPrice)
  );
}

function buildDiscountLines(items, grossAmount, discountAmount) {
  const sourceItems = items.length
    ? items
    : [{ id: 'total', name: '整单折扣', amountWithTax: grossAmount }];
  const grossLines = sourceItems
    .map((item, index) => ({
      itemId: String(item.id || item.itemId || `item-${index + 1}`),
      itemName: String(item.name || item.itemName || item.title || ''),
      taxRate: String(item.taxRate || ''),
      grossCents: toCents(itemGrossAmount(item))
    }))
    .filter((line) => line.grossCents > 0);
  const totalCents = grossLines.reduce((sum, line) => sum + line.grossCents, 0);
  const discountCents = toCents(discountAmount);
  if (!totalCents || discountCents <= 0) return [];

  let allocated = 0;
  return grossLines.map((line, index) => {
    const isLast = index === grossLines.length - 1;
    const lineDiscountCents = isLast
      ? discountCents - allocated
      : Math.round((discountCents * line.grossCents) / totalCents);
    allocated += lineDiscountCents;
    return {
      itemId: line.itemId,
      itemName: line.itemName,
      taxRate: line.taxRate,
      grossAmount: formatCents(line.grossCents),
      discountAmount: formatCents(lineDiscountCents),
      netAmount: formatCents(Math.max(line.grossCents - lineDiscountCents, 0))
    };
  });
}

function previewDiscount(input = {}) {
  const definition = invoiceAdjustmentDefinitions.commercial_discount;
  const items = Array.isArray(input.items) ? input.items : [];
  const discountAmount = money(input.discountAmount || input.adjustment?.discountAmount);
  const remarkOnly = Boolean(input.remarkOnly || input.adjustment?.remarkOnly);
  const grossAmount = money(input.grossAmount || items.reduce((sum, item) => (
    sum + money(item.amountWithTax || item.amount || money(item.quantity || 1) * money(item.unitPrice))
  ), 0));

  const warnings = [];
  const errors = [];
  if (discountAmount <= 0) errors.push('折扣金额必须大于 0');
  if (discountAmount > grossAmount) errors.push('折扣金额不能大于销售额');
  if (remarkOnly) {
    errors.push('折扣额仅写入备注栏不得抵减销售额');
  }
  warnings.push('折扣如需抵减销售额，销售额和折扣额必须在同一张发票金额栏分别注明。');

  return {
    adjustmentType: definition.key,
    sourceIds: definition.sourceIds,
    grossAmount: formatMoney(grossAmount),
    discountAmount: formatMoney(discountAmount),
    netAmount: formatMoney(Math.max(grossAmount - discountAmount, 0)),
    discountLines: buildDiscountLines(items, grossAmount, discountAmount),
    requireSameInvoiceAmountColumn: true,
    disallowRemarkOnly: true,
    errors,
    warnings,
    canApply: errors.length === 0
  };
}

module.exports = {
  previewDiscount
};
