const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function assertContains(file, patterns) {
  const content = read(file);
  patterns.forEach((pattern) => {
    assert.match(content, pattern, `${file} 缺少 v0.9 要求：${pattern}`);
  });
}

[
  'README.md',
  'docs/usage/用户使用说明书.md',
  'docs/usage/完整测试体验指导.md',
  'docs/usage/全方位冒烟测试方案.md',
  'set-local-api-base-url.ps1',
  'server/.env.example'
].forEach((file) => {
  assert.equal(fs.existsSync(path.join(root, file)), true, `${file} 不存在`);
});

assertContains('README.md', [
  /v0\.9 阶段性收敛/,
  /生产化基础设施检查/,
  /客户点菜式提交/,
  /客户下载与消息通知/,
  /内部试点启动步骤/,
  /本地网络迁移/,
  /localnet:check/,
  /invoice_api_base_url/,
  /不直接连接税务局自动开票/,
  /Mock 发票号码不得当作正式票号/
]);

assertContains('server/.env.example', [
  /Local demo \/ smoke test/,
  /Pilot customer environment/,
  /Production checklist values/,
  /STRUCTURED_LOGS/,
  /HOST=0\.0\.0\.0/,
  /RUNTIME_LOCK_FILE/,
  /BACKUP_DIR/,
  /STORAGE_BACKEND=sqlite/,
  /FILE_STORAGE_PROVIDER=s3/,
  /Production must not set ADMIN_KEY/
]);

assertContains('launch-demo.ps1', [
  /Checking v0\.9 prerequisites/,
  /SQLite:/,
  /Object storage:/,
  /LAN API:/,
  /invoice_api_base_url/,
  /Admin diagnostics: account login/,
  /Production readiness:/,
  /Data integrity:/
]);

assertContains('server/package.json', [
  /prod:check/,
  /localnet:check/,
  /backup:local/,
  /test:postgres/,
  /test:s3/,
  /test:redis/
]);

assertContains('server/src/server.js', [
  /acquireRuntimeLock/,
  /config\.host/,
  /production-readiness/,
  /logRequestFinished/,
  /X-Request-Id/
]);

assertContains('server/src/runtime-lock.js', [
  /acquireRuntimeLock/,
  /RUNTIME_LOCKED/
]);

assertContains('server/src/ops/localnet-check.js', [
  /recommendedMiniProgramBaseUrl/,
  /local-network/,
  /storageHealth/,
  /dataIntegrity/
]);

assertContains('server/src/ops/backup-local.js', [
  /manifest\.json/,
  /verifyStorage/,
  /sha256/
]);

assertContains('config/api.js', [
  /DEFAULT_BASE_URL/,
  /invoice_api_base_url/
]);

assertContains('set-local-api-base-url.ps1', [
  /param\(/,
  /BaseUrl/,
  /DEFAULT_BASE_URL/
]);

assertContains('services/invoice-request-service.js', [
  /listInvoiceRequestFiles/,
  /downloadInvoiceFile/,
  /resubmitInvoiceRequest/
]);

assertContains('pages/invoice/index.js', [
  /buildQuickGuide/,
  /buildRequestTimeline/,
  /requestDetailFiles/,
  /downloadFormalInvoiceFile/,
  /\/v1\/invoice-items\/search/,
  /政策库暂不可用，提交后由会计端按政策库锁定税率/,
  /useLastMemory/,
  /maybeAutoApplyMemory/,
  /memoryAutoApplied/,
  /suggestion\.priceMode/,
  /'form\.remark': suggestion\.remark/,
  /'form\.bankName': buyer\.bankName/,
  /'form\.bankAccount': buyer\.bankAccount/
]);
assertContains('pages/invoice/invoice-page-model.js', [
  /buildQuickGuide/,
  /填购买方/,
  /核对提交/,
  /样票只用于核对，提交后由会计处理/
]);
assert.doesNotMatch(read('pages/invoice/index.js'), /require\('\.\.\/\.\.\/utils\/tax-policy'\)/, '老板端不应直接使用静态税率政策，必须走后端政策库结果');
assert.doesNotMatch(read('pages/invoice/index.js'), /chooseTaxRate|changeItemTaxRate/, '老板端单张页不应保留客户侧税率选择方法');
assert.doesNotMatch(read('pages/invoice/lazy-draft-controller.js'), /DEFAULT_TAX_RATES|defaultTaxRate/, '一句话开票回填不应在前端兜底默认税率，必须使用后端草稿锁定税率');
assert.doesNotMatch(read('pages/batch/editor-controller.js'), /changeEditorItemTaxRate|DEFAULT_EDITOR_TAX_RATES|defaultTaxRate/, '老板端批量编辑不应在前端选择或兜底税率，必须保存后由后端政策库锁定');
assert.doesNotMatch(read('utils/invoice-quality.js'), /\['1%', '3%', '6%', '9%', '13%'\]/, '质量检查不应维护独立通用税率数组');
assert.doesNotMatch(read('utils/invoice-validator.js'), /\['1%', '3%', '6%', '9%', '13%'\]/, '字段校验不应维护独立通用税率数组');

assertContains('pages/invoice/attachment-controller.js', [
  /bindUploadedAttachmentsToCurrentRequest/,
  /resubmitInvoiceRequest/,
  /supplementInvoiceRequest/
]);

assertContains('pages/invoice/message-controller.js', [
  /message\.requestId/,
  /markRead/
]);

assertContains('pages/invoice/request-timeline.js', [
  /buildRequestTimeline/,
  /requestTrustText/
]);

assertContains('pages/invoice/index.wxml', [
  /novice-guide-card/,
  /选项目/,
  /request-timeline/,
  /此文件为会计回传的正式发票文件/,
  /系统锁定税率/,
  /一键复用/,
  /bindtap="useLastMemory"/,
  /preview-zoom-stage/,
  /translate\(-50%, -50%\) scale\(\{\{previewZoomScale\}\}\)/
]);
assert.doesNotMatch(read('pages/invoice/index.wxml'), /bindchange="changeItemTaxRate"/, '老板端单张页不应提供客户侧税率选择器');
assert.doesNotMatch(read('pages/batch/index.wxml'), /bindchange="changeEditorItemTaxRate"/, '老板端批量编辑不应提供客户侧税率选择器');

assertContains('pages/invoice/index.wxss', [
  /novice-guide-card/,
  /request-next-action/,
  /timeline-item/,
  /request-file-note/,
  /preview-zoom-stage/,
  /transform-origin: center center/
]);
assertContains('pages/batch/index.wxml', [
  /preview-zoom-stage/,
  /translate\(-50%, -50%\) scale\(\{\{previewZoomScale\}\}\)/
]);
assertContains('pages/batch/index.wxss', [
  /preview-zoom-stage/,
  /transform-origin:center center/
]);

const customerInvoiceSurface = [
  read('pages/invoice/index.js'),
  read('pages/invoice/index.wxml'),
  read('pages/batch/index.wxml')
].join('\n');
assert.doesNotMatch(customerInvoiceSurface, /Demo 只演示提交|演示企业库|当前 Demo|Mock/, '客户侧不应展示 Demo/Mock 技术字样');

assertContains('server/public/issuer.html', [
  /loginAndConnect/,
  /adminToken/,
  /今日新申请/,
  /nextActionInfo/,
  /renderNextActionPanel/,
  /需要客户补资料/,
  /请先上传正式发票文件/,
  /异常任务/,
  /loadExceptionTasks/,
  /resolveExceptionTask/,
  /政策\/科目知识库/,
  /saveTaxPolicies/,
  /saveTaxMappings/,
  /tax-mapping-row/,
  /税收分类编码与会计科目映射/,
  /客户侧不能自行选择低税率/
]);
const issuerHtml = read('server/public/issuer.html');
assert.equal((issuerHtml.match(/async function saveTaxPolicies/g) || []).length, 1, '政策保存函数不应重复定义');
assert.equal((issuerHtml.match(/async function saveTaxMappings/g) || []).length, 1, '编码科目映射保存函数不应重复定义');
assert.equal((issuerHtml.match(/function renderMenu/g) || []).length, 1, '项目库渲染函数不应重复定义');
assert.equal((issuerHtml.match(/async function saveMenu/g) || []).length, 1, '项目库保存函数不应重复定义');

assertContains('server/src/invoice-request-builder.js', [
  /正式发票文件地址或上传正式发票文件/
]);

assertContains('server/public/admin.html', [
  /系统检查/,
  /成员管理/,
  /额度管理/,
  /admin\/auth\/login/
]);

console.log('v0.9 readiness 检查通过：活文档、配置模板、脚本和关键入口均已覆盖。');
