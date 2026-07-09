const assert = require('node:assert/strict');
const {
  identifyInvoiceType,
  parseInvoiceFields
} = require('../../services/invoice-ocr-parser');

function block(text, x, y) {
  return { text, pos: { left_top: { x, y } } };
}

const full = parseInvoiceFields([
  block('电子发票（普通发票）', 120, 80),
  block('购买方名称：苏州星河企业管理有限公司', 80, 210),
  block('购买方纳税人识别号：91320594MA21QC0001', 80, 250),
  block('现代服务*服务费', 100, 560),
  block('1', 460, 560),
  block('1000.00', 650, 560),
  block('6%', 750, 560),
  block('56.60', 830, 560),
  block('价税合计 ¥1,056.60', 620, 810)
]);

assert.equal(full.success, true);
assert.equal(full.confidence, 'high');
assert.equal(full.invoiceType, '数电票（普通）');
assert.equal(full.buyer.companyName, '苏州星河企业管理有限公司');
assert.equal(full.buyer.taxNumber, '91320594MA21QC0001');
assert.equal(full.items.length, 1);
assert.equal(full.items[0].name, '现代服务*服务费');
assert.equal(full.items[0].quantity, '1');
assert.equal(full.items[0].amount, '1000.00');
assert.equal(full.items[0].taxRate, '6%');
assert.equal(full.items[0].taxAmount, '56.60');
assert.equal(full.totalAmount, '1056.60');

assert.equal(identifyInvoiceType([
  block('电子发票（增值税专用发票）', 120, 80)
]), '数电票（专用）');

const low = parseInvoiceFields([
  block('电子发票（普通发票）', 120, 80)
]);
assert.equal(low.success, false);
assert.equal(low.confidence, 'low');
assert.equal(low.invoiceType, '数电票（普通）');

assert.deepEqual(parseInvoiceFields([]), {
  success: false,
  error: '未识别到文字，请确保图片清晰'
});

console.log('invoice ocr parser test passed');
