'use strict';

const SUPPORTED_TAX_RATE_LIST = ['0%', '0.5%', '1%', '1.5%', '2%', '3%', '5%', '6%', '9%', '13%'];
const SUPPORTED_TAX_RATES = new Set(SUPPORTED_TAX_RATE_LIST);

function trimZeros(value) {
  return String(value).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

function formatRateNumber(value) {
  const rounded = Math.round((Number(value) + Number.EPSILON) * 1000000) / 1000000;
  return `${trimZeros(rounded)}%`;
}

function normalizeTaxRate(value) {
  const text = String(value || '').trim().replace(/％/g, '%');
  const match = text.match(/^(\d+(?:\.\d+)?)\s*%$/);
  if (match) return formatRateNumber(Number(match[1]));
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const number = Number(text);
    return formatRateNumber(number > 0 && number < 1 ? number * 100 : number);
  }
  return '';
}

function isTaxRateRange(value) {
  const text = String(value || '').trim();
  return /%/.test(text) && /[-–—~至到]/.test(text);
}

function parseTaxRate(value) {
  const raw = String(value || '').trim();
  const normalized = normalizeTaxRate(raw);
  if (!normalized) {
    return {
      raw,
      normalized: '',
      decimal: 0,
      valid: false,
      message: isTaxRateRange(raw) ? '税率必须选择单一档位，不能填写范围' : '税率格式不正确'
    };
  }
  return {
    raw,
    normalized,
    decimal: Number(normalized.replace('%', '')) / 100,
    valid: SUPPORTED_TAX_RATES.has(normalized),
    message: SUPPORTED_TAX_RATES.has(normalized) ? '' : '税率不在通用允许范围内'
  };
}

function normalizeTaxRates(values) {
  return (values || []).map(normalizeTaxRate).filter(Boolean);
}

function isSupportedTaxRate(value) {
  return SUPPORTED_TAX_RATES.has(normalizeTaxRate(value));
}

module.exports = {
  SUPPORTED_TAX_RATE_LIST,
  SUPPORTED_TAX_RATES,
  isSupportedTaxRate,
  normalizeTaxRate,
  normalizeTaxRates,
  parseTaxRate
};
