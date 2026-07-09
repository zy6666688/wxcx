'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const STATE_SCHEMA_VERSION = 1;
const STATE_CLASS = 'sample_only_cloudbase_release';
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const POLL_INTERVAL_MS = 5000;
const REQUIRED_PRODUCT_ENV = Object.freeze({
  NODE_ENV: 'production',
  DEPLOYMENT_TARGET: 'wechat_cloudrun',
  PRODUCT_MODE: 'sample_only',
  BUILD_CHANNEL: 'production_sample_only',
  LOG_TO_FILE: '0',
  STORAGE_BACKEND: 'postgres',
  CORE_STORE_MODE: 'typed',
  COMPANY_PROVIDER: 'disabled',
  OCR_PROVIDER: 'disabled',
  PAYMENT_MODE: 'disabled',
  VM_PROVISION_ENABLED: '0',
  RPA_MODE: 'precheck_only',
  REAL_TAX_SUBMIT_ENABLED: '0',
  TAX_CONTROL_REPORT_ENABLED: '0',
});
const REQUIRED_CA_PATHS = Object.freeze({
  PGSSLROOTCERT: '/app/server/production-evidence/runtime-ca/postgres-ca.pem',
  REDIS_CA_FILE: '/app/server/production-evidence/runtime-ca/redis-ca.pem',
});
const RELEASE_SMOKE_MAX_TTL_MS = 4 * 60 * 60 * 1000;

function fail(message, code = 'RELEASE_CONTRACT_FAILED') {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function requireString(value, name) {
  const text = String(value || '').trim();
  if (!text) fail(`${name} is required`, 'RELEASE_CONFIGURATION_MISSING');
  if (/[\0\r\n]/.test(text)) fail(`${name} contains a forbidden control character`);
  return text;
}

function parseArgs(argv) {
  const [action = '', ...rest] = argv;
  const options = {};
  for (const item of rest) {
    const match = /^--([a-z][a-z0-9-]*)=(.+)$/i.exec(item);
    if (!match) fail(`Unsupported argument: ${item}`, 'RELEASE_ARGUMENT_INVALID');
    if (Object.hasOwn(options, match[1])) fail(`Duplicate argument: --${match[1]}`);
    options[match[1]] = match[2];
  }
  return { action, options };
}

function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value).sort().map((key) => [key, sortDeep(value[key])]),
  );
}

function canonicalJson(value) {
  return JSON.stringify(sortDeep(value));
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hashObject(value) {
  return sha256(canonicalJson(value));
}

function validDnsName(value) {
  return /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(String(value || ''));
}

function releaseSmokeContract(runtimeEnv, now = Date.now()) {
  const credentialId = requireString(runtimeEnv.RELEASE_SMOKE_CREDENTIAL_ID, 'RELEASE_SMOKE_CREDENTIAL_ID');
  const accountId = requireString(runtimeEnv.RELEASE_SMOKE_ACCOUNT_ID, 'RELEASE_SMOKE_ACCOUNT_ID');
  const issuedAt = requireString(runtimeEnv.RELEASE_SMOKE_ISSUED_AT, 'RELEASE_SMOKE_ISSUED_AT');
  const expiresAt = requireString(runtimeEnv.RELEASE_SMOKE_EXPIRES_AT, 'RELEASE_SMOKE_EXPIRES_AT');
  const passwordSha256 = requireString(runtimeEnv.RELEASE_SMOKE_PASSWORD_SHA256, 'RELEASE_SMOKE_PASSWORD_SHA256').toLowerCase();
  const expectedContractSha256 = requireString(runtimeEnv.RELEASE_SMOKE_CONTRACT_SHA256, 'RELEASE_SMOKE_CONTRACT_SHA256').toLowerCase();
  const issuedMs = Date.parse(issuedAt);
  const expiresMs = Date.parse(expiresAt);
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(credentialId)
      || accountId !== `release-smoke-${credentialId}`
      || !/^[a-f0-9]{64}$/.test(passwordSha256)
      || !Number.isFinite(issuedMs) || !Number.isFinite(expiresMs)
      || issuedMs > now + 5 * 60 * 1000
      || expiresMs <= issuedMs || expiresMs - issuedMs > RELEASE_SMOKE_MAX_TTL_MS) {
    fail('Release smoke credential contract is invalid', 'RELEASE_SMOKE_CONTRACT_INVALID');
  }
  const contract = { credentialId, accountId, issuedAt, expiresAt, passwordSha256 };
  const contractSha256 = hashObject(contract);
  if (!/^[a-f0-9]{64}$/.test(expectedContractSha256) || contractSha256 !== expectedContractSha256) {
    fail('Release smoke credential contract hash mismatch', 'RELEASE_SMOKE_CONTRACT_INVALID');
  }
  return { ...contract, contractSha256 };
}

function deriveTrustedCandidateOrigin(input = {}, environment = process.env) {
  const template = requireString(environment.CLOUDBASE_CANDIDATE_ORIGIN_TEMPLATE, 'CLOUDBASE_CANDIDATE_ORIGIN_TEMPLATE');
  const trustedSuffix = requireString(environment.CLOUDBASE_CANDIDATE_HOST_SUFFIX, 'CLOUDBASE_CANDIDATE_HOST_SUFFIX').toLowerCase();
  if (!validDnsName(trustedSuffix) || !template.includes('{version}') || /\{(?!version\}|service\}|env\})/.test(template)) {
    fail('CloudBase candidate origin template or trusted suffix is invalid', 'CLOUD_CANDIDATE_ORIGIN_INVALID');
  }
  const replacements = {
    version: requireString(input.candidateVersion, 'candidate version').toLowerCase(),
    service: requireString(input.serviceName, 'service name').toLowerCase(),
    env: requireString(input.envId, 'environment ID').toLowerCase(),
  };
  for (const [name, value] of Object.entries(replacements)) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value)) {
      fail(`CloudBase ${name} cannot be placed in a trusted DNS origin`, 'CLOUD_CANDIDATE_ORIGIN_INVALID');
    }
  }
  const rendered = template.replace(/\{(version|service|env)\}/g, (_, name) => replacements[name]);
  if (/[{}]/.test(rendered)) fail('CloudBase candidate origin template contains an unknown placeholder', 'CLOUD_CANDIDATE_ORIGIN_INVALID');
  let url;
  try { url = new URL(rendered); } catch (_) {
    fail('CloudBase candidate origin template did not produce a valid URL', 'CLOUD_CANDIDATE_ORIGIN_INVALID');
  }
  const hostname = url.hostname.toLowerCase();
  const publicHost = String(environment.PUBLIC_API_HOST || '').trim().toLowerCase();
  const adminHost = String(environment.ADMIN_HOST || '').trim().toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port
      || !['', '/'].includes(url.pathname) || url.search || url.hash
      || !validDnsName(hostname)
      || !(hostname === trustedSuffix || hostname.endsWith(`.${trustedSuffix}`))
      || [publicHost, adminHost].filter(Boolean).includes(hostname)) {
    fail('CloudBase candidate origin is outside the trusted HTTPS suffix', 'CLOUD_CANDIDATE_ORIGIN_INVALID');
  }
  return {
    candidateOrigin: `https://${hostname}`,
    candidateHostSuffix: trustedSuffix,
    candidateOriginTemplateSha256: sha256(template),
  };
}

function verifyCandidateOriginState(state, config, environment = process.env) {
  const expected = deriveTrustedCandidateOrigin({
    candidateVersion: state.candidateVersion,
    serviceName: config.ServerName,
    envId: config.EnvId,
  }, environment);
  if (state.candidateOrigin !== expected.candidateOrigin
      || state.candidateHostSuffix !== expected.candidateHostSuffix
      || state.candidateOriginTemplateSha256 !== expected.candidateOriginTemplateSha256) {
    fail('Release state candidate origin is not bound to the trusted template', 'CLOUD_CANDIDATE_ORIGIN_MISMATCH');
  }
  return expected;
}

function parseRuntimeEnv(file) {
  const absolute = path.resolve(requireString(file, 'runtime env file'));
  const body = fs.readFileSync(absolute, 'utf8');
  const result = {};
  for (const [index, line] of body.split(/\r?\n/).entries()) {
    if (!line) continue;
    const separator = line.indexOf('=');
    if (separator < 1) fail(`Invalid runtime env line ${index + 1}`);
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) fail(`Invalid runtime env key on line ${index + 1}`);
    if (Object.hasOwn(result, key)) fail(`Duplicate runtime env key: ${key}`);
    if (/[\0\r\n]/.test(value)) fail(`Runtime env value ${key} contains a control character`);
    result[key] = value;
  }
  if (!Object.keys(result).length) fail('Runtime env file is empty');
  for (const [key, expected] of Object.entries({ ...REQUIRED_PRODUCT_ENV, ...REQUIRED_CA_PATHS })) {
    if (result[key] !== expected) fail(`Runtime env ${key} must equal the sample-only release contract`);
  }
  const digest = requireString(result.RELEASE_IMAGE_DIGEST, 'RELEASE_IMAGE_DIGEST');
  if (!/^sha256:[a-f0-9]{64}$/.test(digest)) fail('RELEASE_IMAGE_DIGEST is invalid');
  releaseSmokeContract(result);
  return sortDeep(result);
}

function parseRemoteEnv(value) {
  let parsed;
  try {
    parsed = JSON.parse(requireString(value, 'remote EnvParams'));
  } catch {
    fail('CloudBase returned an invalid EnvParams document', 'CLOUD_VERSION_ENV_INVALID');
  }
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
    fail('CloudBase EnvParams must be a JSON object', 'CLOUD_VERSION_ENV_INVALID');
  }
  for (const [key, item] of Object.entries(parsed)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) || typeof item !== 'string' || /[\0\r\n]/.test(item)) {
      fail('CloudBase EnvParams contains an invalid key or value', 'CLOUD_VERSION_ENV_INVALID');
    }
  }
  return sortDeep(parsed);
}

function parseFlow(value) {
  const flow = Number(value);
  if (!Number.isInteger(flow) || flow < 0 || flow > 100) {
    fail('CloudBase returned an invalid traffic ratio', 'CLOUD_TRAFFIC_INVALID');
  }
  return flow;
}

function assertImmutableImage(image) {
  const text = requireString(image, 'immutable image');
  const match = /@(?<digest>sha256:[a-f0-9]{64})$/.exec(text);
  if (!match || text.includes('://') || /[\s?#]/.test(text)) {
    fail('CloudBase image must be one registry path pinned by sha256 digest');
  }
  return { image: text, digest: match.groups.digest };
}

function createClient() {
  const secretId = requireString(process.env.TENCENT_SECRET_ID, 'TENCENT_SECRET_ID');
  const secretKey = requireString(process.env.TENCENT_SECRET_KEY, 'TENCENT_SECRET_KEY');
  const token = requireString(process.env.TENCENT_SECURITY_TOKEN, 'TENCENT_SECURITY_TOKEN');
  const region = requireString(process.env.TENCENTCLOUD_REGION || 'ap-shanghai', 'TENCENTCLOUD_REGION');
  const { tcbr } = require('tencentcloud-sdk-nodejs-tcbr');
  return new tcbr.v20220217.Client({
    credential: { secretId, secretKey, token },
    region,
    profile: {
      signMethod: 'TC3-HMAC-SHA256',
      httpProfile: {
        endpoint: 'tcbr.tencentcloudapi.com',
        reqTimeout: 30,
      },
    },
  });
}

function cloudConfig() {
  return {
    EnvId: requireString(process.env.CLOUDBASE_ENV_ID, 'CLOUDBASE_ENV_ID'),
    ServerName: requireString(process.env.CLOUDBASE_SERVICE_NAME, 'CLOUDBASE_SERVICE_NAME'),
  };
}

function buildFlowReleaseRequest(config, state) {
  return {
    ...config,
    GrayType: 'FLOW',
    TrafficType: '',
    VersionFlowItems: [{
      VersionName: state.candidateVersion,
      FlowRatio: 100,
      Priority: 0,
      IsDefaultPriority: true,
    }],
    GrayFlowRatio: 100,
    OperatorRemark: `sample-only promote ${String(process.env.GITHUB_SHA || '').slice(0, 40)}`,
  };
}

function statePath(options) {
  return path.resolve(requireString(options.state, '--state'));
}

function writeJsonSecure(file, data) {
  const absolute = path.resolve(file);
  fs.mkdirSync(path.dirname(absolute), { recursive: true, mode: 0o700 });
  fs.writeFileSync(absolute, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  try { fs.chmodSync(absolute, 0o600); } catch { /* Windows does not expose POSIX modes. */ }
}

function readState(file) {
  const absolute = path.resolve(file);
  let state;
  try {
    state = JSON.parse(fs.readFileSync(absolute, 'utf8'));
  } catch {
    fail('Release state is missing or invalid', 'RELEASE_STATE_INVALID');
  }
  if (state.schemaVersion !== STATE_SCHEMA_VERSION || state.artifactClass !== STATE_CLASS) {
    fail('Release state contract does not match this release helper', 'RELEASE_STATE_INVALID');
  }
  return state;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getCloudSnapshot(client, config) {
  const [detail, release] = await Promise.all([
    client.DescribeCloudRunServerDetail(config),
    client.DescribeReleaseOrder(config),
  ]);
  const versions = Array.isArray(detail.OnlineVersionInfos) ? detail.OnlineVersionInfos.map((item) => ({
    versionName: requireString(item.VersionName, 'online version name'),
    image: requireString(item.ImageUrl, 'online version image'),
    flow: parseFlow(item.FlowRatio),
  })) : [];
  return { detail, release, versions };
}

function getReleasePair(snapshot) {
  const order = snapshot.release && snapshot.release.ReleaseOrderInfo;
  if (!snapshot.release || snapshot.release.IsExist !== true || !order) {
    fail('CloudBase has no active gray release order', 'CLOUD_GRAY_RELEASE_MISSING');
  }
  return {
    order,
    stableVersion: requireString(order.CurrentVersion && order.CurrentVersion.VersionName, 'stable version'),
    candidateVersion: requireString(order.ReleaseVersion && order.ReleaseVersion.VersionName, 'candidate version'),
  };
}

function findVersion(snapshot, versionName) {
  const matches = snapshot.versions.filter((item) => item.versionName === versionName);
  if (matches.length !== 1) fail(`CloudBase version ${versionName} is missing or duplicated`);
  return matches[0];
}

function isOnlyVersionAt100(snapshot, versionName) {
  const versions = Array.isArray(snapshot && snapshot.versions) ? snapshot.versions : [];
  const target = versions.find((item) => item.versionName === versionName);
  const positive = versions.filter((item) => item.flow > 0);
  return Boolean(target && target.flow === 100 && positive.length === 1 && positive[0].versionName === versionName);
}

async function recoverPromotionFailure(client, config, state, options = {}) {
  const stableVersion = requireString(state.stableVersion, 'stable version');
  const candidateVersion = requireString(state.candidateVersion, 'candidate version');
  try {
    const snapshot = await getCloudSnapshot(client, config);
    if (isOnlyVersionAt100(snapshot, stableVersion)) {
      return { action: 'not_required', stableVersion, stableFlowVerified: true };
    }
  } catch {
    // An unreadable control plane cannot prove that the old stable version still owns all traffic.
  }

  let response;
  try {
    response = await client.SubmitServerRollback({
      ...config,
      CurrentVersionName: candidateVersion,
      RollbackVersionName: stableVersion,
      OperatorRemark: `sample-only promotion recovery ${String(process.env.GITHUB_SHA || '').slice(0, 40)}`,
    });
  } catch (cause) {
    const error = new Error('CRITICAL: promotion outcome is unknown and rollback request failed');
    error.code = 'CLOUD_PROMOTION_RECOVERY_HIGH_RISK';
    error.cause = cause;
    throw error;
  }
  const taskId = Number(response.TaskId);
  if (!Number.isInteger(taskId) || taskId <= 0) {
    fail('CRITICAL: promotion outcome is unknown and rollback returned no task ID', 'CLOUD_PROMOTION_RECOVERY_HIGH_RISK');
  }

  const now = options.now || Date.now;
  const wait = options.sleep || sleep;
  const timeoutMs = Number(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const pollIntervalMs = Number(options.pollIntervalMs ?? POLL_INTERVAL_MS);
  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    try {
      const taskResponse = await client.DescribeServerManageTask({ ...config, TaskId: taskId });
      const task = taskResponse.Task;
      if (task && (task.Status === 'failed' || (task.Steps || []).some((step) => step.Status === 'failed'))) {
        fail('CRITICAL: promotion rollback task failed', 'CLOUD_PROMOTION_RECOVERY_HIGH_RISK');
      }
    } catch (error) {
      if (error && error.code === 'CLOUD_PROMOTION_RECOVERY_HIGH_RISK') throw error;
    }
    try {
      const snapshot = await getCloudSnapshot(client, config);
      if (isOnlyVersionAt100(snapshot, stableVersion)) {
        return {
          action: 'rolled_back',
          stableVersion,
          stableFlowVerified: true,
          taskId,
          requestId: response.RequestId || null,
        };
      }
    } catch (error) {
      if (error && error.code === 'CLOUD_PROMOTION_RECOVERY_HIGH_RISK') throw error;
    }
    await wait(pollIntervalMs);
  }
  fail('CRITICAL: unable to prove stable traffic after promotion rollback', 'CLOUD_PROMOTION_RECOVERY_HIGH_RISK');
}

async function verifyVersionContract(client, config, versionName, expectedImage, expectedEnvHash) {
  const snapshot = await getCloudSnapshot(client, config);
  const online = findVersion(snapshot, versionName);
  if (online.image !== expectedImage) {
    fail('CloudBase candidate image differs from the approved immutable image', 'CLOUD_IMAGE_MISMATCH');
  }
  const version = await client.DescribeVersionDetail({ ...config, VersionName: versionName });
  if (Number(version.Port) !== 8787) fail('CloudBase candidate port is not 8787', 'CLOUD_VERSION_CONFIG_MISMATCH');
  const remoteEnv = parseRemoteEnv(version.EnvParams);
  const remoteEnvHash = hashObject(remoteEnv);
  if (remoteEnvHash !== expectedEnvHash) {
    fail('CloudBase candidate environment hash differs from the approved runtime environment', 'CLOUD_VERSION_ENV_MISMATCH');
  }
  return { snapshot, online, version, remoteEnvHash };
}

async function verifyZeroTraffic(client, config, state) {
  verifyCandidateOriginState(state, config);
  const checked = await verifyVersionContract(
    client,
    config,
    state.candidateVersion,
    state.immutableImage,
    state.runtimeEnvSha256,
  );
  const pair = getReleasePair(checked.snapshot);
  if (pair.candidateVersion !== state.candidateVersion || pair.stableVersion !== state.stableVersion) {
    fail('CloudBase gray release versions changed after approval', 'CLOUD_RELEASE_DRIFT');
  }
  const stable = findVersion(checked.snapshot, state.stableVersion);
  if (checked.online.flow !== 0 || stable.flow !== 100) {
    fail('CloudBase candidate is not isolated at exactly 0% traffic', 'CLOUD_TRAFFIC_NOT_ZERO');
  }
  return checked;
}

async function deploy(options) {
  const config = cloudConfig();
  const client = createClient();
  const runtimeEnv = parseRuntimeEnv(requireString(options['runtime-env-file'], '--runtime-env-file'));
  const { image, digest } = assertImmutableImage(requireString(process.env.IMMUTABLE_RELEASE_IMAGE, 'IMMUTABLE_RELEASE_IMAGE'));
  if (runtimeEnv.RELEASE_IMAGE_DIGEST !== digest) fail('Runtime digest does not match immutable image digest');
  const runtimeEnvSha256 = hashObject(runtimeEnv);

  const before = await getCloudSnapshot(client, config);
  if (before.release && before.release.IsExist === true && before.release.ReleaseOrderInfo
      && before.release.ReleaseOrderInfo.IsReleasing === true) {
    fail('Another CloudBase gray release is active', 'CLOUD_RELEASE_IN_PROGRESS');
  }
  const stableCandidates = before.versions.filter((item) => item.flow === 100);
  if (stableCandidates.length !== 1 || before.versions.some((item) => item.flow !== 100)) {
    fail('CloudBase must have exactly one 100% stable version before a zero-traffic release', 'CLOUD_STABLE_VERSION_INVALID');
  }
  const stable = stableCandidates[0];
  const response = await client.UpdateCloudRunServer({
    ...config,
    DeployInfo: {
      DeployType: 'image',
      ImageUrl: image,
      ReleaseType: 'GRAY',
      DeployRemark: `sample-only ${String(process.env.GITHUB_SHA || '').slice(0, 40)}`,
    },
    Items: [
      { Key: 'EnvParam', Value: canonicalJson(runtimeEnv) },
      { Key: 'Port', IntValue: 8787 },
      { Key: 'SessionAffinity', Value: 'close' },
      { Key: 'LogType', Value: 'default' },
    ],
  });
  const responseTaskId = Number(response.TaskId);
  const lookupTaskId = Number.isInteger(responseTaskId) && responseTaskId > 0 ? responseTaskId : 0;

  const deadline = Date.now() + DEFAULT_TIMEOUT_MS;
  let verified;
  let candidateVersion;
  let observedTaskId;
  while (Date.now() < deadline) {
    const taskResponse = await client.DescribeServerManageTask({ ...config, TaskId: lookupTaskId });
    const task = taskResponse.Task;
    if (task && (task.Status === 'failed' || (task.Steps || []).some((step) => step.Status === 'failed'))) {
      fail('CloudBase candidate deployment failed', 'CLOUD_DEPLOYMENT_FAILED');
    }
    if (task) {
      const currentTaskId = Number(task.Id);
      if (!Number.isInteger(currentTaskId) || currentTaskId <= 0) fail('CloudBase returned an invalid deployment task');
      if ((task.EnvId && task.EnvId !== config.EnvId) || (task.ServerName && task.ServerName !== config.ServerName)
          || (task.ReleaseType && task.ReleaseType !== 'GRAY')) {
        fail('CloudBase deployment task does not match this release', 'CLOUD_RELEASE_DRIFT');
      }
      observedTaskId = currentTaskId;
    }
    try {
      const snapshot = await getCloudSnapshot(client, config);
      const pair = getReleasePair(snapshot);
      if (pair.stableVersion !== stable.versionName || pair.candidateVersion === stable.versionName) {
        fail('CloudBase gray release order does not match the pre-deploy stable version', 'CLOUD_RELEASE_DRIFT');
      }
      candidateVersion = pair.candidateVersion;
      const provisional = {
        candidateVersion,
        stableVersion: stable.versionName,
        immutableImage: image,
        runtimeEnvSha256,
        ...deriveTrustedCandidateOrigin({
          candidateVersion,
          serviceName: config.ServerName,
          envId: config.EnvId,
        }),
      };
      verified = await verifyZeroTraffic(client, config, provisional);
      if (!observedTaskId || (task && task.VersionName && task.VersionName !== candidateVersion)) {
        if (task && task.VersionName && task.VersionName !== candidateVersion) {
          fail('CloudBase deployment task version differs from the gray release', 'CLOUD_RELEASE_DRIFT');
        }
        verified = undefined;
      }
      if (!verified) {
        await sleep(POLL_INTERVAL_MS);
        continue;
      }
      break;
    } catch (error) {
      if (error && ['CLOUD_DEPLOYMENT_FAILED', 'CLOUD_RELEASE_DRIFT', 'CLOUD_IMAGE_MISMATCH', 'CLOUD_VERSION_ENV_MISMATCH'].includes(error.code)) throw error;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  if (!verified || !candidateVersion || !observedTaskId) {
    fail('Timed out waiting for a verified zero-traffic CloudBase candidate', 'CLOUD_DEPLOYMENT_TIMEOUT');
  }

  const state = {
    schemaVersion: STATE_SCHEMA_VERSION,
    artifactClass: STATE_CLASS,
    envId: config.EnvId,
    serviceName: config.ServerName,
    immutableImage: image,
    imageDigest: digest,
    runtimeEnvSha256,
    stableVersion: stable.versionName,
    stableImage: stable.image,
    candidateVersion,
    candidateFlow: 0,
    stableFlow: 100,
    ...deriveTrustedCandidateOrigin({
      candidateVersion,
      serviceName: config.ServerName,
      envId: config.EnvId,
    }),
    releaseSmokeCredential: releaseSmokeContract(runtimeEnv),
    taskId: observedTaskId,
    deployRequestId: response.RequestId || null,
    verifiedAt: new Date().toISOString(),
  };
  writeJsonSecure(statePath(options), state);
  process.stdout.write(`CloudBase candidate verified at zero traffic: ${candidateVersion}\n`);
}

async function verify(options) {
  const config = cloudConfig();
  const state = readState(statePath(options));
  if (state.envId !== config.EnvId || state.serviceName !== config.ServerName) {
    fail('Release state targets a different CloudBase service', 'RELEASE_STATE_INVALID');
  }
  assertImmutableImage(state.immutableImage);
  verifyCandidateOriginState(state, config);
  await verifyZeroTraffic(createClient(), config, state);
  process.stdout.write(`CloudBase candidate remains immutable and at zero traffic: ${state.candidateVersion}\n`);
}

async function promote(options) {
  const config = cloudConfig();
  const file = statePath(options);
  const state = readState(file);
  if (state.envId !== config.EnvId || state.serviceName !== config.ServerName) {
    fail('Release state targets a different CloudBase service', 'RELEASE_STATE_INVALID');
  }
  verifyCandidateOriginState(state, config);
  const client = createClient();
  await verifyZeroTraffic(client, config, state);
  let promotionRequested = false;
  try {
    promotionRequested = true;
    const response = await client.ReleaseGray(buildFlowReleaseRequest(config, state));

    const deadline = Date.now() + DEFAULT_TIMEOUT_MS;
    let finalCheck;
    while (Date.now() < deadline) {
      const checked = await verifyVersionContract(
        client,
        config,
        state.candidateVersion,
        state.immutableImage,
        state.runtimeEnvSha256,
      );
      const candidate = findVersion(checked.snapshot, state.candidateVersion);
      const positive = checked.snapshot.versions.filter((item) => item.flow > 0);
      if (candidate.flow === 100 && positive.length === 1) {
        finalCheck = checked;
        break;
      }
      await sleep(POLL_INTERVAL_MS);
    }
    if (!finalCheck) fail('Timed out waiting for the promoted CloudBase version', 'CLOUD_PROMOTION_TIMEOUT');
    state.promotion = {
      requestId: response.RequestId || null,
      verifiedAt: new Date().toISOString(),
      candidateFlow: 100,
    };
    writeJsonSecure(file, state);
    process.stdout.write(`CloudBase candidate promoted after digest and environment revalidation: ${state.candidateVersion}\n`);
  } catch (error) {
    if (!promotionRequested) throw error;
    let recovery;
    try {
      recovery = await recoverPromotionFailure(client, config, state);
    } catch (recoveryError) {
      state.promotionFailure = {
        failedAt: new Date().toISOString(),
        failureCode: String(error && error.code || 'CLOUD_PROMOTION_FAILED'),
        recoveryCode: String(recoveryError && recoveryError.code || 'CLOUD_PROMOTION_RECOVERY_HIGH_RISK'),
        highRisk: true,
      };
      writeJsonSecure(file, state);
      throw recoveryError;
    }
    state.promotionFailure = {
      failedAt: new Date().toISOString(),
      failureCode: String(error && error.code || 'CLOUD_PROMOTION_FAILED'),
      highRisk: false,
      recovery,
    };
    writeJsonSecure(file, state);
    throw error;
  }
}

async function rollback(options) {
  const config = cloudConfig();
  const file = statePath(options);
  const state = readState(file);
  if (!state.promotion || state.envId !== config.EnvId || state.serviceName !== config.ServerName) {
    fail('Only the promoted version recorded in this release state can be rolled back', 'RELEASE_STATE_INVALID');
  }
  verifyCandidateOriginState(state, config);
  const client = createClient();
  const current = await verifyVersionContract(
    client,
    config,
    state.candidateVersion,
    state.immutableImage,
    state.runtimeEnvSha256,
  );
  const candidate = findVersion(current.snapshot, state.candidateVersion);
  if (candidate.flow !== 100) fail('Refusing rollback because the recorded candidate is not the current 100% version');
  const response = await client.SubmitServerRollback({
    ...config,
    CurrentVersionName: state.candidateVersion,
    RollbackVersionName: state.stableVersion,
    OperatorRemark: `sample-only automatic rollback ${String(process.env.GITHUB_SHA || '').slice(0, 40)}`,
  });
  const taskId = Number(response.TaskId);
  if (!Number.isInteger(taskId) || taskId <= 0) fail('CloudBase did not return a rollback task ID');
  const deadline = Date.now() + DEFAULT_TIMEOUT_MS;
  let restored = false;
  while (Date.now() < deadline) {
    const taskResponse = await client.DescribeServerManageTask({ ...config, TaskId: taskId });
    const task = taskResponse.Task;
    if (task && (task.Status === 'failed' || (task.Steps || []).some((step) => step.Status === 'failed'))) {
      fail('CloudBase rollback failed', 'CLOUD_ROLLBACK_FAILED');
    }
    const snapshot = await getCloudSnapshot(client, config);
    const stable = snapshot.versions.find((item) => item.versionName === state.stableVersion);
    const positive = snapshot.versions.filter((item) => item.flow > 0);
    if (stable && stable.flow === 100 && positive.length === 1) {
      restored = true;
      break;
    }
    await sleep(POLL_INTERVAL_MS);
  }
  if (!restored) fail('Timed out waiting for CloudBase rollback', 'CLOUD_ROLLBACK_TIMEOUT');
  state.rollback = { taskId, requestId: response.RequestId || null, verifiedAt: new Date().toISOString() };
  writeJsonSecure(file, state);
  process.stdout.write(`CloudBase rollback restored stable version: ${state.stableVersion}\n`);
}

function assertRollbackSnapshot(state, snapshot) {
  const stable = findVersion(snapshot, state.stableVersion);
  const candidate = findVersion(snapshot, state.candidateVersion);
  if (!isOnlyVersionAt100(snapshot, state.stableVersion)
      || stable.image !== state.stableImage || candidate.flow !== 0) {
    fail('CRITICAL: unable to prove the previous stable version owns 100% traffic', 'CLOUD_ROLLBACK_VERIFICATION_FAILED');
  }
  return { stable, candidate };
}

async function verifyRollback(options) {
  const config = cloudConfig();
  const state = readState(statePath(options));
  if (!state.rollback || !state.promotion || state.envId !== config.EnvId || state.serviceName !== config.ServerName) {
    fail('Rollback verification requires the exact promoted release state', 'RELEASE_STATE_INVALID');
  }
  verifyCandidateOriginState(state, config);
  const snapshot = await getCloudSnapshot(createClient(), config);
  assertRollbackSnapshot(state, snapshot);
  state.rollback.verifiedAgainAt = new Date().toISOString();
  writeJsonSecure(statePath(options), state);
  process.stdout.write(`CloudBase rollback independently reverified stable version: ${state.stableVersion}\n`);
}

function selfTest() {
  const left = { B: '2', A: '1', Nested: { Z: true, A: false } };
  const right = { Nested: { A: false, Z: true }, A: '1', B: '2' };
  if (canonicalJson(left) !== canonicalJson(right) || hashObject(left) !== hashObject(right)) {
    fail('Canonical environment hashing is unstable');
  }
  const image = assertImmutableImage(`ccr.ccs.tencentyun.com/example/app@sha256:${'a'.repeat(64)}`);
  if (image.digest !== `sha256:${'a'.repeat(64)}`) fail('Immutable image parser is unstable');
  process.stdout.write('CloudBase release helper self-test passed.\n');
}

async function main() {
  const { action, options } = parseArgs(process.argv.slice(2));
  if (action === 'self-test') return selfTest();
  if (action === 'deploy') return deploy(options);
  if (action === 'verify') return verify(options);
  if (action === 'promote') return promote(options);
  if (action === 'rollback') return rollback(options);
  if (action === 'verify-rollback') return verifyRollback(options);
  fail('Action must be self-test, deploy, verify, promote, rollback, or verify-rollback', 'RELEASE_ARGUMENT_INVALID');
}

if (require.main === module) {
  main().catch((error) => {
    const code = /^[A-Z0-9_.-]+$/.test(String(error && error.code || ''))
      ? String(error.code)
      : 'CLOUDBASE_RELEASE_FAILED';
    const requestId = String(error && (error.requestId || error.RequestId) || '');
    const suffix = /^[A-Za-z0-9-]{8,128}$/.test(requestId) ? ` requestId=${requestId}` : '';
    const severity = code === 'CLOUD_PROMOTION_RECOVERY_HIGH_RISK' ? 'CRITICAL ' : '';
    process.stderr.write(`${severity}CloudBase release failed: ${code}${suffix}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  assertImmutableImage,
  assertRollbackSnapshot,
  buildFlowReleaseRequest,
  canonicalJson,
  deriveTrustedCandidateOrigin,
  hashObject,
  parseRemoteEnv,
  parseRuntimeEnv,
  isOnlyVersionAt100,
  recoverPromotionFailure,
  releaseSmokeContract,
  selfTest,
  verifyCandidateOriginState,
  verifyZeroTraffic,
};
