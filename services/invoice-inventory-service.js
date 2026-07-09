const request = require('./request');

function listInventory() {
  return request({
    path: '/v1/invoice-inventory',
    method: 'GET'
  });
}

module.exports = {
  listInventory
};
