'use strict';

const { isSampleOnlyBuild } = require('./runtime-artifact-contract');

module.exports = isSampleOnlyBuild()
  ? require('./sample-only-batch-service')
  : require('./batch-service');
