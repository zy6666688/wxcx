const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public', 'issuer.html'), 'utf8');
const apiSource = fs.readFileSync(path.join(root, 'issuer-ui', 'src', 'api.js'), 'utf8');
const issuerFormatSource = fs.readFileSync(path.join(root, 'issuer-ui', 'src', 'issuer-format.js'), 'utf8');
const mainSource = fs.readFileSync(path.join(root, 'issuer-ui', 'src', 'main.jsx'), 'utf8');
const productModeSource = fs.readFileSync(path.join(root, 'issuer-ui', 'src', 'product-mode.js'), 'utf8');
const governanceSource = fs.readFileSync(path.join(root, 'issuer-ui', 'src', 'governance-center.jsx'), 'utf8');
const workbenchBarrelSource = fs.readFileSync(path.join(root, 'issuer-ui', 'src', 'workbench-modules.jsx'), 'utf8');
const requestWorkbenchSource = fs.readFileSync(path.join(root, 'issuer-ui', 'src', 'request-workbench.jsx'), 'utf8');
const stylesSource = fs.readFileSync(path.join(root, 'issuer-ui', 'src', 'styles.css'), 'utf8');
const tenantOpsSource = fs.readFileSync(path.join(root, 'issuer-ui', 'src', 'tenant-ops.jsx'), 'utf8');
const inventoryCenterSource = fs.readFileSync(path.join(root, 'issuer-ui', 'src', 'inventory-center.jsx'), 'utf8');
const automationCenterSource = fs.readFileSync(path.join(root, 'issuer-ui', 'src', 'automation-center.jsx'), 'utf8');
const workbenchSource = [requestWorkbenchSource, tenantOpsSource, inventoryCenterSource, automationCenterSource].join('\n');
const supportSource = fs.readFileSync(path.join(root, 'issuer-ui', 'src', 'support-modules.jsx'), 'utf8');

assert.match(mainSource, /can\('compliance\.reference\.view'\)\s*\?\s*\{\s*key:\s*'rules'/);
assert.doesNotMatch(mainSource, /can\('menu\.manage'\)\s*\?\s*\{\s*key:\s*'rules'/);

[
  'renderAutomationQueue',
  'renderAutomationJobs',
  'controlAutomationJob',
  'switchAutomationVm',
  'showAutomationEvidence',
  'moveAutomationQueueJob',
  'pauseAutomationQueueJob',
  'resumeAutomationQueueJob',
  'assignAutomationQueueVm',
  'markAutomationManualFromQueue',
  'loadVmPool',
  'provisionVmPool',
  'startVm',
  'resetVm',
  'loadAutomationPreflight',
  'markIssued',
  'markIssueFailed',
  'rejectRequest',
  'resolveExceptionTask'
].forEach((name) => {
  assert.equal(new RegExp(`function\\s+${name}\\s*\\(`).test(html), false, `${name} still inline in issuer.html`);
});

assert.match(requestWorkbenchSource, /import\s*\{[\s\S]*\bList\b[\s\S]*\}\s*from\s*['"]\.\/ui\.jsx['"]/);
[
  'request-workbench.jsx',
  'tenant-ops.jsx',
  'inventory-center.jsx',
  'automation-center.jsx'
].forEach((filename) => assert.equal(workbenchBarrelSource.includes(filename), true, `${filename} must stay exported by the compatibility barrel`));
[
  'Manual Control Center',
  '准备 VM',
  'VM 自动化开票',
  'VM 池',
  '自动化集中入口',
  '复制自动化指令',
  '复制 scene',
  '通用码 scene',
  '字段快照',
  '字段证据',
  '执行代理',
  'ruleVersion'
].forEach((text) => assert.equal(workbenchSource.includes(text), false, `${text} should not be visible in the React console`));

assert.match(workbenchSource, /\/issuer\/api\/automation-runtime/);
assert.match(workbenchSource, /resolve_unknown_result/);
assert.match(workbenchSource, /confirmation-sheet/);
assert.match(workbenchSource, /vm-agents\/\$\{encodeURIComponent\(agent\.id\)\}\/credential/);
assert.equal(workbenchSource.includes('window.prompt'), false, 'high-risk React actions must not use browser prompts');
[
  '较昨日',
  '登录终端',
  '会话有效',
  '申请时间',
  '购方类型',
  '金额范围',
  '剩余处理时限',
  '批量入队'
].forEach((text) => {
  assert.equal(workbenchSource.includes(text), false, `${text} should not be visible in the React console`);
});

[
  'ADMIN_KEY',
  'HTML 文件',
  '后台账号',
  '后台密码',
  '本地调试'
].forEach((text) => {
  assert.equal(mainSource.includes(text), false, `${text} should not be visible on the React login screen`);
});

assert.equal(apiSource.includes('ADMIN_KEY'), false, 'ADMIN_KEY should not be visible in React session copy');
assert.match(mainSource, /platform_release_manager/);
assert.match(mainSource, /生产治理/);
assert.match(mainSource, /套餐与授权/);
assert.match(mainSource, /if \(!hasAuth \|\| !canViewRequests\) return/);
assert.match(productModeSource, /health\?\.modes\?\.product === 'full' \? 'full' : SAMPLE_ONLY_MODE/);
assert.match(productModeSource, /SAMPLE_ONLY_BLOCKED_MODULES/);
assert.match(productModeSource, /function sampleRequestStatusInfo/);
assert.match(mainSource, /setProductMode\(productModeFromHealth\(health\)\)/);
assert.match(mainSource, /sampleOnly && SAMPLE_ONLY_BLOCKED_MODULES\.has\(props\.moduleKey\)/);
assert.match(mainSource, /!sampleOnly && can\('payment\.manage'\)/);
assert.match(mainSource, /platform_onboarding_reviewer/);
assert.match(requestWorkbenchSource, /主体未核验 · 样票 · 非正式发票 · 不可查验/);
assert.equal(requestWorkbenchSource.includes('FIXED_SAMPLE_FIELDS'), false, 'issuer UI must not keep a second hardcoded sample field map');
assert.equal(requestWorkbenchSource.includes('SAMPLE_TEMPLATE_IMAGES'), false, 'issuer UI must not keep a second hardcoded sample image map');
assert.equal(requestWorkbenchSource.includes('SPECIAL_SAMPLE_FIELDS'), false, 'issuer UI must not keep hardcoded special-ticket coordinates');
assert.equal(requestWorkbenchSource.includes('getSampleTemplateKey'), false, 'issuer UI must not infer a template independently');
assert.match(requestWorkbenchSource, /template\?\.coordinateUnit === 'mm'/);
assert.match(requestWorkbenchSource, /fields\.filter\(\(field\) => field\.fieldPath !== 'form\.invoiceName'\)/);
assert.match(stylesSource, /container-type:\s*inline-size/);
assert.match(stylesSource, /font-size:\s*clamp\(6px, 1\.3cqw, 11px\)/);
assert.match(requestWorkbenchSource, /样票模板快照缺失或坐标单位无效/);
assert.match(requestWorkbenchSource, /!sampleOnly && redLifecycle/);
assert.match(requestWorkbenchSource, /!sampleOnly && \(status === 'ready_to_issue' \|\| automationJob\)/);
assert.match(requestWorkbenchSource, /!sampleOnly \? <Card size="small" title="正式发票回传">/);
assert.match(supportSource, /seller-profile-change-requests\/\$\{encodeURIComponent\(item\.id\)\}\/\$\{command\}/);
assert.match(governanceSource, /profile=\$\{sampleOnly \? 'sample_only' : 'final'\}/);
assert.match(governanceSource, /自动执行、终端、税控和正式文件相关能力不在样票版开放范围内/);
[
  '上线门禁',
  '能力发布',
  '运行证据',
  '暂无已观察能力',
  '暂无运行证据报告',
  '生产治理加载失败',
  '套餐与授权加载失败'
].forEach((text) => assert.equal(governanceSource.includes(text), true, `${text} must be covered by governance UI states`));
[
  '/admin/api/ops/backup-runs',
  '/admin/api/ops/restore-drills',
  '标记备份成功',
  '标记恢复成功',
  '手工放行'
].forEach((snippet) => assert.equal(governanceSource.includes(snippet), false, `${snippet} must not become a browser governance action`));
assert.match(mainSource, /seller-profile-change-requests\?status=pending/);
assert.match(mainSource, /身份变更/);
assert.equal(supportSource.includes("{ title: '类别', dataIndex: 'category' }"), false, 'rule category key should not be shown');
assert.equal(supportSource.includes("{ title: '级别'"), false, 'rule severity key should not be shown as level');
assert.equal(supportSource.includes("(row.fieldKeys || []).join"), false, 'raw field keys should not be shown');
assert.match(issuerFormatSource, /displayBusinessText/);
assert.match(workbenchSource, /displayBusinessText\(seller\.companyName\)/);
assert.match(workbenchSource, /displayBusinessText\(\[seller\.address/);
assert.match(workbenchSource, /displayBusinessText\(row\.name\)/);
assert.match(workbenchSource, /displayCustomerName\(row\.companyName\)/);
const inventorySource = inventoryCenterSource;
assert.equal(inventorySource.includes("{ title: '状态', dataIndex: 'status' }"), false, 'raw inventory status should not be shown');
assert.equal(inventorySource.includes("{ title: '操作人', dataIndex: 'operator' }"), false, 'raw inventory operator should not be shown');
assert.equal(inventorySource.includes("{ title: '说明', dataIndex: 'reason' }"), false, 'raw inventory reason should not be shown');

[
  "tenantId === 'default'",
  "item.buyer?.companyName || '-'"
].forEach((snippet) => {
  assert.equal(mainSource.includes(snippet), false, `${snippet} should not be shown directly on the React console`);
});

[
  '码牌 scene',
  "selectedRequest.sourceScene || '-'",
  "dataIndex: 'fieldKey'",
  "dataIndex: 'source'",
  "dataIndex: 'buyerCompanyName'",
  "dataIndex: 'preferredAgentId'",
  "dataIndex: 'agentId'",
  "dataIndex: 'currentJobId'",
  "dataIndex: 'lastSeenAt'",
  "verdict.ruleVersion || '-'",
  "verdict.sourceIds",
  "JSON.stringify(data.results",
  "buyer.companyName || '-'",
  "seller.companyName || '-'",
  "automationPayload.seller?.companyName || '-'",
  "selectedRequest.invoiceType || '-'",
  "{ title: '客户', dataIndex: 'companyName' }",
  "{ title: '项目', dataIndex: 'name' }",
  "{ title: '规格', dataIndex: 'specification' }",
  "{ title: '单位', dataIndex: 'unit' }"
].forEach((snippet) => {
  assert.equal(workbenchSource.includes(snippet), false, `${snippet} should not be shown directly on the React workbench`);
});

[
  "{ title: '类型', dataIndex: 'type' }",
  "{ title: '代码', dataIndex: 'code' }",
  "{ title: '申请', dataIndex: 'invoiceRequestId' }",
  "{ title: '状态', dataIndex: 'status' }",
  "{ title: '操作人', dataIndex: 'operator' }",
  "{ title: '说明', dataIndex: 'reason' }",
  "JSON.stringify(item)"
].forEach((snippet) => {
  assert.equal(supportSource.includes(snippet), false, `${snippet} should not be shown directly on support modules`);
});

[
  '自动化队列',
  '自动化体检',
  '自动化字段',
  '字段快照',
  '字段证据',
  '执行证据',
  '修订 JSON',
  '执行代理'
].forEach((text) => {
  assert.equal(workbenchSource.includes(text), false, `${text} should not be visible in the React workbench`);
});

console.log('control-center-console.test.js passed');
