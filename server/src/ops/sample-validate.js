const { collectSampleTemplateStatus } = require('../sample-template-service');

const result = collectSampleTemplateStatus();
console.log(JSON.stringify(result, null, 2));
if (!result.ok) process.exitCode = 1;
