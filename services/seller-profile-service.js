const request = require('./request');
const cache = require('./tenant-context-cache');

function createEmptyProfile() {
  return {
    companyName: '',
    taxNumber: '',
    address: '',
    phone: '',
    bankName: '',
    bankAccount: '',
    payee: '',
    reviewer: '',
    drawer: '',
    taxpayerType: 'general',
    industry: '',
    taxRegion: '',
    taxMethod: 'general',
    defaultInvoiceMedium: 'digital',
    defaultInvoiceKind: 'normal',
    defaultBusinessScenario: 'normal',
    taxPortalLogin: {
      account: '',
      region: '',
      loginMode: 'password_sms',
      portalUrl: '',
      passwordEnvKey: ''
    }
  };
}

async function getProfileContext(options = {}) {
  return cache.load('seller-profile', () => request({
    path: '/v1/tenant/seller-profile',
    method: 'GET'
  }), options);
}

async function getProfile() {
  const result = await getProfileContext();
  return {
    ...(result.profile || result.draftProfile || createEmptyProfile()),
    sellerVerification: result.sellerVerification || { status: 'missing', source: 'none' }
  };
}

function listChangeRequests(options = {}) {
  return cache.load('seller-profile-change-requests', () => request({
    path: '/v1/tenant/seller-profile-change-requests',
    method: 'GET'
  }), options);
}

async function submitChangeRequest(data = {}) {
  const result = await request({
    path: '/v1/tenant/seller-profile-change-requests',
    method: 'POST',
    data
  });
  cache.invalidate('onboarding');
  cache.invalidate('seller-profile');
  cache.invalidate('seller-profile-change-requests');
  return result;
}

module.exports = {
  createEmptyProfile,
  getProfile,
  getProfileContext,
  listChangeRequests,
  submitChangeRequest
};
