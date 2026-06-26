'use strict';

const {
  getTaxStandardSnapshot,
  validateTaxStandardConfig
} = require('../../utils/tax-standard-config');

function getTaxStandards() {
  validateTaxStandardConfig();
  return getTaxStandardSnapshot();
}

module.exports = {
  getTaxStandards
};
