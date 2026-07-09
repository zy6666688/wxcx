const decorator = require('./invoice-request-decorator-runtime');
const factory = require('./invoice-request-factory-runtime');
const normalizer = require('./invoice-request-normalizer');

module.exports = {
  ...decorator,
  ...factory,
  ...normalizer
};
