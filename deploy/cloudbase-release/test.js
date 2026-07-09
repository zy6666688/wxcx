'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  assertImmutableImage,
  assertRollbackSnapshot,
  buildFlowReleaseRequest,
  canonicalJson,
  deriveTrustedCandidateOrigin,
  hashObject,
  parseRuntimeEnv,
  isOnlyVersionAt100,
  recoverPromotionFailure,
  releaseSmokeContract,
  selfTest,
  verifyZeroTraffic,
} = require('./index');

const digest = `sha256:${'a'.repeat(64)}`;
const image = `ccr.ccs.tencentyun.com/example/app@${digest}`;
const smokeIssuedAt = new Date(Date.now() - 60 * 1000);
const smokeCredential = {
  credentialId: 'abcdefghijklmnopqrstuvwx',
  accountId: 'release-smoke-abcdefghijklmnopqrstuvwx',
  issuedAt: smokeIssuedAt.toISOString(),
  expiresAt: new Date(smokeIssuedAt.getTime() + 4 * 60 * 60 * 1000).toISOString(),
  passwordSha256: 'c'.repeat(64),
};
const runtimeEnv = {
  NODE_ENV: 'production',
  DEPLOYMENT_TARGET: 'wechat_cloudrun',
  PRODUCT_MODE: 'sample_only',
  BUILD_CHANNEL: 'production_sample_only',
  RELEASE_IMAGE_DIGEST: digest,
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
  PGSSLROOTCERT: '/app/server/production-evidence/runtime-ca/postgres-ca.pem',
  REDIS_CA_FILE: '/app/server/production-evidence/runtime-ca/redis-ca.pem',
  DATABASE_URL: 'postgres://redacted',
  RELEASE_SMOKE_CREDENTIAL_ID: smokeCredential.credentialId,
  RELEASE_SMOKE_ACCOUNT_ID: smokeCredential.accountId,
  RELEASE_SMOKE_ISSUED_AT: smokeCredential.issuedAt,
  RELEASE_SMOKE_EXPIRES_AT: smokeCredential.expiresAt,
  RELEASE_SMOKE_PASSWORD_SHA256: smokeCredential.passwordSha256,
  RELEASE_SMOKE_CONTRACT_SHA256: hashObject(smokeCredential),
};

process.env.CLOUDBASE_CANDIDATE_ORIGIN_TEMPLATE = 'https://{version}.{service}.{env}.candidate.example.com';
process.env.CLOUDBASE_CANDIDATE_HOST_SUFFIX = 'candidate.example.com';
process.env.PUBLIC_API_HOST = 'api.example.com';
process.env.ADMIN_HOST = 'admin.example.com';

function fakeClient({ candidateFlow = 0, stableFlow = 100, env = runtimeEnv } = {}) {
  return {
    async DescribeCloudRunServerDetail() {
      return {
        OnlineVersionInfos: [
          { VersionName: 'stable-v1', ImageUrl: 'registry/stable@sha256:' + 'b'.repeat(64), FlowRatio: String(stableFlow) },
          { VersionName: 'candidate-v2', ImageUrl: image, FlowRatio: String(candidateFlow) },
        ],
      };
    },
    async DescribeReleaseOrder() {
      return {
        IsExist: true,
        ReleaseOrderInfo: {
          CurrentVersion: { VersionName: 'stable-v1' },
          ReleaseVersion: { VersionName: 'candidate-v2' },
        },
      };
    },
    async DescribeVersionDetail() {
      return { Port: 8787, EnvParams: canonicalJson(env) };
    },
  };
}

async function run() {
  selfTest();
  assert.equal(assertImmutableImage(image).digest, digest);
  assert.equal(releaseSmokeContract(runtimeEnv).credentialId, smokeCredential.credentialId);
  const candidateOrigin = deriveTrustedCandidateOrigin({
    candidateVersion: 'candidate-v2',
    serviceName: 'service',
    envId: 'env',
  });
  assert.equal(candidateOrigin.candidateOrigin, 'https://candidate-v2.service.env.candidate.example.com');
  assert.throws(() => deriveTrustedCandidateOrigin({
    candidateVersion: 'candidate-v2',
    serviceName: 'service',
    envId: 'env',
  }, {
    CLOUDBASE_CANDIDATE_ORIGIN_TEMPLATE: 'https://{version}.attacker.example',
    CLOUDBASE_CANDIDATE_HOST_SUFFIX: 'candidate.example.com',
  }), (error) => error.code === 'CLOUD_CANDIDATE_ORIGIN_INVALID');
  const releaseRequest = buildFlowReleaseRequest(
    { EnvId: 'env', ServerName: 'service' },
    { candidateVersion: 'candidate-v2' },
  );
  assert.deepEqual(releaseRequest, {
    EnvId: 'env',
    ServerName: 'service',
    GrayType: 'FLOW',
    TrafficType: '',
    VersionFlowItems: [{
      VersionName: 'candidate-v2',
      FlowRatio: 100,
      Priority: 0,
      IsDefaultPriority: true,
    }],
    GrayFlowRatio: 100,
    OperatorRemark: 'sample-only promote ',
  });
  assert.equal(Object.hasOwn(releaseRequest, 'CloseGrayRelease'), false);
  assert.equal(isOnlyVersionAt100({ versions: [
    { versionName: 'stable-v1', flow: 100 },
    { versionName: 'candidate-v2', flow: 0 },
  ] }, 'stable-v1'), true);
  assert.equal(isOnlyVersionAt100({ versions: [
    { versionName: 'stable-v1', flow: 50 },
    { versionName: 'candidate-v2', flow: 50 },
  ] }, 'stable-v1'), false);
  const rollbackState = {
    stableVersion: 'stable-v1',
    stableImage: 'registry/stable@sha256:' + 'b'.repeat(64),
    candidateVersion: 'candidate-v2',
  };
  assertRollbackSnapshot(rollbackState, { versions: [
    { versionName: 'stable-v1', image: rollbackState.stableImage, flow: 100 },
    { versionName: 'candidate-v2', image, flow: 0 },
  ] });
  assert.throws(() => assertRollbackSnapshot(rollbackState, { versions: [
    { versionName: 'stable-v1', image: rollbackState.stableImage, flow: 0 },
    { versionName: 'candidate-v2', image, flow: 100 },
  ] }), (error) => error.code === 'CLOUD_ROLLBACK_VERIFICATION_FAILED');
  assert.throws(() => assertRollbackSnapshot(rollbackState, { versions: [
    { versionName: 'stable-v1', image: 'registry/stable@sha256:' + 'd'.repeat(64), flow: 100 },
    { versionName: 'candidate-v2', image, flow: 0 },
  ] }), (error) => error.code === 'CLOUD_ROLLBACK_VERIFICATION_FAILED');

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudbase-release-test-'));
  const envFile = path.join(directory, 'runtime.env');
  fs.writeFileSync(envFile, Object.entries(runtimeEnv).map(([key, value]) => `${key}=${value}\n`).join(''));
  assert.deepEqual(parseRuntimeEnv(envFile), Object.fromEntries(Object.entries(runtimeEnv).sort()));

  const state = {
    candidateVersion: 'candidate-v2',
    stableVersion: 'stable-v1',
    immutableImage: image,
    runtimeEnvSha256: hashObject(runtimeEnv),
    ...candidateOrigin,
  };
  await verifyZeroTraffic(fakeClient(), { EnvId: 'env', ServerName: 'service' }, state);
  await assert.rejects(
    verifyZeroTraffic(fakeClient({ candidateFlow: 1, stableFlow: 99 }), { EnvId: 'env', ServerName: 'service' }, state),
    (error) => error.code === 'CLOUD_TRAFFIC_NOT_ZERO',
  );
  await assert.rejects(
    verifyZeroTraffic(fakeClient(), { EnvId: 'env', ServerName: 'service' }, {
      ...state,
      candidateOrigin: 'https://candidate-v2.attacker.example',
    }),
    (error) => error.code === 'CLOUD_CANDIDATE_ORIGIN_MISMATCH',
  );
  await assert.rejects(
    verifyZeroTraffic(fakeClient({ env: { ...runtimeEnv, PRODUCT_MODE: 'full' } }), { EnvId: 'env', ServerName: 'service' }, state),
    (error) => error.code === 'CLOUD_VERSION_ENV_MISMATCH',
  );

  let rollbackCalls = 0;
  const recoveryClient = {
    rollbackStarted: false,
    async DescribeCloudRunServerDetail() {
      return { OnlineVersionInfos: this.rollbackStarted
        ? [
          { VersionName: 'stable-v1', ImageUrl: 'registry/stable@sha256:' + 'b'.repeat(64), FlowRatio: '100' },
          { VersionName: 'candidate-v2', ImageUrl: image, FlowRatio: '0' },
        ]
        : [
          { VersionName: 'stable-v1', ImageUrl: 'registry/stable@sha256:' + 'b'.repeat(64), FlowRatio: '0' },
          { VersionName: 'candidate-v2', ImageUrl: image, FlowRatio: '100' },
        ] };
    },
    async DescribeReleaseOrder() { return { IsExist: false }; },
    async SubmitServerRollback(request) {
      rollbackCalls += 1;
      assert.equal(request.CurrentVersionName, 'candidate-v2');
      assert.equal(request.RollbackVersionName, 'stable-v1');
      this.rollbackStarted = true;
      return { TaskId: 7, RequestId: 'rollback-request' };
    },
    async DescribeServerManageTask() { return { Task: { Status: 'success', Steps: [] } }; },
  };
  const recovery = await recoverPromotionFailure(
    recoveryClient,
    { EnvId: 'env', ServerName: 'service' },
    { stableVersion: 'stable-v1', candidateVersion: 'candidate-v2' },
    { timeoutMs: 100, pollIntervalMs: 0 },
  );
  assert.equal(recovery.action, 'rolled_back');
  assert.equal(recovery.stableFlowVerified, true);
  assert.equal(rollbackCalls, 1);

  const alreadyStable = await recoverPromotionFailure(
    fakeClient(),
    { EnvId: 'env', ServerName: 'service' },
    { stableVersion: 'stable-v1', candidateVersion: 'candidate-v2' },
  );
  assert.equal(alreadyStable.action, 'not_required');

  await assert.rejects(
    recoverPromotionFailure({
      async DescribeCloudRunServerDetail() { throw new Error('control plane unavailable'); },
      async DescribeReleaseOrder() { throw new Error('control plane unavailable'); },
      async SubmitServerRollback() { throw new Error('rollback unavailable'); },
    }, { EnvId: 'env', ServerName: 'service' }, {
      stableVersion: 'stable-v1', candidateVersion: 'candidate-v2',
    }),
    (error) => error.code === 'CLOUD_PROMOTION_RECOVERY_HIGH_RISK',
  );

  fs.rmSync(directory, { recursive: true, force: true });
  process.stdout.write('CloudBase release contract tests passed.\n');
}

run().catch((error) => {
  process.stderr.write(`CloudBase release contract test failed: ${error && error.code || 'ASSERTION_FAILED'}\n`);
  process.exitCode = 1;
});
