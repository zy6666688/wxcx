const assert = require('node:assert/strict');

async function run() {
  process.env.NODE_ENV = 'production';
  process.env.TAX_PORTAL_SECRET_PROVIDER = 'tencent_kms';
  process.env.TENCENTCLOUD_REGION = 'ap-shanghai';
  process.env.TENCENTCLOUD_SECRET_ID = 'test-secret-id';
  process.env.TENCENTCLOUD_SECRET_KEY = 'test-secret-key';
  process.env.TAX_PORTAL_KMS_KEY_ID = 'kms-test-key';
  process.env.TAX_PORTAL_KMS_ENCRYPTED_DATA_KEY = 'test-encrypted-data-key';
  process.env.TAX_PORTAL_KMS_ENCRYPTION_CONTEXT = JSON.stringify({
    purpose: 'tax-portal-credentials',
    environment: 'production'
  });

  const service = require('../src/tax-portal-secret-service');
  let decryptCalls = 0;
  const status = await service.initializeSecretProvider({
    required: true,
    client: {
      async Decrypt(input) {
        decryptCalls += 1;
        assert.equal(input.CiphertextBlob, 'test-encrypted-data-key');
        assert.equal(input.EncryptionContext, process.env.TAX_PORTAL_KMS_ENCRYPTION_CONTEXT);
        return {
          KeyId: 'kms-test-key',
          Plaintext: Buffer.alloc(32, 7).toString('base64'),
          RequestId: 'request-id-must-not-be-persisted'
        };
      }
    }
  });

  assert.equal(status.productionReady, true);
  assert.equal(status.code, 'TAX_PORTAL_KMS_READY');
  assert.equal(status.keyConfigured, true);
  assert.equal(status.encryptionContextValid, true);
  assert.equal(JSON.stringify(status).includes('request-id-must-not-be-persisted'), false);
  const cipher = service.encryptPassword('tax-password');
  assert.match(cipher, /^v2:/);
  assert.equal(service.decryptPassword(cipher), 'tax-password');
  const cachedStatus = await service.getSecretProviderStatus();
  assert.equal(cachedStatus.productionReady, true);
  assert.equal(decryptCalls, 1);

  console.log('腾讯云 KMS 信封加密测试通过：真实适配面、KeyId 绑定、内存 DEK 与 v2 密文均正常。');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
