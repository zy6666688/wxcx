const { getSecretProviderStatus } = require('../tax-portal-secret-service');

async function main() {
  const status = await getSecretProviderStatus();
  console.log(JSON.stringify(status, null, 2));
  if (!status.productionReady) process.exitCode = 1;
}

main().catch((error) => {
  console.error(JSON.stringify({
    productionReady: false,
    code: error.code || 'TAX_PORTAL_KMS_PROBE_FAILED',
    message: error.message
  }, null, 2));
  process.exitCode = 1;
});
