const config = require('../config');

async function scan(buffer, name) {
  const response = await fetch(config.clamAvUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(name)
    },
    body: buffer
  });
  const data = await response.json().catch(() => ({}));
  return {
    ok: response.ok,
    statusCode: response.status,
    data
  };
}

async function main() {
  if (!config.clamAvUrl) {
    const skipped = {
      ok: true,
      skipped: true,
      reason: 'CLAMAV_URL 未配置'
    };
    console.log(JSON.stringify(skipped, null, 2));
    if (process.env.REQUIRE_EXTERNAL_TESTS === '1') process.exitCode = 1;
    return;
  }
  const clean = await scan(Buffer.from('invoice preproduction clean probe'), 'clean.txt');
  const eicar = await scan(Buffer.from(
    'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'
  ), 'eicar.txt');
  const result = {
    ok: clean.ok && clean.data.clean !== false && !eicar.ok && eicar.data.clean === false,
    clean,
    reject: eicar
  };
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
