const { parseTaxRate } = require('./tax-rate');

const PRICE_MODE_INCLUDED = 'tax_included';
const PRICE_MODE_EXCLUDED = 'tax_excluded';

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function normalizePriceMode(value, includeTax = true) {
  const raw = String(value || '').trim().toLowerCase();
  if (['tax_excluded', 'excluded', 'without_tax', '不含税', '未税', '否', 'false', '0', 'no', 'n'].includes(raw)) {
    return PRICE_MODE_EXCLUDED;
  }
  if (['tax_included', 'included', 'with_tax', '含税', '价税合计', '是', 'true', '1', 'yes', 'y'].includes(raw)) {
    return PRICE_MODE_INCLUDED;
  }
  return includeTax === false ? PRICE_MODE_EXCLUDED : PRICE_MODE_INCLUDED;
}

function priceModeToIncludeTax(priceMode) {
  return normalizePriceMode(priceMode) !== PRICE_MODE_EXCLUDED;
}

function formatUnitPrice(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '0.00';
  const fixed = number.toFixed(11).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return fixed.includes('.') ? fixed : `${fixed}.00`;
}

function calculateItem(item, includeTax) {
  const priceMode = normalizePriceMode(
    typeof includeTax === 'string' ? includeTax : item.priceMode,
    includeTax
  );
  const isTaxIncluded = priceModeToIncludeTax(priceMode);
  const quantity = Number(item.quantity);
  const unitPrice = Number(item.unitPrice);
  const rateInfo = parseTaxRate(item.taxRate);
  const rate = rateInfo.valid ? rateInfo.decimal : 0;
  const enteredAmount = roundMoney(quantity * unitPrice);
  const taxAmount = isTaxIncluded
    ? roundMoney(enteredAmount * rate / (1 + rate))
    : roundMoney(enteredAmount * rate);
  const amountWithoutTax = isTaxIncluded
    ? roundMoney(enteredAmount - taxAmount)
    : enteredAmount;
  const amountWithTax = isTaxIncluded
    ? enteredAmount
    : roundMoney(enteredAmount + taxAmount);
  const standardUnitPrice = quantity ? amountWithoutTax / quantity : 0;

  return {
    ...item,
    priceMode,
    includeTax: isTaxIncluded,
    quantityValue: quantity,
    unitPriceValue: unitPrice,
    enteredUnitPrice: Number.isFinite(unitPrice) ? formatUnitPrice(unitPrice) : '',
    enteredAmount: Number.isFinite(enteredAmount) ? enteredAmount.toFixed(2) : '0.00',
    standardUnitPrice: formatUnitPrice(standardUnitPrice),
    taxRate: rateInfo.normalized || item.taxRate || '',
    taxRateValid: rateInfo.valid,
    taxRateError: rateInfo.message,
    amount: amountWithTax.toFixed(2),
    amountWithTax: amountWithTax.toFixed(2),
    amountWithoutTax: amountWithoutTax.toFixed(2),
    taxAmount: taxAmount.toFixed(2)
  };
}

function calculateInvoice(items, includeTax) {
  const priceMode = normalizePriceMode(includeTax, includeTax);
  const calculatedItems = items.map((item) => calculateItem({ ...item, priceMode }, priceMode));
  const totals = calculatedItems.reduce((result, item) => {
    result.amountWithoutTax += Number(item.amountWithoutTax);
    result.taxAmount += Number(item.taxAmount);
    result.amountWithTax += Number(item.amount);
    return result;
  }, {
    amountWithoutTax: 0,
    taxAmount: 0,
    amountWithTax: 0
  });

  return {
    priceMode,
    includeTax: priceModeToIncludeTax(priceMode),
    items: calculatedItems,
    amountWithoutTax: roundMoney(totals.amountWithoutTax).toFixed(2),
    taxAmount: roundMoney(totals.taxAmount).toFixed(2),
    amountWithTax: roundMoney(totals.amountWithTax).toFixed(2)
  };
}

function convertItemPriceMode(item, targetMode, currentMode) {
  const nextMode = normalizePriceMode(targetMode);
  const calculated = calculateItem(item, normalizePriceMode(currentMode, item.includeTax !== false));
  const quantity = Number(item.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return { ...item, priceMode: nextMode };
  }
  const nextUnitPrice = nextMode === PRICE_MODE_INCLUDED
    ? Number(calculated.amountWithTax) / quantity
    : Number(calculated.amountWithoutTax) / quantity;
  return {
    ...item,
    priceMode: nextMode,
    unitPrice: roundMoney(nextUnitPrice).toFixed(2)
  };
}

function convertItemsPriceMode(items, targetMode, currentMode) {
  return (items || []).map((item) => convertItemPriceMode(item, targetMode, currentMode));
}

module.exports = {
  PRICE_MODE_EXCLUDED,
  PRICE_MODE_INCLUDED,
  calculateInvoice,
  convertItemsPriceMode,
  normalizePriceMode,
  priceModeToIncludeTax
};
