const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { defaultComplianceCatalog } = require('../../utils/compliance-rules');

const root = path.join(__dirname, '..', '..');
const serverRoot = path.join(root, 'server');
const prodCheckPath = path.join(serverRoot, 'src', 'ops', 'prod-check.js');
const temporaryDirectory = path.join(os.tmpdir(), `invoice-production-readiness-${Date.now()}`);

function writeTaxCatalog(file, itemCount) {
  const items = Array.from({ length: itemCount }, (_, index) => ({
    code: String(index + 1).padStart(19, '0'),
    name: `测试税收分类-${index + 1}`
  }));
  const sourceFile = path.join(path.dirname(file), 'authorized-tax-catalog-export.csv');
  const screenshotFile = path.join(path.dirname(file), 'authorized-tax-catalog-version.png');
  const manifestFile = path.join(path.dirname(file), 'tax-classification-catalog-evidence.json');
  fs.writeFileSync(sourceFile, `authorized-export-${itemCount}`);
  fs.writeFileSync(screenshotFile, Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XvZ9AAAAAElFTkSuQmCC',
    'base64'
  ));
  const sourceSha256 = crypto.createHash('sha256').update(fs.readFileSync(sourceFile)).digest('hex');
  const catalogSha256 = crypto.createHash('sha256').update(JSON.stringify(items)).digest('hex');
  const payload = {
    metadata: {
      version: 'test-catalog',
      itemCount,
      acceptedCount: itemCount,
      rejectedCount: 0,
      duplicateCount: 0,
      sourceRowCount: itemCount,
      sourceFile: path.basename(sourceFile),
      sourceSha256,
      catalogSha256,
      sourceUrl: 'https://fgk.chinatax.gov.cn/test-catalog'
    },
    items
  };
  const catalogContent = JSON.stringify(payload);
  fs.writeFileSync(file, catalogContent);
  fs.writeFileSync(manifestFile, JSON.stringify({
    manifestVersion: 1,
    catalogVersion: payload.metadata.version,
    sourceUrl: payload.metadata.sourceUrl,
    exportedAt: new Date(Date.now() - 60_000).toISOString(),
    operator: '测试税务经办人',
    sourceSha256,
    catalogSha256,
    files: {
      source: { path: path.basename(sourceFile), sha256: sourceSha256 },
      versionScreenshot: {
        path: path.basename(screenshotFile),
        sha256: crypto.createHash('sha256').update(fs.readFileSync(screenshotFile)).digest('hex')
      },
      catalog: {
        path: path.basename(file),
        sha256: crypto.createHash('sha256').update(catalogContent).digest('hex')
      }
    }
  }));
  return manifestFile;
}

function runNode(script, env = {}, args = []) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: serverRoot,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      ...env
    }
  });
}

function runTaxPolicyBaselineCheck(name, mutateCatalog = () => {}) {
  const catalog = defaultComplianceCatalog();
  mutateCatalog(catalog);
  const dataFile = path.join(temporaryDirectory, `policy-${name}.json`);
  fs.writeFileSync(dataFile, JSON.stringify({
    complianceRules: { default: catalog }
  }));
  const result = runNode(prodCheckPath, {
    PRODUCT_MODE: 'sample_only',
    PAYMENT_MODE: 'disabled',
    STORAGE_BACKEND: 'json',
    DATA_FILE: dataFile,
    FILE_STORAGE_PROVIDER: 'local',
    LOCAL_STORAGE_DIR: path.join(temporaryDirectory, `policy-${name}-objects`)
  }, ['sample_only']);
  assert.ok(result.stdout, result.stderr);
  const report = JSON.parse(result.stdout);
  return report.checks.find((check) => check.name === 'tax_policy_baseline');
}

async function withRedisStub(handler) {
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (text.includes('PING')) socket.write('+PONG\r\n');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    return await handler(server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function run() {
  fs.mkdirSync(temporaryDirectory, { recursive: true });
  const {
    deployCheckPhase,
    inspectPublishedHealth,
    readinessProfileForProductMode
  } = require('../src/ops/deploy-check');
  assert.equal(readinessProfileForProductMode('sample_only'), 'sample_only');
  assert.equal(readinessProfileForProductMode('full'), 'final');
  assert.throws(() => readinessProfileForProductMode(''), (error) => error.code === 'PRODUCT_MODE_REQUIRED');
  assert.equal(deployCheckPhase('prepublish'), 'prepublish');
  assert.equal(deployCheckPhase(''), 'published');
  assert.throws(() => deployCheckPhase('skip'), (error) => error.code === 'DEPLOY_CHECK_PHASE_INVALID');
  const publishedHealth = inspectPublishedHealth({
    responseOk: true,
    status: 200,
    body: {
      ok: true,
      probe: 'readiness',
      modes: { product: 'sample_only' }
    },
    productMode: 'sample_only'
  });
  assert.equal(publishedHealth.ok, true);
  assert.equal(inspectPublishedHealth({
    responseOk: true,
    status: 200,
    body: { ok: true, probe: 'readiness', modes: { product: 'full' } },
    productMode: 'sample_only'
  }).code, 'PUBLIC_PRODUCT_MODE_MISMATCH');
  assert.equal(inspectPublishedHealth({
    responseOk: false,
    status: 503,
    body: { ok: false, probe: 'readiness', modes: { product: 'sample_only' } },
    productMode: 'sample_only'
  }).code, 'PUBLIC_READINESS_FAILED');
  const releaseWorkflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'release-sample-only.yml'), 'utf8');
  assert.match(releaseWorkflow, /\.deployment\.imageDigest == \$digest/);
  assert.match(releaseWorkflow, /node deploy\/cloudbase-release\/index\.js verify/);
  assert.match(releaseWorkflow, /CANDIDATE_ORIGIN'\]\.rstrip\('\/'\) \+ '\/health'/);
  assert.match(releaseWorkflow, /CLOUDBASE_CANDIDATE_ORIGIN_TEMPLATE/);
  assert.match(releaseWorkflow, /CLOUDBASE_CANDIDATE_HOST_SUFFIX/);
  assert.match(releaseWorkflow, /\.candidateOrigin == \$origin/);
  assert.doesNotMatch(releaseWorkflow, /candidate_ready_url|CANDIDATE_READY_URL/);
  assert.doesNotMatch(releaseWorkflow, /PLATFORM_RELEASE_PASSWORD/);
  assert.match(releaseWorkflow, /RELEASE_SMOKE_MASTER_KEY/);
  assert.match(releaseWorkflow, /release-smoke-credential\.json/);
  assert.match(releaseWorkflow, /index\.js verify-rollback/);
  assert.match(releaseWorkflow, /previous stable image owns 100% traffic/);
  assert.doesNotMatch(releaseWorkflow, /node src\/ops\/assert-empty-production\.js/);
  assert.match(releaseWorkflow, /smoke-admin-cookie-csrf\.js|smoke:admin-gateway/);
  assert.match(releaseWorkflow, /candidate-gateway-smoke\.json/);
  assert.match(releaseWorkflow, /promoted-gateway-smoke\.json/);
  assert.match(releaseWorkflow, /npm run launch-approvals:verify-pdfs/);
  assert.doesNotMatch(releaseWorkflow, /npm run approvals:verify(?:\s|$)/);
  assert.match(releaseWorkflow, /WECHAT_PRODUCTION_EVIDENCE_SHA256/);
  assert.match(releaseWorkflow, /wechat-production-config\.json/);
  assert.match(releaseWorkflow, /wechat:evidence:verify/);
  assert.match(releaseWorkflow, /group: production-sample-only-data-plane/);
  assert.match(releaseWorkflow, /environment: production-sample-only-promotion/);
  assert.doesNotMatch(releaseWorkflow, /inputs\.promote/);
  const bootstrapWorkflow = fs.readFileSync(path.join(root, '.github', 'workflows', 'bootstrap-sample-only-production.yml'), 'utf8');
  assert.match(bootstrapWorkflow, /node src\/ops\/assert-empty-production\.js/);
  assert.match(bootstrapWorkflow, /ADMIN_ROLE=platform_release_manager/);
  assert.match(bootstrapWorkflow, /ADMIN_ROLE=platform_onboarding_reviewer/);
  assert.match(bootstrapWorkflow, /group: production-sample-only-data-plane/);
  assert.match(bootstrapWorkflow, /SAMPLE_ONLY_POSTGRES_CA_SHA256/);

  const productionCompose = fs.readFileSync(path.join(root, 'docker-compose.production.yml'), 'utf8');
  const deploymentOps = fs.readFileSync(path.join(root, 'deploy', 'ops.sh'), 'utf8');
  const releaseScript = fs.readFileSync(path.join(root, 'deploy', 'release-sample-only.sh'), 'utf8');
  assert.equal(/^\s*build:/m.test(productionCompose), false);
  assert.equal(productionCompose.includes('latest'), false);
  assert.match(productionCompose, /@\$\{APP_IMAGE_DIGEST:/);
  assert.match(productionCompose, /@\$\{CADDY_IMAGE_DIGEST:/);
  assert.match(productionCompose, /@\$\{CLAMAV_IMAGE_DIGEST:/);
  assert.match(productionCompose, /caddy:[\s\S]*profiles:\s*\["public"\]/);
  assert.equal(deploymentOps.includes('latest'), false);
  assert.match(deploymentOps, /@\$\{APP_IMAGE_DIGEST\}/);
  assert.ok(releaseScript.indexOf('stop caddy') < releaseScript.indexOf('prod:check:sample-only'));
  assert.ok(releaseScript.indexOf('prod:check:sample-only') < releaseScript.indexOf('up -d --no-build caddy'));
  assert.match(releaseScript, /DEPLOY_CHECK_PHASE=prepublish/);

  const {
    inspectAutomationResidue,
    inspectPlatformAccountProvisioning
  } = require('../src/production-readiness-service');
  const platformAccounts = inspectPlatformAccountProvisioning({
    tenantMembers: [
      { id: 'release-member', tenantId: 'platform', accountId: 'release-account', status: 'active', passwordHash: 'scrypt:salt:hash' },
      { id: 'review-member', tenantId: 'platform', accountId: 'review-account', status: 'active', passwordHash: 'scrypt:salt:hash' }
    ],
    memberRoles: [
      { tenantId: 'platform', memberId: 'release-member', roleId: 'platform:platform_release_manager' },
      { tenantId: 'platform', memberId: 'review-member', roleId: 'platform:platform_onboarding_reviewer' }
    ]
  });
  assert.equal(platformAccounts.ok, true);
  assert.equal(inspectPlatformAccountProvisioning({
    tenantMembers: [{ id: 'shared', tenantId: 'platform', accountId: 'shared-account', status: 'active', passwordHash: 'scrypt:salt:hash' }],
    memberRoles: [
      { tenantId: 'platform', memberId: 'shared', roleId: 'platform:platform_release_manager' },
      { tenantId: 'platform', memberId: 'shared', roleId: 'platform:platform_onboarding_reviewer' }
    ]
  }).ok, false);
  const residue = inspectAutomationResidue({
    sellerProfiles: {
      one: { taxPortalLogin: { account: 'masked-user', passwordEnvKey: 'TENANT_TAX_PASSWORD' } }
    },
    taxTerminals: [{ id: 'unbound-online', status: 'busy' }],
    vmPool: [{ id: 'vm-active', status: 'idle' }, { id: 'vm-stopped', status: 'stopped' }]
  }, {
    TAX_LOGIN_PASSWORD: 'must-never-be-returned',
    TAX_PORTAL_USERNAME: 'masked-user'
  });
  assert.deepEqual(residue.configuredTaxEnvironmentKeys.sort(), ['TAX_LOGIN_PASSWORD', 'TAX_PORTAL_USERNAME']);
  assert.deepEqual(residue.passwordEnvKeys, ['TENANT_TAX_PASSWORD']);
  assert.equal(residue.portalCredentialCount, 1);
  assert.equal(residue.terminalCount, 1);
  assert.equal(residue.activeTerminalCount, 1);
  assert.equal(residue.vmPoolCount, 2);
  assert.equal(residue.activeVmPoolCount, 1);
  assert.equal(JSON.stringify(residue).includes('masked-user'), false);
  assert.equal(JSON.stringify(residue).includes('must-never-be-returned'), false);

  const local = runNode(prodCheckPath, {
    STORAGE_BACKEND: 'sqlite',
    FILE_STORAGE_PROVIDER: 'local',
    SQLITE_DB_FILE: path.join(temporaryDirectory, 'readiness-local.sqlite'),
    LOCAL_STORAGE_DIR: path.join(temporaryDirectory, 'readiness-objects')
  });
  assert.equal(local.status, 1, local.stderr);
  const localReport = JSON.parse(local.stdout);
  assert.equal(localReport.ok, false);
  assert.equal(localReport.productionReady, false);
  assert.ok(localReport.checks.some((check) => check.name === 'real_blue_evidence'));
  assert.ok(localReport.checks.some((check) => check.name === 'real_red_evidence'));
  assert.ok(localReport.checks.some((check) => check.name === 'automation_stage_a'));
  assert.equal(localReport.checks.find((check) => check.name === 'tax_classification_catalog').status, 'fail');
  assert.equal(localReport.checks.find((check) => check.name === 'official_sample_coordinates').status, 'fail');
  assert.equal(localReport.checks.find((check) => check.name === 'tax_secret_kms').status, 'fail');
  assert.equal(localReport.checks.find((check) => check.name === 'launch_approvals').status, 'fail');
  assert.equal(localReport.checks.find((check) => check.name === 'wechat_production').status, 'fail');
  assert.equal(localReport.checks.find((check) => check.name === 'legal_documents').status, 'fail');
  assert.ok(localReport.errors.some((message) => message.includes('official_sample_coordinates')));

  assert.equal(runTaxPolicyBaselineCheck('valid').status, 'pass');
  assert.equal(runTaxPolicyBaselineCheck('missing', (catalog) => {
    catalog.taxPolicyRules = catalog.taxPolicyRules
      .filter((rule) => rule.id !== 'small-scale-real-estate-lease-2026');
  }).status, 'fail');
  assert.equal(runTaxPolicyBaselineCheck('old-version', (catalog) => {
    catalog.taxPolicyRules.find((rule) => rule.id === 'small-scale-real-estate-lease-2026').version = 'cn-vat-2026-01';
  }).status, 'fail');
  assert.equal(runTaxPolicyBaselineCheck('wrong-rates', (catalog) => {
    const rule = catalog.taxPolicyRules.find((item) => item.id === 'small-scale-real-estate-lease-2026');
    rule.defaultTaxRate = '5%';
    rule.allowedTaxRates = ['3%', '5%', '1.5%'];
  }).status, 'fail');
  assert.equal(runTaxPolicyBaselineCheck('premature-verified', (catalog) => {
    catalog.taxPolicyRules.find((rule) => rule.id === 'small-scale-real-estate-lease-2026').verificationStatus = 'verified';
  }).status, 'fail');

  const catalogFile = path.join(temporaryDirectory, 'tax-catalog.json');
  writeTaxCatalog(catalogFile, 1000);
  const thousandCatalog = JSON.parse(runNode(prodCheckPath, {
    STORAGE_BACKEND: 'sqlite',
    FILE_STORAGE_PROVIDER: 'local',
    SQLITE_DB_FILE: path.join(temporaryDirectory, 'readiness-catalog-1000.sqlite'),
    LOCAL_STORAGE_DIR: path.join(temporaryDirectory, 'readiness-catalog-1000-objects'),
    TAX_CLASSIFICATION_CATALOG_FILE: catalogFile
  }).stdout);
  assert.equal(thousandCatalog.checks.find((check) => check.name === 'tax_classification_catalog').status, 'fail');

  const catalogEvidenceFile = writeTaxCatalog(catalogFile, 1001);
  fs.rmSync(catalogEvidenceFile, { force: true });
  const missingCatalogEvidence = JSON.parse(runNode(prodCheckPath, {
    STORAGE_BACKEND: 'sqlite',
    FILE_STORAGE_PROVIDER: 'local',
    SQLITE_DB_FILE: path.join(temporaryDirectory, 'readiness-catalog-missing-evidence.sqlite'),
    LOCAL_STORAGE_DIR: path.join(temporaryDirectory, 'readiness-catalog-missing-evidence-objects'),
    TAX_CLASSIFICATION_CATALOG_FILE: catalogFile
  }).stdout);
  assert.equal(missingCatalogEvidence.checks.find((check) => check.name === 'tax_classification_catalog').status, 'fail');
  writeTaxCatalog(catalogFile, 1001);
  const thousandOneCatalog = JSON.parse(runNode(prodCheckPath, {
    STORAGE_BACKEND: 'sqlite',
    FILE_STORAGE_PROVIDER: 'local',
    SQLITE_DB_FILE: path.join(temporaryDirectory, 'readiness-catalog-1001.sqlite'),
    LOCAL_STORAGE_DIR: path.join(temporaryDirectory, 'readiness-catalog-1001-objects'),
    TAX_CLASSIFICATION_CATALOG_FILE: catalogFile
  }).stdout);
  assert.equal(thousandOneCatalog.checks.find((check) => check.name === 'tax_classification_catalog').status, 'pass');

  const infrastructure = runNode(prodCheckPath, {
    STORAGE_BACKEND: 'sqlite',
    FILE_STORAGE_PROVIDER: 'local',
    SQLITE_DB_FILE: path.join(temporaryDirectory, 'readiness-infrastructure.sqlite'),
    LOCAL_STORAGE_DIR: path.join(temporaryDirectory, 'readiness-infrastructure-objects')
  }, ['infrastructure']);
  const infrastructureReport = JSON.parse(infrastructure.stdout);
  assert.equal(infrastructureReport.profile, 'infrastructure');
  assert.equal(infrastructureReport.checks.some((check) => check.name === 'real_blue_evidence'), false);
  assert.equal(infrastructureReport.checks.find((check) => check.name === 'tax_policy_conflicts').status, 'pass');

  const productionMissing = runNode(prodCheckPath, {
    NODE_ENV: 'production',
    AUTH_MODE: 'demo',
    PAYMENT_MODE: 'demo',
    ISSUER_MODE: 'mock',
    STORAGE_BACKEND: 'json',
    FILE_STORAGE_PROVIDER: 'local',
    ADMIN_KEY: 'must-not-exist'
  });
  assert.notEqual(productionMissing.status, 0);
  const productionReport = JSON.parse(productionMissing.stdout);
  assert.ok(productionReport.errors.some((message) => message.includes('runtime_config')));
  assert.ok(productionReport.errors.some((message) => message.includes('storage_backend')));
  assert.ok(productionReport.errors.some((message) => message.includes('admin_key')));

  await withRedisStub(async (port) => {
    const { checkRedis, closeRedisClients } = require('../src/redis-health');
    const redis = await checkRedis({ redisUrl: `redis://127.0.0.1:${port}` });
    assert.equal(redis.ok, true);
    await closeRedisClients();
  });

  const s3Script = path.join(serverRoot, 'src', 'ops', 'test-s3.js');
  const s3Skipped = runNode(s3Script, { FILE_STORAGE_PROVIDER: 'local' });
  assert.equal(s3Skipped.status, 0);
  assert.equal(JSON.parse(s3Skipped.stdout).skipped, true);

  const postgresScript = path.join(serverRoot, 'src', 'ops', 'test-postgres.js');
  const postgresSkipped = runNode(postgresScript, { STORAGE_BACKEND: 'sqlite' });
  assert.equal(postgresSkipped.status, 0);
  assert.equal(JSON.parse(postgresSkipped.stdout).skipped, true);

  const logger = require('../src/structured-logger');
  const redacted = logger.redact({
    QCC_SECRET_KEY: 'abcdef123456',
    bankAccount: '32050123456789001234',
    normal: 'ok'
  });
  assert.equal(redacted.normal, 'ok');
  assert.notEqual(redacted.QCC_SECRET_KEY, 'abcdef123456');
  assert.notEqual(redacted.bankAccount, '32050123456789001234');

  const originalNodeEnv = process.env.NODE_ENV;
  process.env.TAX_PORTAL_SECRET_PROVIDER = 'local';
  process.env.TAX_PORTAL_SECRET_KEY = Buffer.alloc(32, 4).toString('base64');
  const { encryptPassword, decryptPassword } = require('../src/tax-portal-secret-service');
  const localCipher = encryptPassword('local-test-secret');
  assert.equal(decryptPassword(localCipher), 'local-test-secret');
  process.env.NODE_ENV = 'production';
  assert.throws(() => decryptPassword(localCipher), (error) => error.code === 'TAX_PORTAL_KMS_ADAPTER_REQUIRED');
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
  delete process.env.TAX_PORTAL_SECRET_PROVIDER;
  delete process.env.TAX_PORTAL_SECRET_KEY;

  [
    'src/ops/prod-check.js',
    'src/ops/test-postgres.js',
    'src/ops/test-s3.js',
    'src/ops/test-redis.js'
  ].forEach((relativePath) => {
    assert.equal(fs.existsSync(path.join(serverRoot, relativePath)), true);
  });

  console.log('生产化基础设施检查测试通过：readiness、Redis、脚本跳过逻辑和日志脱敏均正常。');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
