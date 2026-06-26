const STORAGE_KEY = 'invoice_seller_profile_v1';
const request = require('./request');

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
    defaultBusinessScenario: 'normal'
  };
}

async function getProfile() {
  const result = await request({
    path: '/v1/tenant/seller-profile',
    method: 'GET'
  });
  if (result.profile) {
    wx.setStorageSync(STORAGE_KEY, result.profile);
    return result.profile;
  }
  return null;
}

module.exports = {
  createEmptyProfile,
  getProfile
};
