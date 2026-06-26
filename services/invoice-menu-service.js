const request = require('./request');
const { DEFAULT_INVOICE_MENU_CATEGORIES } = require('../utils/invoice-menu-config');

async function getInvoiceMenu() {
  return request({
    path: '/v1/invoice-menu',
    method: 'GET'
  });
}

module.exports = {
  DEFAULT_INVOICE_MENU_CATEGORIES,
  getInvoiceMenu
};
