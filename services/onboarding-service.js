const request = require('./request');
const cache = require('./tenant-context-cache');

function getOnboarding(options = {}) {
  return cache.load('onboarding', () => request({
    path: '/v1/onboarding',
    method: 'GET'
  }), options);
}

async function acceptAgreements(documents = []) {
  const result = await request({
    path: '/v1/onboarding/agreements/accept',
    method: 'POST',
    data: {
      documents: documents.map(({ documentType, version, sha256 }) => ({
        documentType,
        version,
        sha256
      }))
    }
  });
  cache.invalidate('onboarding');
  return result;
}

function getControlCenterAccess() {
  return request({ path: '/v1/control-center-access', method: 'GET' });
}

function setControlCenterPassword(password) {
  return request({
    path: '/v1/control-center-access/password',
    method: 'POST',
    data: { password }
  });
}

module.exports = {
  acceptAgreements,
  getControlCenterAccess,
  getOnboarding,
  setControlCenterPassword
};
