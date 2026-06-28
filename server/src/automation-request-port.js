'use strict';

const {
  applyIssuerAutomationResult,
  getIssuerAutomationPayload
} = require('./invoice-request-automation-payload');

module.exports = {
  applyAutomationResult: applyIssuerAutomationResult,
  getAutomationPayload: getIssuerAutomationPayload
};
