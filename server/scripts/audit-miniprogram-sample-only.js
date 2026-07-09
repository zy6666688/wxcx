'use strict';

const {
  auditPackage,
  parseArguments
} = require('./miniprogram-sample-only-package');

function main() {
  const args = parseArguments();
  const report = auditPackage({
    inputRoot: args.input,
    contractFile: args.contract,
    verifyManifest: true
  });
  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(JSON.stringify({
      ok: false,
      code: error.code || 'MINIPROGRAM_SAMPLE_ONLY_AUDIT_FAILED',
      message: error.message,
      details: error.details || {}
    }, null, 2));
    process.exitCode = 1;
  }
}

module.exports = { main };
