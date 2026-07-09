const {
  cleanupExpiredHotData
} = require('../repositories/postgres-hot-repository');
const { closePostgresStore } = require('../db/postgres-store');

function positiveInteger(value, fallback, maximum) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, maximum);
}

async function main() {
  const result = await cleanupExpiredHotData({
    batchSize: positiveInteger(process.env.HOT_DATA_CLEANUP_BATCH_SIZE, 10000, 10000),
    outboxRetentionDays: positiveInteger(process.env.OUTBOX_RETENTION_DAYS, 30, 3650)
  });
  console.log(JSON.stringify({ ok: true, ...result }, null, 2));
}

main()
  .catch((error) => {
    console.error(JSON.stringify({
      ok: false,
      code: error.code || 'HOT_DATA_CLEANUP_FAILED',
      message: error.message
    }));
    process.exitCode = 1;
  })
  .finally(closePostgresStore);
