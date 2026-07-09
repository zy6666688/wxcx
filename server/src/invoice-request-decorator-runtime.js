'use strict';

const { isSampleOnlyBuild } = require('./runtime-artifact-contract');

module.exports = isSampleOnlyBuild()
  ? require('./sample-only-invoice-request-decorator')
  : require('./invoice-request-decorator');
