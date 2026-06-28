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
    assert.match(
      content,
      pattern,
      `${file} 缺少成熟化要求：${pattern}`
    );
  });
}

assertContains('README.md', [
  /当前代码已补齐成熟化接口骨架/,
  /正式开票任务接口/,
  /异常任务/,
  /生产环境禁止继续使用/,
  /npm run smoke/
]);

assertContains('server/src/server.js', [
  /\/admin\/api\/system\/storage-health/,
  /\/admin\/api\/system\/data-integrity/,
  /\/admin\/auth\/login/
]);

assertContains('server/src/routes/client-routes.js', [
  /supplement/,
  /resubmit/
]);

assertContains('server/src/routes/issuer-request-routes.js', [
  /issue-jobs/,
  /\/issuer\/api\/exception-tasks/
]);

assertContains('server/package.json', [
  /"smoke": "node test\/smoke\.test\.js"/,
  /db:import-app-state/,
  /db:verify/,
  /normalized-store\.test\.js/,
  /mature-foundation\.test\.js/,
  /integration\.test\.js/
]);

assertContains('server/src/db/normalized-store-schema.js', [
  /invoice_requests/,
  /invoice_request_items/,
  /invoice_request_checks/,
  /client_messages/,
  /payment_orders/
]);

console.log('成熟化路线检查通过：README、接口入口和测试入口均已覆盖当前路线。');
