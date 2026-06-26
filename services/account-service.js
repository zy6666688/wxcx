const LEGACY_ACCOUNT_KEY = 'invoice_demo_account_id_v1';
const DEVICE_KEY = 'invoice_device_id_v1';

function createAccountId() {
  return `demo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function getLegacyAccountId() {
  return wx.getStorageSync(LEGACY_ACCOUNT_KEY) || '';
}

function getDeviceId() {
  let deviceId = wx.getStorageSync(DEVICE_KEY);
  if (!deviceId) {
    deviceId = createAccountId().replace(/^demo_/, 'device_');
    wx.setStorageSync(DEVICE_KEY, deviceId);
  }
  return deviceId;
}

module.exports = {
  getDeviceId,
  getLegacyAccountId
};
