'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const app = JSON.parse(read('app.json'));
const appSource = read('app.js');

assert.ok(app.pages.includes('pages/legal/index'));
assert.match(appSource, /wx\.getDeviceInfo/);
assert.match(appSource, /deviceInfo\.platform === 'devtools'/);

const company = `${read('pages/company-settings/index.js')}\n${read('pages/company-settings/index.wxml')}`;
[
  'agreements_required', 'profile_required', 'subject_pending', 'subject_rejected', 'sample_enabled', 'suspended',
  'business_license', 'taxpayer_status', 'applicant_authorization',
  'companyName', 'taxNumber', 'taxpayerType', 'taxMethod', 'industry', 'taxRegion',
  'defaultInvoiceMedium', 'defaultInvoiceKind', 'defaultBusinessScenario',
  'bankName', 'bankAccount', 'drawer', 'reviewer', 'payee', 'contactName', 'contactPhone'
].forEach((token) => assert.match(company, new RegExp(token), token));
assert.match(company, /onboardingService\.acceptAgreements/);
assert.match(company, /sellerProfileService\.submitChangeRequest/);
assert.match(company, /attachmentService\.uploadAttachment/);
assert.match(company, /onShow\(\)\s*\{\s*if \(this\.preserveDraft\) return;\s*this\.loadPage\(\);/);
assert.match(company, /uploadEvidence\(event\)[\s\S]*this\.preserveDraft = true;/);
assert.match(company, /seller-profile-draft-v1/);
assert.match(company, /wx\.setStorageSync/);
assert.match(company, /wx\.removeStorageSync/);
assert.match(company, /const draft = readDraft\(controlCenterAccess\.accountId\)/);
assert.match(company, /evidence: this\.data\.evidence/);
assert.match(company, /firstMissingRequirement/);
assert.match(company, /PROFILE_CHANGE_FIELDS/);
assert.match(company, /hasProfileChanges/);
assert.match(company, /editingChange && !hasProfileChanges\(form, this\.data\.profile\)/);
assert.match(company, /请先修改企业资料/);
assert.match(company, /wx\.pageScrollTo/);
assert.match(company, /填写内容会自动保存在本机/);
assert.match(company, /company-form-evidence/);
assert.match(company, /licenseOcrService\.recognizeLicense/);
assert.match(company, /审核中，仅可制作样票（非正式发票）/);
assert.match(company, /onboardingService\.getControlCenterAccess/);
assert.match(company, /onboardingService\.setControlCenterPassword/);
assert.match(company, /controlCenterExpanded/);
assert.match(company, /电脑端管理/);
assert.doesNotMatch(company, /版本 \{\{item\.version\}\}|服务端公布|租户标识|对象存储/);
assert.doesNotMatch(company, /passwordHash|scrypt:/i);

const onboardingClient = read('services/onboarding-service.js');
assert.match(onboardingClient, /\/v1\/control-center-access/);
assert.match(onboardingClient, /\/v1\/control-center-access\/password/);

const legal = read('pages/legal/index.js');
assert.match(legal, /TITLES\[documentType\]/);
assert.match(legal, /onboardingService\.getOnboarding/);
assert.match(legal, /document\.url/);
assert.doesNotMatch(legal, /options\.url|decodeURIComponent\(.*url/);

const daily = read('pages/daily/index.js');
assert.match(daily, /onboardingService\.getOnboarding/);
assert.match(daily, /allowedActions\.createManualSample/);
assert.match(daily, /allowedActions\.createScanSample/);
assert.match(daily, /allowedActions\.createBatchSample/);

const invoiceDetail = read('pages/invoice/index.wxml');
assert.match(invoiceDetail, /!sampleOnly && requestDetail\.status === 'issued'/);
assert.match(invoiceDetail, /!sampleOnly && requestDetail\.formalInvoiceUrl/);
assert.match(invoiceDetail, /!sampleOnly && requestDetail\.status === 'issue_failed'/);
assert.match(invoiceDetail, /!sampleOnly && requestDetail\.manualActionRequired/);
assert.match(invoiceDetail, /wx:if="\{\{!sampleOnly\}\}" class="request-file-section"/);

console.log('miniprogram onboarding UI contract test passed');
