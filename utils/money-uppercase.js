const DIGITS = ['零', '壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌', '玖'];
const UNITS = ['', '拾', '佰', '仟'];
const GROUP_UNITS = ['', '万', '亿', '兆'];

function convertGroup(group) {
  let result = '';
  let zeroPending = false;
  for (let index = 0; index < 4; index += 1) {
    const divisor = 10 ** (3 - index);
    const digit = Math.floor(group / divisor) % 10;
    if (digit === 0) {
      zeroPending = result.length > 0;
    } else {
      if (zeroPending) result += DIGITS[0];
      result += DIGITS[digit] + UNITS[3 - index];
      zeroPending = false;
    }
  }
  return result;
}

function integerToChinese(integer) {
  if (integer === 0) return DIGITS[0];
  const groups = [];
  let value = integer;
  while (value > 0) {
    groups.push(value % 10000);
    value = Math.floor(value / 10000);
  }

  let result = '';
  let zeroPending = false;
  for (let groupIndex = groups.length - 1; groupIndex >= 0; groupIndex -= 1) {
    const group = groups[groupIndex];
    if (group > 0) {
      if (result && (zeroPending || group < 1000)) result += DIGITS[0];
      result += convertGroup(group) + GROUP_UNITS[groupIndex];
      zeroPending = false;
    } else if (result && groups.slice(0, groupIndex).some((item) => item > 0)) {
      zeroPending = true;
    }
  }
  return result;
}

function moneyToChinese(value) {
  const amount = Math.round(Number(value) * 100);
  if (!Number.isFinite(amount) || amount < 0) return '';
  const integer = Math.floor(amount / 100);
  const jiao = Math.floor((amount % 100) / 10);
  const fen = amount % 10;
  let result = `${integerToChinese(integer)}元`;
  if (jiao === 0 && fen === 0) return `${result}整`;
  if (jiao > 0) result += `${DIGITS[jiao]}角`;
  if (fen > 0) result += `${jiao === 0 ? DIGITS[0] : ''}${DIGITS[fen]}分`;
  return result;
}

module.exports = {
  moneyToChinese
};
