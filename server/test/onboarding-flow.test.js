const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');

const temporaryDirectory = path.join(os.tmpdir(), `onboarding-flow-${Date.now()}`);
const legalDocumentsFile = path.join(temporaryDirectory, 'legal-documents.json');
const taxCatalogFile = path.join(temporaryDirectory, 'tax-classification-catalog.json');
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';
process.env.ADMIN_KEY = 'test-admin-key';
process.env.AUTH_MODE = 'demo';
process.env.FILE_SCAN_MODE = 'disabled';
process.env.LEGAL_DOCUMENTS_FILE = legalDocumentsFile;
process.env.PRODUCT_MODE = 'sample_only';
process.env.INVOICE_ENTRY_TOKEN_SECRET = 'onboarding-entry-token-secret-32-bytes';
process.env.TAX_CLASSIFICATION_CATALOG_FILE = taxCatalogFile;
process.env.LOCAL_STORAGE_DIR = path.join(temporaryDirectory, 'objects');

const { createServer } = require('../src/server');
const { readStore, updateStore } = require('../src/store');
const { assertOnboardingSampleAccess, loadLegalDocuments } = require('../src/onboarding-service');
const {
  PLATFORM_ONBOARDING_ROLE,
  ROLE_PERMISSIONS,
  hashPassword
} = require('../src/rbac-service');

function manifest(version = 'v1') {
  const offset = version === 'v1' ? ['a', 'b'] : ['c', 'd'];
  return {
    manifestVersion: version,
    documents: [
      {
        documentType: 'service_agreement',
        version,
        url: `https://legal.example.test/service-${version}`,
        sha256: offset[0].repeat(64)
      },
      {
        documentType: 'privacy_policy',
        version,
        url: `https://legal.example.test/privacy-${version}`,
        sha256: offset[1].repeat(64)
      }
    ]
  };
}

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const text = await response.text();
  return { response, data: text ? JSON.parse(text) : {} };
}

function headers(token = '') {
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };
}

async function loginClient(baseUrl, accountId) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ legacyAccountId: accountId, deviceId: `${accountId}_device_12345678` })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return {
    accountId: result.data.account.accountId,
    tenantId: result.data.account.tenantId,
    token: result.data.token,
    headers: headers(result.data.token)
  };
}

function agreementInput(onboarding) {
  return {
    documents: onboarding.documents.map(({ documentType, version, sha256 }) => ({ documentType, version, sha256 }))
  };
}

async function acceptCurrentAgreements(baseUrl, client) {
  const state = await request(baseUrl, '/v1/onboarding', { headers: client.headers });
  assert.equal(state.response.status, 200, JSON.stringify(state.data));
  const accepted = await request(baseUrl, '/v1/onboarding/agreements/accept', {
    method: 'POST',
    headers: client.headers,
    body: JSON.stringify(agreementInput(state.data.onboarding))
  });
  assert.equal(accepted.response.status, 200, JSON.stringify(accepted.data));
  return agreementInput(state.data.onboarding);
}

async function assertWriteBlocked(baseUrl, client, pathname, method = 'POST', body = {}) {
  const result = await request(baseUrl, pathname, {
    method,
    headers: client.headers,
    body: JSON.stringify(body)
  });
  assert.equal(result.response.status, 403, `${method} ${pathname}: ${JSON.stringify(result.data)}`);
  assert.equal(result.data.code, 'ONBOARDING_ACTION_FORBIDDEN');
}

async function uploadEvidence(baseUrl, client, role) {
  const uploaded = await request(baseUrl, '/v1/attachments', {
    method: 'POST',
    headers: client.headers,
    body: JSON.stringify({
      fileName: `${role}.pdf`,
      mimeType: 'application/pdf',
      role: 'customer_attachment',
      contentBase64: Buffer.from(`%PDF-1.4\nevidence:${client.accountId}:${role}`).toString('base64')
    })
  });
  assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data));
  return uploaded.data.attachment.id;
}

async function createInitialApplication(baseUrl, client) {
  const businessLicenseId = await uploadEvidence(baseUrl, client, 'business_license');
  const taxpayerStatusId = await uploadEvidence(baseUrl, client, 'taxpayer_status');
  const input = {
    kind: 'initial',
    reason: '首次主体审核',
    contact: { name: '张负责人', phone: '13800138000' },
    applicantIsLegalRepresentative: true,
    requestedInvoiceTypes: ['数电票（普通）'],
    profile: {
      companyName: `开户测试企业-${client.accountId}`,
      taxNumber: '91320594MA21ABCD18',
      taxpayerType: 'general',
      taxMethod: 'general',
      industry: '生产生活服务',
      taxRegion: '江苏苏州',
      defaultInvoiceMedium: 'digital',
      defaultInvoiceKind: 'normal',
      defaultBusinessScenario: 'normal',
      address: '江苏省苏州市工业园区星湖街 328 号',
      phone: '0512-88886666',
      bankName: '中国银行苏州分行',
      bankAccount: '6222000000000000000',
      drawer: '开票人',
      reviewer: '复核人',
      payee: '收款人',
      taxResponsibleName: '税务负责人',
      taxResponsiblePhone: '13800138001'
    },
    evidence: [
      { type: 'business_license', attachmentId: businessLicenseId },
      { type: 'taxpayer_status', attachmentId: taxpayerStatusId }
    ]
  };
  const created = await request(baseUrl, '/v1/tenant/seller-profile-change-requests', {
    method: 'POST',
    headers: client.headers,
    body: JSON.stringify(input)
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  return { application: created.data.request, businessLicenseId, taxpayerStatusId, input };
}

function manualSampleInput(extra = {}) {
  return {
      entryMode: 'manual',
      invoiceType: '增值税电子普通发票',
      includeTax: true,
      buyer: { companyName: '样票审计购方有限公司', taxNumber: '91320594MA21MATURE' },
      items: [{
        name: '*现代服务*样票审计服务费',
        unit: '项',
        quantity: 1,
        unitPrice: 106,
        taxRate: '6%',
        taxClassificationCode: '3040603990000000000',
        taxClassificationName: '生产生活服务',
        amountWithoutTax: '100.00',
        taxAmount: '6.00',
        amount: '106.00'
      }],
      totalWithoutTax: '100.00',
      totalTax: '6.00',
      totalAmount: '106.00',
      remark: '样票创建审计',
      buyerMeta: {
        headerType: 'company',
        verified: true,
        selectedCompanyId: '91320594MA21MATURE',
        sourceLabel: '测试企业查询',
        matchStatus: '已选择：样票审计购方有限公司',
        verifiedAt: '2026-07-15T00:00:00.000Z'
      },
      ...extra
  };
}

async function createManualSample(baseUrl, client) {
  const created = await request(baseUrl, '/v1/invoice-requests', {
    method: 'POST',
    headers: client.headers,
    body: JSON.stringify(manualSampleInput())
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  return created.data.request;
}

async function seedReviewer(accountId, password) {
  const passwordHash = await hashPassword(password);
  await updateStore((store) => {
    const now = new Date().toISOString();
    store.tenants.platform = store.tenants.platform || {
      id: 'platform', name: '平台', status: 'active', createdAt: now, updatedAt: now
    };
    const roleId = `platform:${PLATFORM_ONBOARDING_ROLE}`;
    if (!store.roles.some((item) => item.id === roleId)) {
      store.roles.push({
        id: roleId,
        tenantId: 'platform',
        name: PLATFORM_ONBOARDING_ROLE,
        permissions: ROLE_PERMISSIONS[PLATFORM_ONBOARDING_ROLE],
        createdAt: now,
        updatedAt: now
      });
    }
    const member = {
      id: `member_${accountId}`,
      tenantId: 'platform',
      accountId,
      displayName: accountId,
      status: 'active',
      passwordHash,
      passwordUpdatedAt: now,
      createdBy: 'test-seed',
      updatedBy: 'test-seed',
      createdAt: now,
      updatedAt: now
    };
    store.tenantMembers.push(member);
    store.memberRoles.push({
      id: `member_role_${accountId}`,
      tenantId: 'platform',
      memberId: member.id,
      roleId,
      createdAt: now
    });
  });
}

async function loginReviewer(baseUrl, accountId, password) {
  const result = await request(baseUrl, '/admin/auth/login', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ tenantId: 'platform', accountId, password })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return adminHeaders(adminSessionFromLogin(result), 'POST', { 'Content-Type': 'application/json' });
}

async function run() {
  await fs.mkdir(temporaryDirectory, { recursive: true });
  await fs.writeFile(legalDocumentsFile, JSON.stringify(manifest('v1')), 'utf8');
  await fs.writeFile(taxCatalogFile, JSON.stringify({
    metadata: { version: '2026-07-onboarding-test', sourceSha256: 'e'.repeat(64) },
    items: [{ code: '3040603990000000000', name: '生产生活服务' }]
  }), 'utf8');
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const issuerHeaders = { ...headers(), 'X-Admin-Key': 'test-admin-key' };
  try {
    const client = await loginClient(baseUrl, 'onboarding_owner');
    await loginClient(baseUrl, 'onboarding_owner');
    let store = await readStore();
    assert.equal(store.tenantMembers.filter((item) => item.tenantId === client.tenantId && item.accountId === client.accountId).length, 1);
    const member = store.tenantMembers.find((item) => item.tenantId === client.tenantId && item.accountId === client.accountId);
    assert.equal(store.memberRoles.filter((item) => item.memberId === member.id && item.roleId === `${client.tenantId}:tenant_owner`).length, 1);
    assert.equal(store.auditEvents.filter((item) => item.action === 'user_registered').length, 1);
    assert.equal(store.auditEvents.filter((item) => item.action === 'user_login').length, 2);

    let onboarding = await request(baseUrl, '/v1/onboarding', { headers: client.headers });
    assert.equal(onboarding.data.onboarding.status, 'agreements_required');
    assert.equal(onboarding.data.onboarding.allowedActions.viewSamples, false);
    await assertWriteBlocked(baseUrl, client, '/v1/tenant/preferences', 'PUT', { defaultRemark: 'forbidden' });
    await assertWriteBlocked(baseUrl, client, '/v1/client-invoice-menu/items', 'POST', { name: 'forbidden' });
    await assertWriteBlocked(baseUrl, client, '/v1/attachments', 'POST', { fileName: 'forbidden.pdf' });
    const stale = await request(baseUrl, '/v1/onboarding/agreements/accept', {
      method: 'POST',
      headers: client.headers,
      body: JSON.stringify({ documents: [] })
    });
    assert.equal(stale.response.status, 409);
    assert.equal(stale.data.code, 'AGREEMENT_VERSION_STALE');
    const acceptedV1 = await acceptCurrentAgreements(baseUrl, client);
    await request(baseUrl, '/v1/onboarding/agreements/accept', {
      method: 'POST', headers: client.headers, body: JSON.stringify(acceptedV1)
    });
    store = await readStore();
    assert.equal(store.userConsents.length, 2);
    assert.equal(store.auditEvents.filter((item) => item.action === 'agreements_accepted').length, 1);
    await assertWriteBlocked(baseUrl, client, '/v1/tenant/preferences', 'PUT', { defaultRemark: 'forbidden' });
    await assertWriteBlocked(baseUrl, client, '/v1/client-invoice-menu/items', 'POST', { name: 'forbidden' });

    const created = await createInitialApplication(baseUrl, client);
    const downloadedEvidence = await fetch(`${baseUrl}/v1/attachments/${created.businessLicenseId}/download`, {
      headers: client.headers
    });
    assert.equal(downloadedEvidence.status, 200);
    onboarding = await request(baseUrl, '/v1/onboarding', { headers: client.headers });
    assert.equal(onboarding.data.onboarding.status, 'subject_pending');
    assert.equal(onboarding.data.onboarding.allowedActions.createManualSample, true);
    assert.equal(onboarding.data.onboarding.allowedActions.createScanSample, false);
    assert.equal(onboarding.data.onboarding.allowedActions.createBatchSample, false);
    await assertOnboardingSampleAccess(client, { entryMode: 'manual' });
    await assert.rejects(
      () => assertOnboardingSampleAccess(client, { entryMode: 'scan_order' }),
      (error) => error.code === 'ONBOARDING_ACTION_FORBIDDEN'
    );
    const blockedToken = await request(baseUrl, '/v1/invoice-entry-tokens', {
      method: 'POST', headers: client.headers, body: JSON.stringify({})
    });
    assert.equal(blockedToken.response.status, 403);
    assert.equal(blockedToken.data.code, 'ONBOARDING_ACTION_FORBIDDEN');
    const blockedLegacyScan = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: client.headers,
      body: JSON.stringify(manualSampleInput({ entryMode: undefined, entryCode: 'LEGACY-SCAN-CODE' }))
    });
    assert.equal(blockedLegacyScan.response.status, 403);
    assert.equal(blockedLegacyScan.data.code, 'ONBOARDING_ACTION_FORBIDDEN');
    await assertWriteBlocked(baseUrl, client, '/v1/client-invoice-menu/items', 'POST', { name: 'forbidden' });
    await assertWriteBlocked(baseUrl, client, '/v1/tenant/preferences', 'PUT', { defaultRemark: 'forbidden' });
    await uploadEvidence(baseUrl, client, 'pending_sample_attachment');

    const duplicate = await request(baseUrl, '/v1/tenant/seller-profile-change-requests', {
      method: 'POST', headers: client.headers, body: JSON.stringify(created.input)
    });
    assert.equal(duplicate.response.status, 409);
    assert.equal(duplicate.data.code, 'SELLER_PROFILE_INITIAL_PENDING');

    const roleInjection = await request(baseUrl, '/admin/api/members', {
      method: 'POST',
      headers: { ...headers(), 'X-Admin-Key': 'test-admin-key' },
      body: JSON.stringify({
        tenantId: 'platform', accountId: 'forged-reviewer', password: 'reviewer-pass', roles: [PLATFORM_ONBOARDING_ROLE]
      })
    });
    assert.equal(roleInjection.response.status, 403);
    assert.equal(roleInjection.data.code, 'PLATFORM_ROLE_SEED_ONLY');

    await seedReviewer(client.accountId, 'self-review-pass');
    const selfReviewerHeaders = await loginReviewer(baseUrl, client.accountId, 'self-review-pass');
    const selfReview = await request(baseUrl, `/issuer/api/seller-profile-change-requests/${created.application.id}/approve`, {
      method: 'POST', headers: selfReviewerHeaders, body: JSON.stringify({ reason: '自审' })
    });
    assert.equal(selfReview.response.status, 403);
    assert.equal(selfReview.data.code, 'SELLER_PROFILE_SELF_REVIEW_FORBIDDEN');

    await seedReviewer('onboarding-reviewer', 'reviewer-pass');
    const reviewerHeaders = await loginReviewer(baseUrl, 'onboarding-reviewer', 'reviewer-pass');
    const queue = await request(baseUrl, '/issuer/api/seller-profile-change-requests?status=pending', { headers: reviewerHeaders });
    assert.equal(queue.response.status, 200, JSON.stringify(queue.data));
    assert.equal(queue.data.requests.some((item) => item.id === created.application.id), true);
    const evidence = await fetch(`${baseUrl}/issuer/api/seller-profile-change-requests/${created.application.id}/evidence/${created.businessLicenseId}/download`, {
      headers: reviewerHeaders
    });
    assert.equal(evidence.status, 200);
    const genericEvidence = await fetch(`${baseUrl}/issuer/api/attachments/${created.businessLicenseId}/download`, {
      headers: reviewerHeaders
    });
    assert.equal(genericEvidence.status, 403);

    const invalidApproval = await request(baseUrl, `/issuer/api/seller-profile-change-requests/${created.application.id}/approve`, {
      method: 'POST',
      headers: reviewerHeaders,
      body: JSON.stringify({ reason: '越权票种', qualifiedInvoiceTypes: ['数电票（专用）'] })
    });
    assert.equal(invalidApproval.response.status, 400);
    store = await readStore();
    assert.equal(store.sellerProfiles[client.tenantId], undefined);
    assert.equal(store.sellerProfileChangeRequests.find((item) => item.id === created.application.id).status, 'pending');

    const approved = await request(baseUrl, `/issuer/api/seller-profile-change-requests/${created.application.id}/approve`, {
      method: 'POST',
      headers: reviewerHeaders,
      body: JSON.stringify({ reason: '证照核验通过', qualifiedInvoiceTypes: ['数电票（普通）'] })
    });
    assert.equal(approved.response.status, 200, JSON.stringify(approved.data));
    assert.equal(approved.data.profile.verificationStatus, 'approved');
    assert.equal(approved.data.profile.taxResponsibleName, '税务负责人');
    onboarding = await request(baseUrl, '/v1/onboarding', { headers: client.headers });
    assert.equal(onboarding.data.onboarding.status, 'sample_enabled');
    assert.equal(onboarding.data.onboarding.allowedActions.createScanSample, true);
    await assertOnboardingSampleAccess(client, { entryMode: 'scan_order' });
    const forgedRedSample = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: client.headers,
      body: JSON.stringify(manualSampleInput({
        entryMode: 'red_letter',
        sourceChannel: 'red_letter',
        special: { redLetter: true, originalInvoiceRequestId: 'forged-blue-request' }
      }))
    });
    assert.equal(forgedRedSample.response.status, 403, JSON.stringify(forgedRedSample.data));
    assert.equal(forgedRedSample.data.code, 'PRODUCT_SAMPLE_ONLY');
    const sample = await createManualSample(baseUrl, client);
    const issuerEditedSample = await request(baseUrl, `/issuer/api/requests/${sample.id}/sample`, {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: '样票审核员', reason: '审核修订备注', remark: 'issuer 样票编辑成功' })
    });
    assert.equal(issuerEditedSample.response.status, 200, JSON.stringify(issuerEditedSample.data));
    assert.equal(issuerEditedSample.data.request.remark, 'issuer 样票编辑成功');
    assert.ok(issuerEditedSample.data.request.sampleRevision > sample.sampleRevision);
    const editedSample = await request(baseUrl, `/v1/invoice-requests/${sample.id}/supplement`, {
      method: 'PATCH',
      headers: client.headers,
      body: JSON.stringify({ remark: '样票编辑审计' })
    });
    assert.equal(editedSample.response.status, 200, JSON.stringify(editedSample.data));
    store = await readStore();
    assert.equal(store.auditEvents.some((item) => item.action === 'sample_created' && item.targetId === sample.id), true);
    assert.equal(store.auditEvents.some((item) => item.action === 'sample_edited' && item.targetId === sample.id), true);
    assert.equal(store.auditEvents.some((item) => item.action === 'attachment_uploaded' && item.targetId === created.businessLicenseId), true);
    assert.equal(store.auditEvents.some((item) => item.action === 'attachment_downloaded' && item.targetId === created.businessLicenseId), true);

    const externalBuyer = await loginClient(baseUrl, 'external_scan_buyer');
    let externalOnboarding = await request(baseUrl, '/v1/onboarding', { headers: externalBuyer.headers });
    assert.equal(externalOnboarding.data.onboarding.status, 'agreements_required');
    const orderToken = await request(baseUrl, '/v1/invoice-entry-tokens', {
      method: 'POST',
      headers: client.headers,
      body: JSON.stringify({
        type: 'order',
        orderId: 'ONBOARDING-ORDER-001',
        invoiceType: '数电票（普通）',
        businessScenario: 'normal',
        priceMode: 'tax_included',
        totalAmount: '106.00',
        items: [{
          name: '*现代服务*跨租户扫码服务费',
          unit: '项',
          quantity: 1,
          unitPrice: 106,
          taxRate: '6%',
          taxClassificationCode: '3040603990000000000',
          taxClassificationName: '生产生活服务'
        }]
      })
    });
    assert.equal(orderToken.response.status, 201, JSON.stringify(orderToken.data));
    const resolvedOrder = await request(baseUrl, '/v1/invoice-entry-tokens/resolve', {
      method: 'POST', headers: externalBuyer.headers, body: JSON.stringify({ type: 'order', token: orderToken.data.token })
    });
    assert.equal(resolvedOrder.response.status, 200, JSON.stringify(resolvedOrder.data));
    const externalOrderInput = {
      entryToken: resolvedOrder.data.entryToken,
      buyer: { companyName: '外部扫码购方有限公司', taxNumber: '91320594MA21BUYER1' },
      buyerMeta: {
        headerType: 'company',
        verified: true,
        selectedCompanyId: '91320594MA21BUYER1',
        sourceLabel: '外部购方填写',
        matchStatus: '已核验',
        verifiedAt: '2026-07-15T00:00:00.000Z'
      }
    };
    const agreementBlockedOrderSample = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: externalBuyer.headers,
      body: JSON.stringify(externalOrderInput)
    });
    assert.equal(agreementBlockedOrderSample.response.status, 403, JSON.stringify(agreementBlockedOrderSample.data));
    assert.equal(agreementBlockedOrderSample.data.code, 'ONBOARDING_ACTION_FORBIDDEN');
    await acceptCurrentAgreements(baseUrl, externalBuyer);
    externalOnboarding = await request(baseUrl, '/v1/onboarding', { headers: externalBuyer.headers });
    assert.equal(externalOnboarding.data.onboarding.status, 'profile_required');
    const externalOrderSample = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: externalBuyer.headers,
      body: JSON.stringify(externalOrderInput)
    });
    assert.equal(externalOrderSample.response.status, 201, JSON.stringify(externalOrderSample.data));
    assert.equal(externalOrderSample.data.request.tenantId, client.tenantId);
    assert.equal(externalOrderSample.data.request.accountId, externalBuyer.accountId);

    const generalToken = await request(baseUrl, '/v1/invoice-entry-tokens', {
      method: 'POST', headers: client.headers, body: JSON.stringify({ type: 'general', ttlSeconds: 3600 })
    });
    assert.equal(generalToken.response.status, 201, JSON.stringify(generalToken.data));
    const resolvedGeneral = await request(baseUrl, '/v1/invoice-entry-tokens/resolve', {
      method: 'POST', headers: externalBuyer.headers, body: JSON.stringify({ type: 'general', token: generalToken.data.token })
    });
    assert.equal(resolvedGeneral.response.status, 200, JSON.stringify(resolvedGeneral.data));
    const externalGeneralSample = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: externalBuyer.headers,
      body: JSON.stringify({
        entryToken: resolvedGeneral.data.entryToken,
        entryMode: 'scan_general',
        buyer: { companyName: '外部通用码购方有限公司', taxNumber: '91320594MA21BUYER2' }
      })
    });
    assert.equal(externalGeneralSample.response.status, 201, JSON.stringify(externalGeneralSample.data));
    assert.equal(externalGeneralSample.data.request.tenantId, client.tenantId);
    assert.equal(externalGeneralSample.data.request.accountId, externalBuyer.accountId);
    store = await readStore();
    assert.equal(store.auditEvents.some((item) => item.action === 'sample_created' && item.targetId === externalGeneralSample.data.request.id), true);

    const rejectedClient = await loginClient(baseUrl, 'onboarding_rejected_owner');
    await acceptCurrentAgreements(baseUrl, rejectedClient);
    const rejectedApplication = await createInitialApplication(baseUrl, rejectedClient);
    const crossTenantEvidence = await fetch(`${baseUrl}/issuer/api/seller-profile-change-requests/${created.application.id}/evidence/${rejectedApplication.businessLicenseId}/download`, {
      headers: reviewerHeaders
    });
    assert.equal(crossTenantEvidence.status, 404);
    const rejected = await request(baseUrl, `/issuer/api/seller-profile-change-requests/${rejectedApplication.application.id}/reject`, {
      method: 'POST', headers: reviewerHeaders, body: JSON.stringify({ reason: '纳税人资格证明无法核验' })
    });
    assert.equal(rejected.response.status, 200, JSON.stringify(rejected.data));
    onboarding = await request(baseUrl, '/v1/onboarding', { headers: rejectedClient.headers });
    assert.equal(onboarding.data.onboarding.status, 'subject_rejected');
    assert.equal(onboarding.data.onboarding.allowedActions.submitSellerApplication, true);
    await assertWriteBlocked(baseUrl, rejectedClient, '/v1/client-invoice-menu/items', 'POST', { name: 'forbidden' });
    await assertWriteBlocked(baseUrl, rejectedClient, '/v1/tenant/preferences', 'PUT', { defaultRemark: 'forbidden' });
    await uploadEvidence(baseUrl, rejectedClient, 'reapply_attachment');

    await fs.writeFile(legalDocumentsFile, JSON.stringify(manifest('v2')), 'utf8');
    store = await readStore();
    const beforeStaleIssuerEdit = store.invoiceRequests.find((item) => item.id === sample.id);
    const staleIssuerEdit = await request(baseUrl, `/issuer/api/requests/${sample.id}/sample`, {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: '样票审核员', reason: '协议过期时禁止', remark: '不应写入的过期协议修订' })
    });
    assert.equal(staleIssuerEdit.response.status, 403, JSON.stringify(staleIssuerEdit.data));
    assert.equal(staleIssuerEdit.data.code, 'ONBOARDING_ACTION_FORBIDDEN');
    store = await readStore();
    const afterStaleIssuerEdit = store.invoiceRequests.find((item) => item.id === sample.id);
    assert.equal(afterStaleIssuerEdit.sampleRevision, beforeStaleIssuerEdit.sampleRevision);
    assert.equal(afterStaleIssuerEdit.remark, beforeStaleIssuerEdit.remark);
    onboarding = await request(baseUrl, '/v1/onboarding', { headers: client.headers });
    assert.equal(onboarding.data.onboarding.status, 'agreements_required');
    assert.equal(onboarding.data.onboarding.resumeStatus, 'sample_enabled');
    assert.equal(onboarding.data.onboarding.allowedActions.viewSamples, true);
    assert.equal(onboarding.data.onboarding.allowedActions.editSample, false);
    await assertWriteBlocked(baseUrl, client, '/v1/tenant/preferences', 'PUT', { defaultRemark: 'stale' });
    const outdated = await request(baseUrl, '/v1/onboarding/agreements/accept', {
      method: 'POST', headers: client.headers, body: JSON.stringify(acceptedV1)
    });
    assert.equal(outdated.response.status, 409);
    await acceptCurrentAgreements(baseUrl, client);
    store = await readStore();
    assert.equal(store.userConsents.filter((item) => item.accountId === client.accountId).length, 4);
    assert.equal(store.auditEvents.some((item) => item.action === 'seller_subject_approved'), true);
    assert.equal(store.auditEvents.some((item) => item.action === 'seller_subject_evidence_downloaded'), true);

    await updateStore((draft) => {
      draft.tenants[client.tenantId].onboardingStatus = 'suspended';
    });
    store = await readStore();
    const beforeSuspendedIssuerEdit = store.invoiceRequests.find((item) => item.id === sample.id);
    const suspendedIssuerEdit = await request(baseUrl, `/issuer/api/requests/${sample.id}/sample`, {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: '样票审核员', reason: '暂停租户时禁止', remark: '不应写入的暂停租户修订' })
    });
    assert.equal(suspendedIssuerEdit.response.status, 403, JSON.stringify(suspendedIssuerEdit.data));
    assert.equal(suspendedIssuerEdit.data.code, 'ONBOARDING_ACTION_FORBIDDEN');
    store = await readStore();
    const afterSuspendedIssuerEdit = store.invoiceRequests.find((item) => item.id === sample.id);
    assert.equal(afterSuspendedIssuerEdit.sampleRevision, beforeSuspendedIssuerEdit.sampleRevision);
    assert.equal(afterSuspendedIssuerEdit.remark, beforeSuspendedIssuerEdit.remark);
    onboarding = await request(baseUrl, '/v1/onboarding', { headers: client.headers });
    assert.equal(onboarding.data.onboarding.status, 'suspended');
    assert.equal(onboarding.data.onboarding.allowedActions.createManualSample, false);
    await assertWriteBlocked(baseUrl, client, '/v1/attachments', 'POST', { fileName: 'forbidden.pdf' });
    await assertWriteBlocked(baseUrl, client, '/v1/tenant/seller-profile-change-requests', 'POST', { reason: 'forbidden' });
    await assertWriteBlocked(baseUrl, client, '/v1/client-invoice-menu/items', 'POST', { name: 'forbidden' });

    process.env.LEGAL_DOCUMENTS_FILE = path.join(temporaryDirectory, 'missing-legal.json');
    await assert.rejects(loadLegalDocuments, (error) => (
      error.statusCode === 503 && error.code === 'LEGAL_DOCUMENTS_NOT_CONFIGURED'
    ));
  } finally {
    process.env.LEGAL_DOCUMENTS_FILE = legalDocumentsFile;
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().then(() => console.log('onboarding flow test passed'));
