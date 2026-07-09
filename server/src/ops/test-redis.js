const { checkRedis, closeRedisClients } = require('../redis-health');

async function main() {
  const result = await checkRedis();
  const output = result.configured ? result : {
    ...result,
    skipped: process.env.REQUIRE_EXTERNAL_TESTS !== '1'
  };
  console.log(JSON.stringify(output, null, 2));
  if (!result.configured && process.env.REQUIRE_EXTERNAL_TESTS !== '1') return;
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(closeRedisClients);
