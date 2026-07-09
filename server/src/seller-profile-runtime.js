'use strict';

const { isSampleOnlyBuild } = require('./runtime-artifact-contract');

module.exports = isSampleOnlyBuild()
  ? require('./sample-only-seller-profile-service')
  : require('./seller-profile-service');
