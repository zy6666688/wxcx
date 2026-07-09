'use strict';

const {
  buildPackage,
  parseArguments
} = require('./miniprogram-sample-only-package');

function main() {
  const args = parseArguments();
  const report = buildPackage({
    outputRoot: args.output,
    apiBaseUrl: args['api-base-url'],
    wechatAppId: args['wechat-app-id'] || process.env.WECHAT_APP_ID,
    contractFile: args.contract,
    generatedAt: args['generated-at']
  });
  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(JSON.stringify({
      ok: false,
      code: error.code || 'MINIPROGRAM_SAMPLE_ONLY_BUILD_FAILED',
      message: error.message,
      details: error.details || {}
    }, null, 2));
    process.exitCode = 1;
  }
}

module.exports = { main };
