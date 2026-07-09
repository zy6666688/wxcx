'use strict';

const { isSampleOnlyBuild } = require('./runtime-artifact-contract');

module.exports = isSampleOnlyBuild()
  ? require('./sample-only-tenant-preferences-service')
  : require('./tenant-ops-service');
