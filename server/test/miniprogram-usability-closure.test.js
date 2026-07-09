const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const displayFormat = require(path.join(root, 'utils', 'display-format'));
const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
const pages = new Set(app.pages);
const requiredExtensions = ['.js', '.wxml', '.wxss', '.json'];

for (const page of pages) {
  for (const extension of requiredExtensions) {
    assert.ok(fs.existsSync(path.join(root, `${page}${extension}`)), `${page}${extension} missing`);
  }
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.(js|wxml|json)$/.test(entry.name) ? [full] : [];
  });
}

const pageFiles = walk(path.join(root, 'pages'));
const source = pageFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
const routeRefs = new Set((source.match(/\/pages\/[a-z-]+\/index/g) || []).map((route) => route.slice(1)));
for (const route of routeRefs) {
  assert.ok(pages.has(route), `route ${route} is not declared in app.json`);
}

assert.doesNotMatch(source, /平推打印机|provider-submit|真实开票|虚拟机|VM|hero-mark|row-icon|enterprise-icon/);
assert.match(source, /手工填开样票/);
assert.match(source, /样票核对就绪/);
assert.match(source, /按订单生成锁定码/);
assert.match(source, /提交购买方资料/);
assert.doesNotMatch(source, /applyLocalDemoDraft|LOCAL_DEMO_/);
assert.match(source, /requestDetail\.samplePreview/);
assert.match(source, /销方资料/);
assert.doesNotMatch(source, /企业开票身份证/);
assert.doesNotMatch(source, /\/pages\/profile\/index|openProfile/);
assert.match(source, /申请变更企业资料/);
assert.match(source, /bindtap="startChange">申请变更<\/button>/);
assert.match(source, /风险摘要[\s\S]{0,80}bindtap="openModule"|bindtap="openModule"[\s\S]{0,80}风险摘要/);
assert.match(source, /更多功能/);
assert.match(source, /按需进入/);
assert.doesNotMatch(source, /QC-LOCAL-|localFallback|demoInvoiceRequests|本地数据：/);
assert.equal(displayFormat.displayCustomerName('Quchuang Full Link Buyer 527326 Co Ltd'), 'Quchuang Full Link Buyer 527326 Co Ltd');
assert.equal(displayFormat.displayCustomerName('Quchuang Batch Buyer 666810 Co Ltd'), 'Quchuang Batch Buyer 666810 Co Ltd');
assert.equal(displayFormat.displayCustomerName('Full Link Customer 666810 Co Ltd'), 'Full Link Customer 666810 Co Ltd');
assert.equal(displayFormat.displayCustomerName('???????20260630064256'), '???????20260630064256');
assert.equal(displayFormat.displayBusinessText('*????*?????'), '*????*?????');
assert.equal(displayFormat.displaySourceChannel('manual'), '样票填开');
assert.equal(displayFormat.displaySourceChannel('mini_program_code'), '扫码提交');
assert.equal(displayFormat.displaySourceChannel('batch'), '批量导入');
assert.doesNotMatch(source, /手工编辑/);
assert.doesNotMatch(source, /scene：/);
assert.match(source, /displayBuyerName/);
assert.doesNotMatch(source, /item\.buyerName \|\| '未填写购买方'/);

console.log('miniprogram usability closure test passed');
