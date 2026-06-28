'use strict';

const { buildInvoiceSchema } = require('../../utils/invoice-schema');

function getInvoiceSchema(input = {}) {
  return {
    schema: buildInvoiceSchema({
      invoiceType: input.invoiceType,
      businessScenario: input.businessScenario
    })
  };
}

module.exports = {
  getInvoiceSchema
};
