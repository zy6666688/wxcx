const decorator = require('./invoice-request-decorator');
const factory = require('./invoice-request-factory');
const normalizer = require('./invoice-request-normalizer');

module.exports = {
  ...decorator,
  ...factory,
  ...normalizer
};
