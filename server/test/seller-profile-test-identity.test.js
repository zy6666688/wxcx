const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seller-profile-test-'));
process.env.DATA_FILE = path.join(dir, 'store.json');
process.env.STORAGE_BACKEND = 'json';
process.env.NODE_ENV = 'development';
process.env.PRODUCT_MODE = 'full';
process.env.TAX_PORTAL_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');

const { getSellerProfile, saveSellerProfile } = require('../src/seller-profile-service');

async function run() {
  const profile = await getSellerProfile('tenant-test');
  assert.equal(profile, null);

  const saved = await saveSellerProfile('tenant-test', {
    companyName: '正式销售方有限公司',
    taxNumber: '913200000000000001',
    address: '南京市测试路1号',
    phone: '025-88886666',
    bankName: '招商银行南京分行',
    bankAccount: '6214830210000000000',
    payee: '测试收款人',
    reviewer: '测试复核人',
    drawer: '测试开票人',
    taxpayerType: 'general',
    industry: '现代服务',
    taxRegion: '江苏南京',
    taxMethod: 'general',
    defaultInvoiceMedium: 'digital',
    defaultInvoiceKind: 'normal',
    defaultBusinessScenario: 'normal',
    taxPortalLogin: {
      account: 'full-mode-tax-account',
      portalUrl: 'https://tax.example.test/login',
      region: 'jiangsu',
      loginMode: 'password_sms',
      password: 'full-mode-secret'
    }
  });
  assert.equal(saved.companyName, '正式销售方有限公司');
  assert.equal(saved.sellerProfileReady, true);
  assert.equal(saved.verificationStatus, 'approved');
  assert.equal(saved.taxPortalLogin.account, 'full-mode-tax-account');
  assert.equal(saved.taxPortalLogin.hasPassword, true);
  assert.deepEqual(saved.blockingFields, []);

  const reread = await getSellerProfile('tenant-test');
  assert.equal(reread.isTestProfile, undefined);
  assert.equal(reread.companyName, '正式销售方有限公司');
  assert.equal(reread.taxPortalLogin.account, 'full-mode-tax-account');
  assert.equal(reread.taxPortalLogin.hasPassword, true);
}

run().then(() => {
  console.log('seller profile test identity passed');
});
