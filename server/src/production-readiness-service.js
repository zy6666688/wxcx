const config = require('./config');
const { isSampleOnlyBuild } = require('./runtime-artifact-contract');
const sampleOnlyBuild = isSampleOnlyBuild();
const { validateRuntimeConfig } = require('./runtime-config');
const { getStorageHealth, verifyStorage } = require('./db/storage-admin');
const { checkRedis } = require('./redis-health');
const {
  objectStorageTargetFingerprints,
  probeObjectStorageAccess
} = require('./file-storage-service');
const { probeClamAvAccess } = require('./file-scan-service');
const { databaseFingerprint } = require('./ops/assert-empty-production');
const { readBusinessState } = require('./repositories/business-repository');
const {
  getComplianceRules,
  REQUIRED_TAX_POLICY_BASELINE_RULE_ID,
  validateTaxPolicyActivationAudit,
  validateRequiredTaxPolicyBaseline
} = require('./compliance-service');
const { getIssuerTaxPolicies } = require('./tax-mapping-service');
const {
  inspectTaxClassificationEvidence,
  loadTaxClassificationCatalog
} = require('./tax-classification-catalog');
const loadSubscriptionPlanTable = sampleOnlyBuild
  ? () => ({ available: false, plans: [] })
  : require('./subscription-billing-service').loadSubscriptionPlanTable;
const { collectOfficialCompareStatus } = require('./sample-template-service');
const getSecretProviderStatus = sampleOnlyBuild
  ? () => ({
      productionReady: false,
      provider: 'disabled',
      code: 'PRODUCT_SAMPLE_ONLY',
      message: '样票版不接收税局凭证'
    })
  : require('./tax-portal-secret-service').getSecretProviderStatus;
const { loadLegalDocuments } = require('./onboarding-service');
const { TAX_POLICY_VERSION } = require('../../utils/tax-policy-rules');
const {
  REQUIRED_TAX_POLICY_RULE_IDS,
  loadLaunchApprovals
} = require('./launch-approval-service');
const { inspectWechatProductionEvidence } = require('./wechat-production-evidence');

const TAX_CREDENTIAL_ENV_KEYS = Object.freeze([
  'TAX_LOGIN_USERNAME',
  'TAX_LOGIN_PASSWORD',
  'TAX_PORTAL_USERNAME',
  'TAX_PORTAL_PASSWORD',
  'TAX_PORTAL_SECRET_KEY'
]);
const INACTIVE_VM_STATUSES = new Set(['offline', 'stopped', 'destroyed', 'revoked', 'disabled', 'planned']);
const REQUIRED_PLATFORM_ROLES = Object.freeze(['platform_release_manager', 'platform_onboarding_reviewer']);
const runtimeDependencyProbeCache = new Map();

async function cachedRuntimeDependencyProbe(name, probe, ttlMs = 10000) {
  const now = Date.now();
  const cached = runtimeDependencyProbeCache.get(name);
  if (cached && cached.expiresAt > now) return cached.promise;
  const promise = Promise.resolve().then(probe).catch((error) => ({
    ok: false,
    code: error.code || 'RUNTIME_DEPENDENCY_PROBE_FAILED',
    message: error.message
  }));
  runtimeDependencyProbeCache.set(name, { expiresAt: now + ttlMs, promise });
  return promise;
}

function pass(name, message, detail = {}) {
  return { ...detail, name, status: 'pass', message };
}

function warn(name, message, detail = {}) {
  return { ...detail, name, status: 'warn', message };
}

function fail(name, message, detail = {}) {
  return { ...detail, name, status: 'fail', message };
}

function required(strict, name, condition, message, detail = {}) {
  if (condition) return pass(name, message, detail);
  return strict ? fail(name, message, detail) : warn(name, message, detail);
}

function isPublicHttpsUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    return url.protocol === 'https:'
      && !['localhost', '127.0.0.1', '::1'].includes(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function inspectAutomationResidue(store = {}, environment = process.env) {
  const profiles = Object.values(store.sellerProfiles || {});
  const portalCredentials = profiles.filter((profile) => {
    const login = profile.taxPortalLogin || {};
    return Boolean(login.account || login.portalUrl || login.passwordCipher || login.passwordEnvKey);
  });
  const portalBindings = profiles.filter((profile) => {
    const login = profile.taxPortalLogin || {};
    return Boolean(login.account && login.portalUrl && (login.passwordCipher || login.passwordEnvKey));
  });
  const passwordEnvKeys = Array.from(new Set(profiles
    .map((profile) => String(profile.taxPortalLogin?.passwordEnvKey || '').trim())
    .filter(Boolean)));
  const configuredTaxEnvironmentKeys = TAX_CREDENTIAL_ENV_KEYS
    .filter((key) => String(environment[key] || '').trim());

  const terminals = Array.isArray(store.taxTerminals) ? store.taxTerminals : [];
  const boundTerminals = terminals.filter((terminal) => terminal.tenantId
    && terminal.sellerTaxNumber
    && terminal.agentId);
  const activeTerminals = terminals.filter((terminal) => (
    String(terminal.status || '').trim().toLowerCase() !== 'offline'
    || Boolean(terminal.currentJobId)
  ));

  const vmPool = Array.isArray(store.vmPool) ? store.vmPool : [];
  const activeVmPool = vmPool.filter((vm) => (
    !INACTIVE_VM_STATUSES.has(String(vm.status || '').trim().toLowerCase())
    || Boolean(vm.currentJobId)
  ));

  return {
    portalCredentialCount: portalCredentials.length,
    portalBindingCount: portalBindings.length,
    passwordEnvKeys,
    configuredTaxEnvironmentKeys,
    terminalCount: terminals.length,
    boundTerminalCount: boundTerminals.length,
    activeTerminalCount: activeTerminals.length,
    vmPoolCount: vmPool.length,
    activeVmPoolCount: activeVmPool.length
  };
}

function inspectPlatformAccountProvisioning(store = {}) {
  const members = (store.tenantMembers || []).filter((item) => item.tenantId === 'platform');
  const memberIds = new Set(members.map((item) => item.id));
  const assignments = (store.memberRoles || []).filter((item) => (
    item.tenantId === 'platform' && memberIds.has(item.memberId)
  ));
  const roleAccounts = Object.fromEntries(REQUIRED_PLATFORM_ROLES.map((role) => [role, []]));
  const unexpectedAssignments = [];
  assignments.forEach((assignment) => {
    const role = String(assignment.roleId || '').replace(/^platform:/, '');
    const member = members.find((item) => item.id === assignment.memberId);
    if (!REQUIRED_PLATFORM_ROLES.includes(role)) {
      unexpectedAssignments.push({ memberId: assignment.memberId, role });
      return;
    }
    roleAccounts[role].push(member && member.accountId);
  });
  const accounts = members.map((item) => String(item.accountId || '').trim()).filter(Boolean);
  const requiredAccounts = REQUIRED_PLATFORM_ROLES.map((role) => roleAccounts[role][0]).filter(Boolean);
  const ok = members.length === 2
    && accounts.length === 2
    && new Set(accounts).size === 2
    && members.every((item) => item.status === 'active' && /^scrypt:/.test(String(item.passwordHash || '')))
    && REQUIRED_PLATFORM_ROLES.every((role) => roleAccounts[role].length === 1)
    && new Set(requiredAccounts).size === 2
    && assignments.length === 2
    && unexpectedAssignments.length === 0;
  return { ok, memberCount: members.length, accountIds: accounts, roleAccounts, unexpectedAssignments };
}

function governanceMeta(name) {
  if (['runtime_config', 'node_env', 'product_mode', 'sample_only_runtime', 'core_store_mode', 'wechat_cloudrun_runtime', 'legacy_data_file_disabled'].includes(name)) {
    return { category: '运行配置', owner: '平台工程负责人' };
  }
  if (['auth_mode', 'wechat_production', 'admin_key', 'agent_shared_token', 'tax_secret_kms'].includes(name)) {
    return { category: '身份与安全', owner: '安全负责人' };
  }
  if (['payment_mode', 'subscription_plan_table'].includes(name)) {
    return { category: '商业与支付', owner: '商业化负责人' };
  }
  if (['issuer_mode', 'agent_credentials', 'tax_portal_binding', 'tax_terminal_binding', 'vm_pool_inactive', 'automation_jobs_inactive', 'automation_policies_inactive', 'request_product_modes_frozen', 'formal_results_absent', 'automation_stage_a'].includes(name)) {
    return { category: '自动化与税务终端', owner: '自动化负责人' };
  }
  if (['legal_documents', 'wecom_owner_approval', 'tax_policy_baseline', 'tax_policy_conflicts', 'tax_classification_catalog', 'official_sample_coordinates', 'launch_approvals', 'production_data_isolation'].includes(name)) {
    return { category: '财税合规', owner: '财税产品负责人' };
  }
  if (['backup_recency', 'restore_drill_recency', 'storage_backend', 'file_storage', 'file_scan', 'storage_health', 'data_integrity', 'redis', 'cos_runtime_access', 'clamav_runtime_access'].includes(name)) {
    return { category: '数据与灾备', owner: '平台运维负责人' };
  }
  if (['real_blue_evidence', 'real_red_evidence'].includes(name)) {
    return { category: '真实签发证据', owner: '发布负责人' };
  }
  return { category: '其他门禁', owner: '发布负责人' };
}

async function capture(name, fn) {
  try {
    return await fn();
  } catch (error) {
    return {
      ok: false,
      code: error.code || 'CHECK_FAILED',
      message: error.message,
      name
    };
  }
}

function s3BucketFromUri(value) {
  const match = String(value || '').trim().match(/^s3:\/\/([^/]+)(?:\/|$)/i);
  return match ? match[1] : '';
}

function validateRpoEvidence(rpo = {}, finishedAt = '') {
  const targetMinutes = Number(rpo.targetMinutes);
  const observedLagMinutes = Number(rpo.observedLagMinutes);
  const finishedMs = Date.parse(finishedAt || '');
  const recoveryPointMs = Date.parse(rpo.recoveryPointAt || '');
  const recoveryPointPresent = Number.isFinite(recoveryPointMs);
  const timeEvidenceValid = recoveryPointPresent && (!finishedAt || (
    Number.isFinite(finishedMs)
      && recoveryPointMs <= finishedMs
      && Math.abs(((finishedMs - recoveryPointMs) / 60000) - observedLagMinutes) <= 0.01
  ));
  return {
    valid: rpo.ok === true
      && Number.isFinite(targetMinutes) && targetMinutes > 0 && targetMinutes <= 15
      && Number.isFinite(observedLagMinutes) && observedLagMinutes >= 0 && observedLagMinutes <= targetMinutes
      && String(rpo.evidenceRef || '').trim().length > 0
      && timeEvidenceValid,
    targetMinutes,
    observedLagMinutes,
    evidenceRefPresent: String(rpo.evidenceRef || '').trim().length > 0,
    timeEvidenceValid
  };
}

function validateBackupOpsReport(report = {}, settings = config) {
  const detail = report.detail || {};
  const dump = (detail.steps || []).find((step) => step.name === 'postgres_dump');
  const objects = (detail.steps || []).find((step) => step.name === 'object_mirror');
  const backupBucket = s3BucketFromUri(detail.backupUri);
  const backupStorageBucket = String(detail.backupStorage?.bucket || '').trim();
  const productionBucket = String(settings.s3Bucket || '').trim();
  const backupEndpointSecure = (() => {
    try { return new URL(String(detail.backupStorage?.endpoint || '')).protocol === 'https:'; } catch (_) { return false; }
  })();
  const rpo = validateRpoEvidence(detail.rpo, detail.finishedAt);
  const currentTarget = currentProductionTargetFingerprints(settings);
  const signedTarget = detail.productionTarget || {};
  const productionTargetMatches = currentTarget.valid === true
    && String(signedTarget.databaseFingerprint || '').toLowerCase() === String(currentTarget.databaseFingerprint || '').toLowerCase()
    && String(signedTarget.bucketFingerprint || '').toLowerCase() === String(currentTarget.bucketFingerprint || '').toLowerCase()
    && String(signedTarget.prefixFingerprint || '').toLowerCase() === String(currentTarget.prefixFingerprint || '').toLowerCase();
  const manifestSha256 = String(detail.manifestSha256 || '').toLowerCase();
  const backupObjectVersionId = String(detail.backupObjectVersionId || '').trim();
  const immutableManifestBound = /^[a-f0-9]{64}$/.test(manifestSha256)
    && backupObjectVersionId.length > 0
    && backupObjectVersionId.length <= 512
    && !/[\0\r\n]/.test(backupObjectVersionId)
    && String(detail.backupId || '').trim().length > 0
    && String(detail.manifestObjectUri || '') === `${String(detail.backupUri || '').replace(/\/+$/, '')}/manifest.json`;
  const cloudTargetDistinct = Boolean(backupBucket
    && backupStorageBucket === backupBucket
    && productionBucket
    && backupBucket !== productionBucket
    && backupEndpointSecure);
  return {
    valid: report.createdBy === 'backup-script'
      && detail.ok === true
      && /^s3:\/\//i.test(detail.backupUri || '')
      && dump?.ok === true && /^[a-f0-9]{64}$/i.test(dump.sha256 || '')
      && objects?.ok === true && /^[a-f0-9]{64}$/i.test(objects.inventorySha256 || '')
      && cloudTargetDistinct
      && productionTargetMatches
      && immutableManifestBound
      && rpo.valid,
    backupBucket,
    cloudTargetDistinct,
    productionTargetMatches,
    immutableManifestBound,
    manifestSha256,
    backupObjectVersionId,
    rpo
  };
}

function validateRestoreOpsReport(report = {}, settings = config, reports = []) {
  const detail = report.detail || {};
  const targetMinutes = Number(detail.rto?.targetMinutes);
  const observedMinutes = Number(detail.rto?.observedMinutes);
  const durationMs = Number(detail.durationMs);
  const rto = {
    valid: detail.rto?.ok === true
      && Number.isFinite(targetMinutes) && targetMinutes > 0 && targetMinutes <= 120
      && Number.isFinite(observedMinutes) && observedMinutes >= 0 && observedMinutes <= targetMinutes
      && Number.isFinite(durationMs) && durationMs >= 0
      && Math.abs((observedMinutes * 60000) - durationMs) <= 1000,
    targetMinutes,
    observedMinutes
  };
  const sourceBackupBucket = String(detail.sourceBackupBucket || s3BucketFromUri(detail.sourceBackupUri)).trim();
  const restoredObjectBucket = String(detail.restoredObjectBucket || '').trim();
  const productionBucket = String(settings.s3Bucket || '').trim();
  const secureCloudEndpoints = [detail.sourceBackupEndpoint, detail.restoredObjectEndpoint]
    .every((value) => {
      try { return new URL(String(value || '')).protocol === 'https:'; } catch (_) { return false; }
    });
  const distinctRestoredBucket = Boolean(sourceBackupBucket
    && restoredObjectBucket
    && productionBucket
    && sourceBackupBucket !== productionBucket
    && restoredObjectBucket !== productionBucket
    && restoredObjectBucket !== sourceBackupBucket);
  const sourceRpo = validateRpoEvidence(detail.sourceRpo);
  const currentTarget = currentProductionTargetFingerprints(settings);
  const sourceTarget = detail.sourceProductionTarget || {};
  const productionTargetMatches = currentTarget.valid === true
    && String(sourceTarget.databaseFingerprint || '').toLowerCase() === String(currentTarget.databaseFingerprint || '').toLowerCase()
    && String(sourceTarget.bucketFingerprint || '').toLowerCase() === String(currentTarget.bucketFingerprint || '').toLowerCase()
    && String(sourceTarget.prefixFingerprint || '').toLowerCase() === String(currentTarget.prefixFingerprint || '').toLowerCase();
  const sourceBackupReport = Array.isArray(reports) ? reports.find((item) => (
    item && item.id === detail.sourceBackupReportId
    && item.type === 'backup'
    && item.status === 'pass'
    && item.createdBy === 'backup-script'
  )) : null;
  const sourceBackupEvidence = sourceBackupReport ? validateBackupOpsReport(sourceBackupReport, settings) : null;
  const externalManifestSha256 = String(detail.externalManifestSha256 || '').toLowerCase();
  const sourceBackupManifestSha256 = String(detail.sourceBackupManifestSha256 || '').toLowerCase();
  const sourceBackupObjectVersionId = String(detail.sourceBackupObjectVersionId || '').trim();
  const recordedBackupMatches = Boolean(sourceBackupEvidence?.valid
    && String(sourceBackupReport.detail?.backupId || '') === String(detail.sourceBackupId || '')
    && String(sourceBackupReport.detail?.backupUri || '') === String(detail.sourceBackupUri || '')
    && sourceBackupEvidence.manifestSha256 === sourceBackupManifestSha256
    && sourceBackupManifestSha256 === externalManifestSha256
    && sourceBackupEvidence.backupObjectVersionId === sourceBackupObjectVersionId
    && String(sourceBackupReport.detail?.manifestObjectUri || '') === String(detail.sourceManifestObjectUri || '')
    && String((sourceBackupReport.detail?.steps || []).find((step) => step.name === 'postgres_dump')?.sha256 || '').toLowerCase()
      === String(detail.dumpSha256 || '').toLowerCase());
  return {
    valid: report.createdBy === 'restore-script'
      && detail.ok === true
      && /^s3:\/\//i.test(detail.sourceBackupUri || '')
      && sourceBackupBucket === s3BucketFromUri(detail.sourceBackupUri)
      && /^[a-f0-9]{64}$/i.test(detail.dumpSha256 || '')
      && detail.databaseReconciliation?.ok === true
      && detail.objectReconciliation?.ok === true
      && Boolean(detail.restoredDatabase && detail.restoredObjectPrefix)
      && distinctRestoredBucket
      && secureCloudEndpoints
      && productionTargetMatches
      && recordedBackupMatches
      && sourceRpo.valid
      && rto.valid,
    sourceBackupBucket,
    restoredObjectBucket,
    distinctRestoredBucket,
    secureCloudEndpoints,
    productionTargetMatches,
    recordedBackupMatches,
    sourceBackupReportId: String(detail.sourceBackupReportId || ''),
    sourceRpo,
    rto
  };
}

function currentProductionTargetFingerprints(settings = config) {
  try {
    if (settings.storageBackend !== 'postgres' || settings.fileStorageProvider !== 's3') {
      return { valid: false, code: 'PRODUCTION_TARGET_BACKEND_INVALID' };
    }
    const objects = objectStorageTargetFingerprints('', settings);
    return {
      valid: true,
      databaseFingerprint: databaseFingerprint(settings.databaseUrl),
      ...objects
    };
  } catch (error) {
    return { valid: false, code: error.code || 'PRODUCTION_TARGET_INVALID' };
  }
}

function validateBootstrapTargetBinding(approval = {}, settings = config) {
  const signed = approval.validation?.bootstrapStatus || {};
  const current = currentProductionTargetFingerprints(settings);
  const databaseMatches = current.valid === true
    && String(signed.databaseFingerprint || '').toLowerCase() === String(current.databaseFingerprint || '').toLowerCase();
  const bucketMatches = current.valid === true
    && String(signed.bucketFingerprint || '').toLowerCase() === String(current.bucketFingerprint || '').toLowerCase();
  const prefixMatches = current.valid === true
    && String(signed.prefixFingerprint || '').toLowerCase() === String(current.prefixFingerprint || '').toLowerCase();
  return {
    valid: signed.valid === true && current.valid === true && databaseMatches && bucketMatches && prefixMatches,
    databaseMatches,
    bucketMatches,
    prefixMatches,
    signed: {
      databaseFingerprint: String(signed.databaseFingerprint || ''),
      bucketFingerprint: String(signed.bucketFingerprint || ''),
      prefixFingerprint: String(signed.prefixFingerprint || '')
    },
    current
  };
}

async function getProductionReadiness(options = {}) {
  const strict = Boolean(options.strict || config.nodeEnv === 'production');
  const profile = String(options.profile || 'final');
  if (!['infrastructure', 'sample_only', 'final'].includes(profile)) {
    throw Object.assign(new Error(`未知生产门禁 profile：${profile}`), {
      statusCode: 400,
      code: 'PROD_CHECK_PROFILE_INVALID'
    });
  }
  const sampleOnly = profile === 'sample_only';
  const runtime = validateRuntimeConfig();
  const checks = [];

  checks.push(runtime.ok
    ? pass('runtime_config', '运行配置基础检查通过')
    : fail('runtime_config', '运行配置存在阻断错误', { errors: runtime.errors }));
  const cloudRunRuntimeReady = config.deploymentTarget === 'wechat_cloudrun'
    && config.host === '0.0.0.0'
    && config.port === 8787
    && /^https:\/\//i.test(config.s3Endpoint)
    && /^https:\/\//i.test(config.clamAvUrl)
    && process.env.LOG_TO_FILE === '0';
  const cloudRunConfigured = sampleOnly
    ? cloudRunRuntimeReady
    : config.deploymentTarget !== 'wechat_cloudrun' || cloudRunRuntimeReady;
  checks.push(required(strict, 'wechat_cloudrun_runtime', cloudRunConfigured, '微信云托管要求单端口、HTTPS 外部依赖和 stdout 日志', {
    target: config.deploymentTarget,
    host: config.host,
    port: config.port,
    objectStorageHttps: /^https:\/\//i.test(config.s3Endpoint),
    clamavHttps: /^https:\/\//i.test(config.clamAvUrl),
    logToFile: process.env.LOG_TO_FILE || ''
  }));
  checks.push(required(strict, 'node_env', config.nodeEnv === 'production', '生产环境要求 NODE_ENV=production', {
    current: config.nodeEnv
  }));
  checks.push(required(strict, 'product_mode', config.productMode === (sampleOnly ? 'sample_only' : 'full'),
    sampleOnly ? '样票版门禁要求 PRODUCT_MODE=sample_only' : '完整生产门禁要求 PRODUCT_MODE=full', {
      current: config.productMode
    }));
  if (sampleOnly) {
    const switchesClosed = config.rpaMode === 'precheck_only'
      && config.realTaxSubmitEnabled === false
      && config.vmProvisionEnabled === false
      && config.taxControlReportEnabled === false;
    checks.push(required(strict, 'sample_only_runtime', switchesClosed,
      '样票版要求 RPA 仅预检，并关闭真实提交、VM 创建和税控抄报', {
        rpaMode: config.rpaMode,
        realTaxSubmitEnabled: config.realTaxSubmitEnabled,
        vmProvisionEnabled: config.vmProvisionEnabled,
        taxControlReportEnabled: config.taxControlReportEnabled
      }));
  }
  checks.push(required(strict, 'auth_mode', config.authMode === 'wechat', '生产环境要求 AUTH_MODE=wechat', {
    current: config.authMode
  }));
  const wechatProductionEvidence = inspectWechatProductionEvidence({
    expectedAppId: config.wechatAppId,
    expectedPublicApiHost: process.env.PUBLIC_API_HOST,
    expectedAdminHost: process.env.ADMIN_HOST,
    expectedPublicBaseUrl: config.publicBaseUrl
  });
  checks.push(required(strict, 'wechat_production', config.authMode === 'wechat'
    && Boolean(config.wechatAppId && config.wechatAppSecret)
    && isPublicHttpsUrl(config.publicBaseUrl)
    && wechatProductionEvidence.ok,
  '生产环境要求正式微信 AppID/Secret、合法域名及经哈希绑定的微信认证与控制台配置证据', {
    appIdConfigured: Boolean(config.wechatAppId),
    appSecretConfigured: Boolean(config.wechatAppSecret),
    publicBaseUrl: config.publicBaseUrl,
    evidenceCode: wechatProductionEvidence.code,
    evidenceIssues: wechatProductionEvidence.issues,
    evidenceManifestSha256: wechatProductionEvidence.manifestSha256,
    evidenceManifestHashMatches: wechatProductionEvidence.manifestHashMatches,
    appIdMatches: wechatProductionEvidence.appIdMatches,
    hostBindingsMatch: wechatProductionEvidence.hostBindingsMatch,
    legalDomainsValid: wechatProductionEvidence.legalDomainsValid,
    certificationValid: wechatProductionEvidence.certificationValid,
    configurationReviewValid: wechatProductionEvidence.configurationReviewValid,
    evidenceFilesValid: wechatProductionEvidence.evidenceFilesValid,
    reviewedBy: wechatProductionEvidence.reviewedBy,
    reviewedAt: wechatProductionEvidence.reviewedAt
  }));
  const legalDocuments = await capture('legal_documents', loadLegalDocuments);
  checks.push(required(strict, 'legal_documents', legalDocuments.ok !== false
    && Array.isArray(legalDocuments.documents)
    && legalDocuments.documents.length === 2,
  '生产环境要求配置当前服务协议和隐私政策的版本、HTTPS 地址与 SHA-256', {
    manifestVersion: legalDocuments.manifestVersion || '',
    documentTypes: (legalDocuments.documents || []).map((item) => item.documentType),
    code: legalDocuments.code || '',
    reason: legalDocuments.message || ''
  }));
  checks.push(required(strict, 'payment_mode', config.paymentMode === (sampleOnly ? 'disabled' : 'wechat'),
    sampleOnly ? '样票版要求 PAYMENT_MODE=disabled' : '完整生产模式要求 PAYMENT_MODE=wechat', {
    current: config.paymentMode
  }));
  if (sampleOnly) {
    checks.push(pass('subscription_plan_table', '样票版已关闭支付，不要求正式价格额度表'));
  } else {
    const subscriptionPlans = loadSubscriptionPlanTable();
    checks.push(required(strict, 'subscription_plan_table', subscriptionPlans.available,
      subscriptionPlans.available
        ? '已加载经业务签字的三档月付套餐价格额度表'
        : '缺少有效的正式三档套餐价格额度表，支付必须关闭', {
        code: subscriptionPlans.code || '',
        reason: subscriptionPlans.reason || '',
        version: subscriptionPlans.version || '',
        planCount: subscriptionPlans.plans.length,
        approvalReference: subscriptionPlans.approvalReference || '',
        approvalDocumentSha256: subscriptionPlans.approvalDocumentSha256 || ''
      }));
  }
  checks.push(required(strict, 'issuer_mode', sampleOnly ? config.issuerMode === 'manual' : config.issuerMode !== 'mock',
    sampleOnly ? '样票版要求 ISSUER_MODE=manual' : '生产环境禁止 ISSUER_MODE=mock', {
    current: config.issuerMode
  }));
  checks.push(required(strict, 'storage_backend', config.storageBackend === 'postgres', '生产环境要求 STORAGE_BACKEND=postgres', {
    current: config.storageBackend
  }));
  checks.push(required(strict, 'legacy_data_file_disabled',
    config.nodeEnv !== 'production' || !String(process.env.DATA_FILE || '').trim(),
    '生产环境禁止配置 DATA_FILE 或引导旧 JSON/app_state 数据', {
      configured: Boolean(String(process.env.DATA_FILE || '').trim())
    }));
  checks.push(required(strict, 'file_storage', config.fileStorageProvider === 's3', '生产环境要求 FILE_STORAGE_PROVIDER=s3', {
    current: config.fileStorageProvider
  }));
  checks.push(required(strict, 'file_scan', config.fileScanMode === 'required' && Boolean(config.clamAvUrl), '生产环境要求 FILE_SCAN_MODE=required 且配置 CLAMAV_URL', {
    mode: config.fileScanMode,
    configured: Boolean(config.clamAvUrl)
  }));
  checks.push(required(strict, 'admin_key', !process.env.ADMIN_KEY, '生产环境禁止配置 ADMIN_KEY 后门', {
    configured: Boolean(process.env.ADMIN_KEY)
  }));
  checks.push(required(strict, 'agent_shared_token', !process.env.AGENT_TOKEN, '服务端生产环境禁止配置共享 AGENT_TOKEN', {
    configured: Boolean(process.env.AGENT_TOKEN)
  }));
  const agentStore = await capture('agent_credentials', readBusinessState);
  const platformAccounts = inspectPlatformAccountProvisioning(agentStore.ok === false ? {} : agentStore);
  checks.push(required(strict, 'platform_accounts', agentStore.ok !== false && platformAccounts.ok,
    '生产平台租户必须且只能有两个独立账号，分别持有发布经理和主体审核员角色', platformAccounts));
  const agents = agentStore.ok === false ? [] : (agentStore.vmAgents || []);
  const activeAgentCredentials = agents.filter((agent) => agent.credentialHash
    && !agent.credentialRevokedAt
    && Date.parse(agent.credentialExpiresAt || '') > Date.now());
  const plaintextAgentCredentials = agents.filter((agent) => agent.token || agent.credentialToken);
  const activeAgents = agents.filter((agent) => !['offline', 'revoked'].includes(agent.status)
    || activeAgentCredentials.includes(agent));
  checks.push(required(strict, 'agent_credentials', sampleOnly
    ? agentStore.ok !== false && agents.length === 0 && plaintextAgentCredentials.length === 0
    : activeAgentCredentials.length > 0 && plaintextAgentCredentials.length === 0,
  sampleOnly ? '样票版生产库不得存在任何 Agent 记录或明文凭证' : '生产环境要求至少一个未过期的独立 Agent 凭证，且不得保存明文令牌', {
      configuredCount: agents.length,
      activeCount: sampleOnly ? activeAgents.length : activeAgentCredentials.length,
      plaintextCount: plaintextAgentCredentials.length
    }));
  const automationResidue = inspectAutomationResidue(agentStore.ok === false ? {} : agentStore);
  const {
    portalCredentialCount,
    portalBindingCount,
    passwordEnvKeys,
    configuredTaxEnvironmentKeys,
    terminalCount,
    boundTerminalCount,
    activeTerminalCount,
    vmPoolCount,
    activeVmPoolCount
  } = automationResidue;
  checks.push(required(strict, 'tax_portal_binding', sampleOnly
    ? agentStore.ok !== false
      && portalCredentialCount === 0
      && configuredTaxEnvironmentKeys.length === 0
    : portalBindingCount > 0,
    sampleOnly ? '样票版不得保存或通过环境变量配置税局账号、密文凭证或密码引用' : '生产环境要求至少一个完整的租户税局账号绑定', {
      activeCount: portalBindingCount,
      configuredCount: portalCredentialCount,
      passwordEnvKeys,
      configuredEnvironmentKeys: configuredTaxEnvironmentKeys
    }));
  const taxSecretProvider = await getSecretProviderStatus();
  const taxSecretsConfigured = portalCredentialCount > 0 || configuredTaxEnvironmentKeys.length > 0;
  checks.push(required(strict, 'tax_secret_kms', sampleOnly && !taxSecretsConfigured
    ? true
    : taxSecretProvider.productionReady,
  sampleOnly && !taxSecretsConfigured ? '样票版未保存税局凭证，无需税局凭证 KMS' : taxSecretProvider.message, {
      provider: taxSecretProvider.provider,
      code: taxSecretProvider.code,
      credentialsConfigured: taxSecretsConfigured
    }));
  checks.push(required(strict, 'tax_terminal_binding', sampleOnly
    ? agentStore.ok !== false && terminalCount === 0
    : boundTerminalCount > 0,
    sampleOnly ? '样票版生产库不得存在任何税务终端记录' : '生产环境要求至少一个租户、销售方税号和 Agent 完整绑定的税务终端', {
      configuredCount: terminalCount,
      activeCount: sampleOnly ? activeTerminalCount : boundTerminalCount,
      boundCount: boundTerminalCount
    }));
  checks.push(required(strict, 'vm_pool_inactive', sampleOnly
    ? agentStore.ok !== false && vmPoolCount === 0
    : activeVmPoolCount > 0,
  sampleOnly ? '样票版生产库不得存在任何 VM 池记录' : '完整生产模式要求至少一个活动 VM 池记录', {
      configuredCount: vmPoolCount,
      activeCount: activeVmPoolCount
    }));
  const activeAutomationJobs = agentStore.ok === false ? [] : (agentStore.automationJobs || [])
    .filter((job) => !['issued', 'failed', 'manual_required', 'owner_rejected', 'cancelled'].includes(job.status));
  const activeIssueJobs = agentStore.ok === false ? [] : (agentStore.invoiceJobs || [])
    .filter((job) => ['submitted', 'processing', 'result_unknown'].includes(job.status));
  const activeExecutionPermits = agentStore.ok === false ? [] : (agentStore.executionPermits || [])
    .filter((permit) => ['reserved', 'submitting', 'result_unknown'].includes(permit.status));
  const activeAutomationPolicies = agentStore.ok === false ? [] : Object.values(agentStore.tenantSettings || {})
    .filter((settings) => settings.automationPolicy?.enabled === true);
  if (sampleOnly) {
    const automationJobs = agentStore.ok === false ? [] : (agentStore.automationJobs || []);
    const issueJobs = agentStore.ok === false ? [] : (agentStore.invoiceJobs || []);
    const executionPermits = agentStore.ok === false ? [] : (agentStore.executionPermits || []);
    const configuredJobCount = automationJobs.length + issueJobs.length + executionPermits.length;
    checks.push(required(strict, 'automation_jobs_inactive', agentStore.ok !== false && configuredJobCount === 0,
      '样票版生产库不得存在任何签发任务、自动化任务或执行许可', {
        configuredCount: configuredJobCount,
        activeCount: activeAutomationJobs.length + activeIssueJobs.length + activeExecutionPermits.length,
        automationJobs: activeAutomationJobs.length,
        issueJobs: activeIssueJobs.length,
        executionPermits: activeExecutionPermits.length
      }));
    checks.push(required(strict, 'automation_policies_inactive', agentStore.ok !== false && activeAutomationPolicies.length === 0,
      '样票版不得存在已启用自动化策略', { activeCount: activeAutomationPolicies.length }));
    const invalidProductModeRequests = agentStore.ok === false ? [] : (agentStore.invoiceRequests || []).filter((request) => (
      String(request.productMode || '').trim() !== 'sample_only'
    ));
    checks.push(required(strict, 'request_product_modes_frozen', agentStore.ok !== false
      && invalidProductModeRequests.length === 0,
    '历史开票申请必须明确冻结 productMode，缺失或未知值不得自动迁移', {
        invalidCount: invalidProductModeRequests.length,
        requestIds: invalidProductModeRequests.slice(0, 50).map((request) => request.id).filter(Boolean)
      }));
    const forbiddenStatusRequests = agentStore.ok === false ? [] : (agentStore.invoiceRequests || []).filter((request) => (
      ['queued', 'submitting', 'issued'].includes(String(request.status || '').trim().toLowerCase())
    ));
    checks.push(required(strict, 'sample_request_statuses', agentStore.ok !== false
      && forbiddenStatusRequests.length === 0,
    '样票版申请不得进入 queued、submitting 或 issued', {
        invalidCount: forbiddenStatusRequests.length,
        requestIds: forbiddenStatusRequests.slice(0, 50).map((request) => request.id).filter(Boolean)
      }));
    const formalRequests = agentStore.ok === false ? [] : (agentStore.invoiceRequests || []).filter((request) => (
      request.status === 'issued'
      || request.formalInvoiceNumber
      || request.formalInvoiceUrl
      || request.formalInvoiceFileId
      || (request.formalInvoiceFileIds || []).length
    ));
    const formalFiles = agentStore.ok === false ? [] : (agentStore.invoiceFiles || []).filter((file) => (
      String(file.role || '').startsWith('formal_invoice_') || file.role === 'archive_package'
    ));
    checks.push(required(strict, 'formal_results_absent', agentStore.ok !== false
      && formalRequests.length === 0 && formalFiles.length === 0,
    '样票版数据中不得存在正式票号、已开具状态或正式发票文件', {
        requestCount: formalRequests.length,
        fileCount: formalFiles.length
      }));
  }
  const wecomApprovalConfigured = Boolean(config.wecomCorpId && config.wecomAgentId && config.wecomSecret
    && config.wecomOwnerUserId && /^https:\/\//i.test(config.publicBaseUrl));
  checks.push(sampleOnly
    ? pass('wecom_owner_approval', '样票版未开放真实自动提交，不要求企业微信自动化授权')
    : required(strict, 'wecom_owner_approval', wecomApprovalConfigured,
      '老板授权要求配置企业微信应用、授权接收人和 HTTPS 公网地址'));
  const launchApprovals = loadLaunchApprovals(sampleOnly
    ? ['sample_only_scope', 'privacy_and_data_processing', 'retention_and_security', 'tax_policy_baseline', 'production_data_isolation']
    : ['tax_and_rpa', 'privacy_and_data_processing', 'retention_and_security', 'tax_policy_baseline', 'production_data_isolation']);
  const taxPolicyApproval = launchApprovals.approvals.find((item) => item.id === 'tax_policy_baseline');
  const taxPolicyApprovalValid = taxPolicyApproval?.valid === true;
  const taxPolicyActivation = validateTaxPolicyActivationAudit(
    agentStore.ok === false ? {} : agentStore,
    taxPolicyApproval || {}
  );
  checks.push(required(strict, 'launch_approvals', launchApprovals.available,
    sampleOnly
      ? '样票版范围、隐私数据处理、保存期与安全结论必须有书面审批和文件哈希'
      : '委托开票/VM-RPA 边界、隐私第三方处理、保存期与等保结论必须有书面审批和文件哈希', {
      code: launchApprovals.code,
      reason: launchApprovals.reason || '',
      version: launchApprovals.version,
      approvedIds: launchApprovals.approvals.map((item) => item.id).filter(Boolean),
      expectedPolicyVersion: TAX_POLICY_VERSION,
      expectedPolicyRuleIds: REQUIRED_TAX_POLICY_RULE_IDS
    }));
  const productionDataIsolation = launchApprovals.approvals.find((item) => item.id === 'production_data_isolation');
  const productionTargetBinding = validateBootstrapTargetBinding(productionDataIsolation || {});
  checks.push(required(strict, 'production_data_isolation', productionDataIsolation?.valid === true
    && productionTargetBinding.valid === true,
    '开发数据处置清单、新生产空库报告和签字凭证必须通过实际文件哈希复算，并与当前 PostgreSQL/COS 目标指纹一致', {
      approvalPresent: Boolean(productionDataIsolation),
      dispositionValid: productionDataIsolation?.validation?.dispositionStatus?.valid === true,
      bootstrapValid: productionDataIsolation?.validation?.bootstrapStatus?.valid === true,
      signedApprovalValid: productionDataIsolation?.validation?.signedPdf?.ok === true,
      targetBinding: productionTargetBinding
    }));

  checks.push(profile === 'final' || sampleOnly
    ? required(strict, 'tax_policy_activation_audit', taxPolicyActivation.ok === true,
      '政策基线必须由唯一激活审计绑定当前声明、签字 PDF、规则合同和政策版本', {
        eventCount: taxPolicyActivation.eventCount,
        mismatchedFields: taxPolicyActivation.mismatchedFields
      })
    : pass('tax_policy_activation_audit', '政策激活审计留待 final 门禁处理', { deferredTo: 'final' }));

  const complianceCatalog = await capture('tax_policy_rules', getComplianceRules);
  const policyBaseline = complianceCatalog.ok === false
    ? { ok: false, errors: [complianceCatalog.message || '政策规则读取失败'] }
    : validateRequiredTaxPolicyBaseline(complianceCatalog, {
      expectedVerificationStatus: taxPolicyActivation.ok ? 'verified' : 'conflict'
    });
  const policyBaselineDetail = {
    ruleId: REQUIRED_TAX_POLICY_BASELINE_RULE_ID,
    expectedVersion: TAX_POLICY_VERSION,
    signedApprovalAvailable: taxPolicyApprovalValid,
    activationAuditBound: taxPolicyActivation.ok === true,
    errors: policyBaseline.errors || []
  };
  checks.push(profile === 'final' || sampleOnly
    ? required(strict, 'tax_policy_baseline', policyBaseline.ok === true,
      '生产税务规则必须保留 cn-vat-2026-02 不动产租赁 3% 基线，签字前保持 conflict', policyBaselineDetail)
    : pass('tax_policy_baseline', '政策基线结构留待 final 门禁处理，基础设施档不据此放行真实提交', {
      ...policyBaselineDetail,
      deferredTo: 'final'
    }));
  const runtimeTaxPolicies = await capture('tax_policy_runtime_baseline', getIssuerTaxPolicies);
  const runtimePolicyBaseline = runtimeTaxPolicies.ok === false
    ? { ok: false, errors: [runtimeTaxPolicies.message || '运行时税率规则读取失败'] }
    : validateRequiredTaxPolicyBaseline({ taxPolicyRules: runtimeTaxPolicies.rules }, {
      expectedVerificationStatus: taxPolicyActivation.ok ? 'verified' : 'conflict'
    });
  checks.push(profile === 'final' || sampleOnly
    ? required(strict, 'tax_policy_runtime_baseline', runtimePolicyBaseline.ok === true,
      '运行时开票税率规则必须保留 cn-vat-2026-02 不动产租赁唯一 3% 基线', {
        ruleId: REQUIRED_TAX_POLICY_BASELINE_RULE_ID,
        errors: runtimePolicyBaseline.errors || []
      })
    : pass('tax_policy_runtime_baseline', '运行时税率基线留待 final 门禁处理', {
      deferredTo: 'final'
    }));
  const conflictingRules = complianceCatalog.ok === false ? [] : (complianceCatalog.taxPolicyRules || [])
    .filter((rule) => rule.enabled !== false && rule.verificationStatus === 'conflict');
  const conflictDetail = { ruleIds: conflictingRules.map((rule) => rule.id) };
  checks.push(profile === 'final' || sampleOnly
    ? required(strict, 'tax_policy_conflicts', complianceCatalog.ok !== false && conflictingRules.length === 0,
      '生产规则不得存在未解决的政策冲突', conflictDetail)
    : pass('tax_policy_conflicts', '政策冲突留待 final 门禁处理，基础设施档不据此放行真实提交', {
      ...conflictDetail,
      deferredTo: 'final'
    }));

  const taxCatalog = loadTaxClassificationCatalog();
  const taxCatalogMetadata = taxCatalog.metadata || {};
  const taxCatalogEvidence = inspectTaxClassificationEvidence(taxCatalog);
  checks.push(required(strict, 'tax_classification_catalog', taxCatalogEvidence.ok,
    '生产环境要求全量国家税收分类目录及原始导出、版本截图和经办证据通过实际文件哈希复算', {
      evidenceCode: taxCatalogEvidence.code,
      itemCount: taxCatalog.items.length,
      version: taxCatalogMetadata.version || '',
      sourceType: taxCatalogMetadata.sourceType || 'official',
      trustLevel: taxCatalogEvidence.catalog?.trustLevel || 'unverified',
      sourceUrl: taxCatalogMetadata.sourceUrl || '',
      catalogSha256: taxCatalogMetadata.catalogSha256 || '',
      sourceRowCount: Number(taxCatalogMetadata.sourceRowCount) || 0,
      acceptedCount: Number(taxCatalogMetadata.acceptedCount) || 0,
      rejectedCount: Number(taxCatalogMetadata.rejectedCount) || 0,
      duplicateCount: Number(taxCatalogMetadata.duplicateCount) || 0,
      exportedAt: taxCatalogEvidence.exportedAt || '',
      operatorPresent: taxCatalogEvidence.operatorPresent === true,
      evidenceFilesPresent: taxCatalogEvidence.filesPresent === true,
      evidenceHashesMatch: taxCatalogEvidence.hashesMatch === true,
      loadError: taxCatalogMetadata.loadError || ''
    }));

  const officialSample = collectOfficialCompareStatus();
  checks.push(required(strict, 'official_sample_coordinates', officialSample.ok === true,
    '正式样票必须有官方原件哈希、同尺寸渲染及全部字段不超过 0.5mm 的坐标对照证据', {
      evidenceStatus: officialSample.status,
      sourceUrl: officialSample.sourceUrl || '',
      downloadedAt: officialSample.downloadedAt || '',
      sourceVerified: officialSample.sourceVerified === true,
      fileExists: officialSample.fileExists === true,
      renderedImageExists: officialSample.renderedImageExists === true,
      sha256Matches: officialSample.sha256Matches === true,
      coordinateCompare: officialSample.coordinateCompare || null
    }));

  checks.push(required(strict, 'core_store_mode', config.coreStoreMode === 'typed', '生产环境要求 CORE_STORE_MODE=typed', {
    current: config.coreStoreMode
  }));

  const reports = agentStore.ok === false ? [] : (agentStore.opsRunReports || []);
  const freshReport = (type, maxAgeMs, verify = () => true) => reports.find((report) => report.type === type
    && report.status === 'pass'
    && verify(report)
    && Date.now() - Date.parse(report.createdAt || '') <= maxAgeMs);
  const backup = freshReport('backup', 24 * 60 * 60 * 1000, (report) => validateBackupOpsReport(report).valid);
  const restore = freshReport('restore_drill', 30 * 24 * 60 * 60 * 1000, (report) => validateRestoreOpsReport(report, config, reports).valid);
  const stageA = reports.find((report) => report.type === 'automation_stage_a'
    && report.status === 'pass'
    && report.detail && report.detail.runKind === 'real_tax_portal'
    && report.detail.ecsInstanceId && report.detail.agentBuildVersion && report.detail.browserVersion
    && report.detail.adapterVersion && /^https:\/\//i.test(report.detail.portalOrigin || '')
    && Date.now() - Date.parse(report.createdAt || '') <= 30 * 24 * 60 * 60 * 1000);
  const backupEvidence = backup ? validateBackupOpsReport(backup) : null;
  const restoreEvidence = restore ? validateRestoreOpsReport(restore, config, reports) : null;
  checks.push(required(strict, 'backup_recency', Boolean(backup), '最近 24 小时必须有成功生产备份并满足 RPO 15 分钟', {
    latestAt: backup && backup.createdAt || '',
    rpo: backupEvidence?.rpo || null,
    cloudTargetDistinct: backupEvidence?.cloudTargetDistinct === true,
    productionTargetMatches: backupEvidence?.productionTargetMatches === true,
    immutableManifestBound: backupEvidence?.immutableManifestBound === true
  }));
  checks.push(required(strict, 'restore_drill_recency', Boolean(restore), '最近 30 天必须有成功隔离恢复演练并满足 RTO 120 分钟', {
    latestAt: restore && restore.createdAt || '',
    rto: restoreEvidence?.rto || null,
    distinctRestoredBucket: restoreEvidence?.distinctRestoredBucket === true,
    productionTargetMatches: restoreEvidence?.productionTargetMatches === true,
    recordedBackupMatches: restoreEvidence?.recordedBackupMatches === true
  }));
  checks.push(sampleOnly
    ? pass('automation_stage_a', '样票版未开放真实自动提交，不要求阶段 A 真实税局闭环证据')
    : required(strict, 'automation_stage_a', Boolean(stageA), '缺少最近 30 天真实税局 Windows ECS 阶段 A 闭环证据；fixture 不计入', {
      latestAt: stageA && stageA.createdAt || ''
    }));
  if (profile === 'final') {
    const blue = freshReport('real_blue_evidence', 30 * 24 * 60 * 60 * 1000);
    const red = freshReport('real_red_evidence', 30 * 24 * 60 * 60 * 1000);
    checks.push(required(strict, 'real_blue_evidence', Boolean(blue), '缺少授权真实蓝票证据', { latestAt: blue && blue.createdAt || '' }));
    checks.push(required(strict, 'real_red_evidence', Boolean(red), '缺少授权真实红字证据', { latestAt: red && red.createdAt || '' }));
  }

  const storageHealth = await capture('storage_health', getStorageHealth);
  checks.push(storageHealth.ok === false
    ? fail('storage_health', storageHealth.message || '存储健康检查失败', { detail: storageHealth })
    : pass('storage_health', '存储健康检查可访问', { detail: storageHealth }));

  const dataIntegrity = await capture('data_integrity', verifyStorage);
  checks.push(dataIntegrity.ok
    ? pass('data_integrity', '数据完整性检查通过', { detail: dataIntegrity })
    : fail('data_integrity', dataIntegrity.message || '数据完整性检查失败', { detail: dataIntegrity }));

  const redis = await checkRedis();
  checks.push(redis.ok
    ? pass('redis', 'Redis 连接正常', { detail: redis })
    : required(strict, 'redis', false, redis.message || 'Redis 未就绪', { detail: redis }));

  if (sampleOnly && config.nodeEnv === 'production') {
    const cosRuntime = await cachedRuntimeDependencyProbe(
      'cos_runtime_access',
      () => probeObjectStorageAccess({ timeoutMs: 2500 })
    );
    checks.push(required(strict, 'cos_runtime_access', cosRuntime.ok === true,
      '样票版运行实例必须能够通过签名只读访问生产 COS', { detail: cosRuntime }));

    const clamAvRuntime = await cachedRuntimeDependencyProbe(
      'clamav_runtime_access',
      () => probeClamAvAccess({ timeoutMs: 2500 })
    );
    checks.push(required(strict, 'clamav_runtime_access', clamAvRuntime.ok === true,
      '样票版运行实例必须能够完成 ClamAV 干净文件探针', { detail: clamAvRuntime }));
  }

  const governedChecks = checks.map((check) => ({ ...check, ...governanceMeta(check.name) }));
  const failed = governedChecks.filter((check) => check.status === 'fail');
  const warnings = governedChecks.filter((check) => check.status === 'warn');
  return {
    ok: failed.length === 0,
    productionReady: strict && failed.length === 0 && warnings.length === 0,
    strict,
    profile,
    generatedAt: new Date().toISOString(),
    modes: runtime.modes,
    storage: runtime.storage,
    checks: governedChecks,
    errors: failed.map((check) => `${check.name}: ${check.message}`),
    warnings: warnings.map((check) => `${check.name}: ${check.message}`)
  };
}

module.exports = {
  cachedRuntimeDependencyProbe,
  currentProductionTargetFingerprints,
  getProductionReadiness,
  inspectAutomationResidue,
  inspectPlatformAccountProvisioning,
  validateBackupOpsReport,
  validateBootstrapTargetBinding,
  validateRestoreOpsReport,
  validateRpoEvidence
};
