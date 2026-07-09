const request = require('./request');

function getPreferences() {
  return request({
    path: '/v1/tenant/preferences',
    method: 'GET'
  });
}

function savePreferences(input = {}) {
  return request({
    path: '/v1/tenant/preferences',
    method: 'PUT',
    data: input
  });
}

module.exports = {
  getPreferences,
  savePreferences
};
