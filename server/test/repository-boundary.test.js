const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const coreServiceFiles = [
  'src/invoice-request-service.js',
  'src/attachment-service.js',
  'src/invoice-job-service.js',
  'src/payment-service.js',
  'src/rbac-service.js',
  'src/tenant-ops-service.js'
];

async function run() {
  const violations = [];
  for (const relativePath of coreServiceFiles) {
    const absolutePath = path.join(root, relativePath);
    const source = await fs.readFile(absolutePath, 'utf8');
    if (/require\(['"]\.\/store['"]\)|require\(['"]\.\.\/store['"]\)/.test(source)) {
      violations.push(`${relativePath}: direct store import`);
    }
    if (/\breadStore\b|\bupdateStore\b/.test(source)) {
      violations.push(`${relativePath}: readStore/updateStore identifier`);
    }
  }
  const serverSource = await fs.readFile(path.join(root, 'src/server.js'), 'utf8');
  assert.match(serverSource, /handleAutomationRoute/);
  assert.match(serverSource, /handleClientRoute/);
  assert.match(serverSource, /handleIssuerRequestRoute/);
  assert.match(serverSource, /handleKnowledgeRoute/);
  assert.doesNotMatch(serverSource, /require\(['"]\.\/automation-job-service['"]\)/);
  assert.doesNotMatch(serverSource, /require\(['"]\.\/batch-service['"]\)/);
  assert.doesNotMatch(serverSource, /require\(['"]\.\/invoice-job-service['"]\)/);
  assert.doesNotMatch(serverSource, /require\(['"]\.\/invoice-request-service['"]\)/);
  assert.doesNotMatch(serverSource, /require\(['"]\.\/payment-service['"]\)/);
  assert.doesNotMatch(serverSource, /require\(['"]\.\/tax-mapping-service['"]\)/);
  assert.deepEqual(violations, []);
  console.log('Repository 边界测试通过：核心高写入服务未直接依赖 readStore/updateStore。');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
