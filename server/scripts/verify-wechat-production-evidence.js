'use strict';

const { inspectWechatProductionEvidence } = require('../src/wechat-production-evidence');

const result = inspectWechatProductionEvidence();
console.log(JSON.stringify(result, null, 2));
if (!result.ok) process.exitCode = 1;
