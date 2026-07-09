'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.PRODUCT_MODE = 'sample_only';
const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'seller-authority-'));
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';

const { assertNoClientSellerFields } = require('../src/routes/client-routes');
const { buildRequest } = require('../src/invoice-request-factory');
const { freezeInvoiceRequestSnapshot } = require('../src/invoice-request-contract-service');
const { resubmitClientRequest, supplementClientRequest } = require('../src/invoice-request-builder');
const { updateBusinessState } = require('../src/repositories/business-repository');
const { resolveSellerContextInStore, saveSellerProfileInStore } = require('../src/seller-profile-service');

function profile(companyName = '待审核销售方有限公司') {
  return {
    companyName,
    taxNumber: '91320594MA21AUTH01',
    address: '苏州市测试路1号',
    phone: '0512-88886666',
    bankName: '测试银行',
    bankAccount: '6222000000000000000',
    payee: '收款人',
    reviewer: '复核人',
    drawer: '开票人',
    taxpayerType: 'general',
    industry: '生产生活服务',
    taxRegion: '江苏苏州',
    taxMethod: 'general',
    defaultInvoiceMedium: 'digital',
    defaultInvoiceKind: 'normal',
    defaultBusinessScenario: 'normal'
  };
}

function pendingApplication(id = 'initial-1') {
  return {
    id,
    tenantId: 'tenant-authority',
    accountId: 'account-authority',
    kind: 'initial',
    status: 'pending',
    requestedProfile: profile(),
    updatedAt: new Date().toISOString()
  };
}

function requestInput(entryMode = 'manual') {
  return {
    entryMode,
    invoiceType: '数电票（普通）',
    invoiceMedium: 'digital',
    invoiceKind: 'normal',
    businessScenario: 'normal',
    buyer: { companyName: '购买方有限公司', taxNumber: '91320594MA21BUY001' },
    buyerMeta: {
      headerType: 'company',
      verified: true,
      selectedCompanyId: '91320594MA21BUY001',
      sourceLabel: '测试企业查询',
      matchStatus: '已选择：购买方有限公司',
      verifiedAt: new Date().toISOString()
    },
    items: [{
      name: '*现代服务*技术服务',
      unit: '项',
      quantity: 1,
      unitPrice: 106,
      taxRate: '6%',
      taxClassificationCode: '3040603990000000000',
      taxClassificationName: '生产生活服务'
    }],
    totalAmount: '106.00'
  };
}

const identity = { tenantId: 'tenant-authority', accountId: 'account-authority' };
const store = {
  sellerProfiles: {
    'tenant-authority': { ...profile('历史未核验销售方有限公司'), tenantId: 'tenant-authority' }
  },
  sellerProfileChangeRequests: [pendingApplication()],
  invoiceRequests: [],
  executionPermits: [],
  automationCapabilities: [],
  taxMappings: {},
  tenantSettings: {}
};

const pending = resolveSellerContextInStore(store, identity.tenantId);
assert.equal(pending.verification.status, 'pending');
assert.equal(pending.verification.source, 'initial_application');
assert.equal(pending.seller.companyName, '待审核销售方有限公司');

const legacyOnly = resolveSellerContextInStore({
  sellerProfiles: store.sellerProfiles,
  sellerProfileChangeRequests: []
}, identity.tenantId);
assert.equal(legacyOnly.verification.status, 'missing');
assert.equal(legacyOnly.verification.reason, 'approved_evidence_missing');
assert.equal(legacyOnly.seller, null);
assert.equal(legacyOnly.prefillProfile.companyName, '历史未核验销售方有限公司');

const draft = buildRequest(store, identity, requestInput());
assert.equal(draft.status, 'draft');
assert.equal(draft.productMode, 'sample_only');
assert.equal(draft.seller.companyName, '待审核销售方有限公司');
assert.equal(draft.sellerVerification.status, 'pending');
assert.equal(draft.sellerSourceId, 'initial-1');
assert.equal(draft.sellerSourceHash.length, 64);
assert.equal(draft.sampleSnapshot.productMode, 'sample_only');
assert.equal(draft.sampleSnapshot.revision, draft.sampleRevision);
assert.equal(draft.sampleSnapshot.snapshotHash.length, 64);
assert.match(draft.sampleSnapshot.watermarkText, /主体未核验/);

freezeInvoiceRequestSnapshot(store, draft);
assert.equal(draft.executionDecision.mode, 'unavailable');
assert.ok(draft.executionDecision.reasonCodes.includes('SELLER_PROFILE_UNVERIFIED'));
assert.equal(draft.sampleSnapshot.sellerSourceHash, draft.sellerSourceHash);
assert.equal(draft.executionDecision.sampleSnapshotHash, draft.sampleSnapshot.snapshotHash);

assert.throws(
  () => buildRequest(store, identity, requestInput('scan_order')),
  (error) => error.code === 'SELLER_PROFILE_UNVERIFIED' && error.statusCode === 403
);

store.sellerProfiles[identity.tenantId] = {
  ...profile('已核验销售方有限公司'),
  tenantId: identity.tenantId,
  verificationStatus: 'approved'
};
store.sellerProfileChangeRequests.push({
  ...pendingApplication('change-1'),
  kind: 'change',
  requestedProfile: profile('待变更销售方有限公司')
});
const approved = resolveSellerContextInStore(store, identity.tenantId);
assert.equal(approved.verification.status, 'approved');
assert.equal(approved.seller.companyName, '已核验销售方有限公司');

const credentialStore = {
  sellerProfiles: {
    [identity.tenantId]: {
      ...profile('历史已核验销售方有限公司'),
      verificationStatus: 'approved',
      taxPortalLogin: {
        account: 'historical-tax-account',
        portalUrl: 'https://tax.example.test/login',
        passwordCipher: 'historical-cipher'
      }
    }
  },
  tenantSettings: {},
  automationPolicyEvents: []
};
const savedSampleProfile = saveSellerProfileInStore(credentialStore, identity.tenantId, {
  ...profile('样票版已审核销售方有限公司'),
  verificationStatus: 'approved',
  operator: 'onboarding-reviewer'
});
assert.deepEqual(credentialStore.sellerProfiles[identity.tenantId].taxPortalLogin, {});
assert.equal(Object.hasOwn(savedSampleProfile, 'taxPortalLogin'), false);
assert.equal(Object.hasOwn(resolveSellerContextInStore(credentialStore, identity.tenantId).seller, 'taxPortalLogin'), false);

const approvedDraft = buildRequest(store, identity, requestInput());
freezeInvoiceRequestSnapshot(store, approvedDraft);
assert.equal(approvedDraft.executionDecision.mode, 'capture_only');
assert.equal(approvedDraft.executionDecision.reason, 'PRODUCT_SAMPLE_ONLY');
assert.equal(approvedDraft.executionDecision.realIssueAvailable, false);

for (const field of ['seller', 'sellerTaxpayerType', 'taxMethod', 'taxPortalLogin']) {
  assert.throws(
    () => assertNoClientSellerFields({ [field]: {} }),
    (error) => error.code === 'CLIENT_SELLER_FIELDS_FORBIDDEN'
      && error.statusCode === 400
      && error.fields.includes(field)
  );
}

async function verifyApprovedSellerRefreshOnSave() {
  const supplementDraft = buildRequest({
    ...store,
    sellerProfiles: {
      [identity.tenantId]: { ...profile('历史未核验销售方有限公司'), tenantId: identity.tenantId }
    }
  }, identity, requestInput());
  const resubmitDraft = buildRequest({
    ...store,
    sellerProfiles: {
      [identity.tenantId]: { ...profile('历史未核验销售方有限公司'), tenantId: identity.tenantId }
    }
  }, identity, requestInput());
  freezeInvoiceRequestSnapshot(store, supplementDraft);
  freezeInvoiceRequestSnapshot(store, resubmitDraft);
  const oldSourceHash = supplementDraft.sellerSourceHash;
  const oldRevision = supplementDraft.sampleRevision;

  await updateBusinessState((businessStore) => {
    businessStore.sellerProfiles[identity.tenantId] = {
      ...profile('已核验销售方有限公司'),
      tenantId: identity.tenantId,
      verificationStatus: 'approved'
    };
    businessStore.sellerProfileChangeRequests = store.sellerProfileChangeRequests;
    businessStore.invoiceRequests = [supplementDraft, resubmitDraft];
    return true;
  });

  assert.equal(supplementDraft.sellerVerification.status, 'pending', '审核通过不得静默改写旧样票对象');
  const supplemented = await supplementClientRequest(identity, supplementDraft.id, { remark: '补充后切换核验主体' });
  assert.equal(supplemented.seller.companyName, '已核验销售方有限公司');
  assert.equal(supplemented.sellerVerification.status, 'approved');
  assert.equal(supplemented.sellerVerification.source, 'approved_profile');
  assert.notEqual(supplemented.sellerSourceHash, oldSourceHash);
  assert.ok(supplemented.sampleRevision > oldRevision);
  assert.equal(supplemented.sampleSnapshot.seller.companyName, '已核验销售方有限公司');
  assert.equal(supplemented.executionDecision.mode, 'capture_only');
  assert.equal(supplemented.executionDecision.reason, 'PRODUCT_SAMPLE_ONLY');

  const resubmitted = await resubmitClientRequest(identity, resubmitDraft.id, { remark: '重新提交后切换核验主体' });
  assert.equal(resubmitted.seller.companyName, '已核验销售方有限公司');
  assert.equal(resubmitted.sellerVerification.status, 'approved');
  assert.notEqual(resubmitted.sellerSourceHash, oldSourceHash);
  assert.ok(resubmitted.sampleRevision > oldRevision);
  assert.equal(resubmitted.sampleSnapshot.sellerVerification.status, 'approved');
  assert.equal(resubmitted.executionDecision.mode, 'capture_only');
}

verifyApprovedSellerRefreshOnSave()
  .then(() => console.log('seller authority test passed'))
  .finally(() => fs.rmSync(temporaryDirectory, { recursive: true, force: true }));
