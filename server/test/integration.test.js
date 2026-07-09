const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { adminHeaders, adminSessionFromLogin } = require('./admin-auth-test-helper');
const { DEFAULT_TAX_MAPPINGS } = require('../../utils/tax-mapping-config');
const { DEFAULT_TAX_POLICY_RULES } = require('../../utils/tax-policy-rules');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-demo-test-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'test-admin-key';
process.env.COMPANY_PROVIDER = 'demo';
process.env.OCR_PROVIDER = 'demo';
process.env.DAILY_LIMIT = '2';

const { createServer } = require('../src/server');
const { updateBusinessState } = require('../src/repositories/business-repository');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

function withoutSellerFields(input = {}) {
  const { seller, sellerTaxpayerType, taxMethod, taxPortalLogin, ...safe } = input;
  return safe;
}

async function rawRequest(baseUrl, pathname, options = {}) {
  return fetch(`${baseUrl}${pathname}`, options);
}

async function login(baseUrl, identity) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId: `device_${identity}_12345678`,
      legacyAccountId: identity
    })
  });
  assert.equal(result.response.status, 200);
  return {
    Authorization: `Bearer ${result.data.token}`,
    'Content-Type': 'application/json'
  };
}

function demoTenantId(identity) {
  return `tenant_${crypto.createHash('sha256').update(`demo:${identity}`).digest('hex').slice(0, 24)}`;
}

async function run() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const accountHeaders = await login(baseUrl, 'demo_test_account');
    const otherHeaders = await login(baseUrl, 'demo_other_account');

    const unauthenticated = await request(baseUrl, '/v1/batches');
    assert.equal(unauthenticated.response.status, 401);
    assert.equal(unauthenticated.data.code, 'AUTH_REQUIRED');
    assert.match(unauthenticated.data.displayMessage, /登录/);

    const blockedSellerWrite = await request(baseUrl, '/v1/tenant/seller-profile', {
      method: 'PUT',
      headers: accountHeaders,
      body: JSON.stringify({
        companyName: '测试租户甲有限公司',
        taxNumber: '91320594MA21TE5TA1',
        address: '苏州市测试路1号',
        phone: '0512-88889999',
        bankName: '招商银行苏州分行',
        bankAccount: '6214830210000000000',
        payee: '测试收款人',
        reviewer: '测试复核人',
        drawer: '测试开票人',
        taxpayerType: 'general',
        industry: '现代服务',
        taxRegion: '江苏苏州',
        taxMethod: 'general',
        defaultInvoiceMedium: 'digital',
        defaultInvoiceKind: 'normal',
        defaultBusinessScenario: 'normal'
      })
    });
    assert.equal(blockedSellerWrite.response.status, 403);
    assert.equal(blockedSellerWrite.data.code, 'SELLER_PROFILE_ADMIN_ONLY');

    const seller = await request(baseUrl, '/admin/api/tenant/seller-profile', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: demoTenantId('demo_test_account'),
        companyName: '测试租户甲有限公司',
        taxNumber: '91320594MA21TE5TA1',
        address: '苏州市测试路1号',
        phone: '0512-88889999',
        bankName: '招商银行苏州分行',
        bankAccount: '6214830210000000000',
        payee: '测试收款人',
        reviewer: '测试复核人',
        drawer: '测试开票人',
        taxpayerType: 'general',
        industry: '现代服务',
        taxRegion: '江苏苏州',
        taxMethod: 'general',
        defaultInvoiceMedium: 'digital',
        defaultInvoiceKind: 'normal',
        defaultBusinessScenario: 'normal'
      })
    });
    assert.equal(seller.response.status, 200);

    const sellerRead = await request(baseUrl, `/admin/api/tenant/seller-profile?tenantId=${encodeURIComponent(demoTenantId('demo_test_account'))}`, {
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' }
    });
    assert.equal(sellerRead.response.status, 200);
    assert.equal(sellerRead.data.profile.companyName, '测试租户甲有限公司');

    const issuerMember = await request(baseUrl, '/admin/api/members', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: demoTenantId('demo_test_account'),
        accountId: 'seller_profile_issuer',
        displayName: '无权开票员',
        password: 'NoSellerProfile123',
        roles: ['issuer']
      })
    });
    assert.equal(issuerMember.response.status, 201);
    const issuerLogin = await request(baseUrl, '/admin/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: demoTenantId('demo_test_account'),
        accountId: 'seller_profile_issuer',
        password: 'NoSellerProfile123'
      })
    });
    assert.equal(issuerLogin.response.status, 200);
    const issuerHeaders = adminHeaders(adminSessionFromLogin(issuerLogin), 'POST', {
      'Content-Type': 'application/json'
    });
    const forbiddenSellerUpdate = await request(baseUrl, '/admin/api/tenant/seller-profile', {
      method: 'PUT',
      headers: issuerHeaders,
      body: JSON.stringify({
        companyName: '无权修改有限公司',
        taxNumber: '91320594MA21TE5TA2'
      })
    });
    assert.equal(forbiddenSellerUpdate.response.status, 403);

    const policyUpdate = await request(baseUrl, '/issuer/api/tax-policies', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operator: 'integration-test',
        rules: [{
          id: 'integration-policy-override',
          version: 'integration-policy-2026',
          effectiveStart: '2026-01-01',
          effectiveEnd: '2099-12-31',
          taxpayerType: 'general',
          taxMethod: 'general',
          industryScope: '*',
          regionScope: '*',
          businessScenario: 'normal',
          itemNamePattern: '政策年更测试',
          defaultTaxRate: '5%',
          allowedTaxRates: ['5%'],
          requiresIssuerConfirmation: true,
          reason: '集成测试：会计端政策库覆盖税率',
          sourceIds: ['cn_vat_law_2026', 'latest_vat_rate_table_2026'],
          enabled: true,
          sortOrder: 1
        }, ...DEFAULT_TAX_POLICY_RULES]
      })
    });
    assert.equal(policyUpdate.response.status, 200);
    const mappingUpdate = await request(baseUrl, '/issuer/api/tax-mappings', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operator: 'integration-test',
        mappings: [{
          id: 'integration-policy-mapping',
          keyword: '政策年更测试',
          itemPrefix: '*现代服务*政策年更测试',
          taxClassificationCode: '3040603990000000000',
          taxClassificationName: '其他咨询服务',
          defaultTaxRate: '6%',
          accountSubjectCode: '600199',
          accountSubjectName: '主营业务收入-政策测试',
          enabled: true,
          sortOrder: 1
        }, ...DEFAULT_TAX_MAPPINGS]
      })
    });
    assert.equal(mappingUpdate.response.status, 200);
    const policySearch = await request(baseUrl, '/v1/invoice-items/search?q=%E6%94%BF%E7%AD%96%E5%B9%B4%E6%9B%B4%E6%B5%8B%E8%AF%95&businessScenario=normal', {
      headers: accountHeaders
    });
    assert.equal(policySearch.response.status, 200);
    assert.equal(policySearch.data.results[0].defaultTaxRate, '5%');
    assert.equal(policySearch.data.results[0].taxPolicy.version, 'integration-policy-2026');
    assert.equal(policySearch.data.results[0].accountSubjectName, '主营业务收入-政策测试');

    const testTenantId = demoTenantId('demo_test_account');
    const customer = await request(baseUrl, '/admin/api/customers', {
      method: 'POST',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenantId: testTenantId,
        companyName: '入口码测试建设有限公司',
        taxNumber: '91320594MA21ENTRY1',
        address: '苏州市工业园区入口路1号',
        phone: '0512-68880000',
        bankName: '招商银行苏州园区支行',
        bankAccount: '6222000000000000000',
        defaultBusinessScenario: '建筑',
        defaultInvoiceMedium: 'digital',
        defaultInvoiceKind: 'special'
      })
    });
    assert.equal(customer.response.status, 201, JSON.stringify(customer.data));
    const entryCodeResult = await request(
      baseUrl,
      `/admin/api/customers/${customer.data.customer.id}/entry-code`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenantId: testTenantId })
      }
    );
    assert.equal(entryCodeResult.response.status, 200, JSON.stringify(entryCodeResult.data));
    assert.ok(entryCodeResult.data.entryCode);

    const customerEntry = await request(
      baseUrl,
      `/v1/customer-entry?code=${encodeURIComponent(entryCodeResult.data.entryCode)}`,
      { headers: accountHeaders }
    );
    assert.equal(customerEntry.response.status, 200);
    assert.equal(customerEntry.data.buyer.companyName, '入口码测试建设有限公司');
    assert.equal(customerEntry.data.defaults.businessScenario, 'construction');
    assert.equal(customerEntry.data.sellerProfileReady, true);
    assert.equal(customerEntry.data.taxDecisionBasis.defaultTaxRate, '9%');

    const explicitTenantEntry = await request(
      baseUrl,
      `/v1/customer-entry?tenantId=${encodeURIComponent(testTenantId)}&code=${encodeURIComponent(entryCodeResult.data.entryCode)}`,
      { headers: accountHeaders }
    );
    assert.equal(explicitTenantEntry.response.status, 200);
    assert.equal(explicitTenantEntry.data.scannedTenantDiffers, false);

    const resolvedDraft = await request(baseUrl, '/v1/invoice-drafts/resolve', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({
        entryCode: entryCodeResult.data.entryCode,
        amount: 1090,
        itemKeyword: '*建筑服务*工程服务费'
      })
    });
    assert.equal(resolvedDraft.response.status, 200);
    assert.equal(resolvedDraft.data.draft.invoiceType, '数电票（专用）');
    assert.equal(resolvedDraft.data.draft.items[0].taxRate, '9%');
    assert.equal(resolvedDraft.data.draft.items[0].taxClassificationCode, '3050100000000000000');
    assert.equal(resolvedDraft.data.draft.items[0].accountSubjectName, '主营业务收入-建筑服务');
    assert.equal(resolvedDraft.data.searchMatch.businessScenario, 'construction');
    assert.ok(resolvedDraft.data.missingFields.includes('建筑服务发生地'));

    const entryRequest = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({
        ...withoutSellerFields(resolvedDraft.data.draft),
        sourceChannel: 'history_memory',
        recipientEmail: 'entry-buyer@example.com',
        recipientPhone: '13900001111',
        scenarioFields: {
          constructionLocation: '江苏省苏州市工业园区',
          constructionProjectName: '入口码项目',
          constructionCrossRegionFlag: '否'
        }
      })
    });
    assert.equal(entryRequest.response.status, 201, JSON.stringify(entryRequest.data));
    const entryAutomationPayload = await request(
      baseUrl,
      `/issuer/api/requests/${entryRequest.data.request.id}/automation-payload`,
      {
        headers: { 'X-Admin-Key': 'test-admin-key' }
      }
    );
    assert.equal(entryAutomationPayload.response.status, 200);
    assert.equal(entryAutomationPayload.data.payload.customer.companyName, '入口码测试建设有限公司');
    assert.equal(entryAutomationPayload.data.payload.customer.taxNumber, '91320594MA21ENTRY1');
    const rememberedEntry = await request(
      baseUrl,
      `/v1/customer-entry?code=${encodeURIComponent(entryCodeResult.data.entryCode)}`,
      { headers: accountHeaders }
    );
    assert.equal(rememberedEntry.response.status, 200);
    assert.equal(rememberedEntry.data.defaults.recipientEmail, 'entry-buyer@example.com');
    assert.equal(rememberedEntry.data.defaults.recipientPhone, '13900001111');

    const taxServiceDraft = await request(baseUrl, '/v1/invoice-drafts/resolve', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({
        text: '开 6000 元涉税服务费，纳税申报代理'
      })
    });
    assert.equal(taxServiceDraft.response.status, 200);
    assert.equal(taxServiceDraft.data.draft.businessScenario, 'tax_service');
    assert.equal(taxServiceDraft.data.draft.items[0].accountSubjectName, '主营业务收入-涉税服务');
    assert.equal(taxServiceDraft.data.searchMatch.businessScenario, 'tax_service');
    assert.ok(taxServiceDraft.data.missingFields.includes('涉税服务类型'));

    const clientMenu = await request(baseUrl, '/v1/invoice-menu', {
      headers: accountHeaders
    });
    assert.equal(clientMenu.response.status, 200);
    assert.ok(clientMenu.data.categories.length >= 3);
    assert.equal(clientMenu.data.categories[0].items[0].id, 'tax-consulting');
    assert.equal(clientMenu.data.categories[0].items[0].amountMode, 'custom');
    assert.equal(clientMenu.data.categories[0].items[0].defaultUnitPrice, '');

    const issuerMenu = await request(baseUrl, '/issuer/api/invoice-menu', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(issuerMenu.response.status, 200);
    const menuUpdate = await request(baseUrl, '/issuer/api/invoice-menu', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operator: '菜单管理员',
        categories: issuerMenu.data.menu.categories,
        items: issuerMenu.data.menu.items.map((item) => (
          item.id === 'tax-consulting'
            ? { ...item, title: '财税咨询模板' }
            : item
        ))
      })
    });
    assert.equal(menuUpdate.response.status, 200);
    const updatedClientMenu = await request(baseUrl, '/v1/invoice-menu', {
      headers: accountHeaders
    });
    assert.equal(updatedClientMenu.data.categories[0].items[0].title, '财税咨询模板');
    assert.equal(updatedClientMenu.data.categories[0].items[0].defaultUnitPrice, '');

    const itemSearch = await request(
      baseUrl,
      '/v1/invoice-items/search?q=%E6%96%BD%E5%B7%A5&businessScenario=construction',
      { headers: accountHeaders }
    );
    assert.equal(itemSearch.response.status, 200);
    assert.ok(itemSearch.data.results.some((item) => (
      item.businessScenario === 'construction'
      && item.defaultTaxRate === '9%'
      && item.accountSubjectName
    )));
    const serviceFeeSearch = await request(
      baseUrl,
      '/v1/invoice-items/search?q=%E6%9C%8D%E5%8A%A1%E8%B4%B9&businessScenario=normal',
      { headers: accountHeaders }
    );
    assert.equal(serviceFeeSearch.response.status, 200);
    assert.equal(
      serviceFeeSearch.data.results.some((item) => item.id === 'map-office-supplies'),
      false,
      '项目模糊搜索不能因为同场景把无关税收分类映射混入结果'
    );
    const catalogSearch = await request(
      baseUrl,
      '/v1/invoice-items/search?source=tax_catalog&q=3040303&offset=0&limit=3',
      { headers: accountHeaders }
    );
    assert.equal(catalogSearch.response.status, 200);
    assert.equal(catalogSearch.data.results.length, 3);
    assert.equal(catalogSearch.data.hasMore, true);
    assert.ok(catalogSearch.data.total > catalogSearch.data.results.length);
    assert.ok(catalogSearch.data.results.every((item) => (
      item.source === 'tax_catalog'
      && item.taxClassificationCode.startsWith('3040303')
      && item.defaultTaxRate === '6%'
    )));

    const taxPolicies = await request(baseUrl, '/issuer/api/tax-policies', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(taxPolicies.response.status, 200);
    assert.ok(taxPolicies.data.rules.some((rule) => rule.id === 'general-building-transport-lease-nine-percent'));
    const taxStandards = await request(baseUrl, '/issuer/api/tax-standards', {
      headers: { 'X-Admin-Key': 'test-admin-key' }
    });
    assert.equal(taxStandards.response.status, 200);
    assert.ok(taxStandards.data.sources.sat_discount_2010_56);
    assert.ok(taxStandards.data.specialScenarios.agricultural_purchase);
    assert.equal(taxStandards.data.specialScenarios.tax_service.status, 'active');
    assert.equal(taxStandards.data.specialScenarios.refined_oil.status, 'active');
    assert.equal(taxStandards.data.specialScenarios.differential_taxation.status, 'active');
    const clientTaxStandards = await request(baseUrl, '/v1/tax-standards', {
      headers: accountHeaders
    });
    assert.equal(clientTaxStandards.response.status, 200);
    assert.ok(clientTaxStandards.data.fieldCatalog.agriculturalSellerIdNumber);
    assert.ok(clientTaxStandards.data.adjustments.commercial_discount);
    assert.equal(clientTaxStandards.data.adjustments.commercial_discount.supportsLineAllocation, true);
    const invalidTaxPolicyUpdate = await request(baseUrl, '/issuer/api/tax-policies', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operator: '政策管理员',
        rules: [{
          id: 'invalid-policy-without-source',
          effectiveStart: '2026-01-01',
          effectiveEnd: '2026-12-31',
          taxpayerType: 'general',
          taxMethod: 'general',
          businessScenario: 'normal',
          defaultTaxRate: '6%',
          allowedTaxRates: ['6%'],
          reason: '',
          sources: []
        }]
      })
    });
    assert.equal(invalidTaxPolicyUpdate.response.status, 400);
    assert.equal(invalidTaxPolicyUpdate.data.code, 'TAX_POLICY_RULE_INVALID');
    const taxPolicyUpdate = await request(baseUrl, '/issuer/api/tax-policies', {
      method: 'PUT',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operator: '政策管理员',
        rules: taxPolicies.data.rules
      })
    });
    assert.equal(taxPolicyUpdate.response.status, 200);
    assert.equal(taxPolicyUpdate.data.updatedBy, '政策管理员');

    const tenantPreferences = await request(baseUrl, '/v1/tenant/preferences', {
      method: 'PUT',
      headers: accountHeaders,
      body: JSON.stringify({
        avatarUrl: '/uploads/demo-avatar.png',
        autoAuditEnabled: true,
        sendQuotaEnabled: true,
        wechatGroupName: '测试开票群',
        defaultInvoiceMedium: 'paper',
        defaultInvoiceKind: 'special',
        defaultBusinessScenario: 'cargo_transport'
      })
    });
    assert.equal(tenantPreferences.response.status, 200);
    assert.equal(tenantPreferences.data.preferences.defaultInvoiceMedium, 'paper');
    assert.equal(tenantPreferences.data.preferences.defaultInvoiceKind, 'special');
    assert.equal(tenantPreferences.data.preferences.defaultBusinessScenario, 'cargo_transport');
    assert.equal(tenantPreferences.data.preferences.autoAuditEnabled, true);
    const savedTenantPreferences = await request(baseUrl, '/v1/tenant/preferences', {
      headers: accountHeaders
    });
    assert.equal(savedTenantPreferences.data.preferences.wechatGroupName, '测试开票群');

    const attachment = await request(baseUrl, '/v1/attachments', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({
        fileName: '交易资料.txt',
        mimeType: 'text/plain',
        contentBase64: Buffer.from('客户提供的合同和付款截图说明', 'utf8').toString('base64'),
        source: 'test-material',
        note: '端到端测试附件'
      })
    });
    assert.equal(attachment.response.status, 201);
    assert.ok(attachment.data.attachment.id);
    const audioAttachment = await request(baseUrl, '/v1/attachments', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({
        fileName: '语音备注.mp3',
        mimeType: 'audio/mpeg',
        contentBase64: Buffer.concat([Buffer.from('ID3', 'ascii'), Buffer.from('test audio bytes', 'utf8')]).toString('base64'),
        source: 'client-material',
        note: '客户语音备注'
      })
    });
    assert.equal(audioAttachment.response.status, 201);
    assert.equal(audioAttachment.data.attachment.mimeType, 'audio/mpeg');

    const singleRequest = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({
        invoiceType: '增值税电子普通发票',
        includeTax: true,
        buyer: {
          companyName: '单张开票测试客户有限公司',
          taxNumber: '91320594MA21ABCD01'
        },
        items: [{
          name: '*现代服务*咨询服务费',
          unit: '项',
          quantity: 1,
          unitPrice: 106,
          taxRate: '6%',
          amountWithoutTax: '100.00',
          taxAmount: '6.00',
          amount: '106.00'
        }],
        totalWithoutTax: '100.00',
        totalTax: '6.00',
        totalAmount: '106.00',
        adjustment: {
          key: 'commercial_discount',
          label: '商业折扣',
          grossAmount: '106.00',
          discountAmount: '6.00',
          netAmount: '100.00',
          discountLines: [{
            itemId: 'line-1',
            itemName: '*现代服务*咨询服务费',
            taxRate: '6%',
            grossAmount: '106.00',
            discountAmount: '6.00',
            netAmount: '100.00'
          }],
          sourceIds: ['sat_discount_2010_56'],
          warnings: ['折扣如需抵减销售额，销售额和折扣额必须在同一张发票金额栏分别注明。']
        },
        evidenceChecklist: ['服务合同', '服务期间说明'],
        riskPrompts: ['涉税服务需要会计复核服务事项和税收分类。'],
        sourceChannel: 'quick_menu',
        menuSelections: [{
          menuItemId: 'tax-consulting',
          menuTitle: '财税/咨询',
          itemName: '*现代服务*咨询服务费',
          quantity: '1',
          unitPrice: '106',
          taxRate: '6%'
        }],
        buyerMeta: {
          headerType: 'company',
          verified: true,
          selectedCompanyId: '91320594MA21ABCD01',
          sourceLabel: '测试企业查询',
          matchStatus: '已选择：单张开票测试客户有限公司',
          verifiedAt: '2026-06-17T00:00:00.000Z'
        },
        attachmentIds: [attachment.data.attachment.id]
      })
    });
    assert.equal(singleRequest.response.status, 201);
    assert.match(singleRequest.data.request.requestNo, /^INV-\d{8}-\d{6}$/);
    assert.equal(singleRequest.data.request.status, 'pending');
    assert.equal(singleRequest.data.request.sourceChannel, 'quick_menu');
    assert.equal(singleRequest.data.request.adjustment.netAmount, '100.00');
    assert.equal(singleRequest.data.request.policyChecks.some((item) => item.key === 'menu_policy'), true);

    const invoiceMemory = await request(baseUrl, '/v1/invoice-memory', {
      headers: accountHeaders
    });
    assert.equal(invoiceMemory.response.status, 200);
    assert.ok(invoiceMemory.data.memory.requestCount >= 1);
    const consultingMemory = invoiceMemory.data.memory.commonItems.find((item) => item.itemName === '*现代服务*咨询服务费');
    assert.ok(consultingMemory);
    assert.equal(consultingMemory.accountSubjectName, '主营业务收入-咨询服务');
    const historySearch = await request(
      baseUrl,
      '/v1/invoice-items/search?q=%E5%92%A8%E8%AF%A2&businessScenario=normal',
      { headers: accountHeaders }
    );
    assert.equal(historySearch.response.status, 200);
    assert.equal(historySearch.data.results[0].source, 'history');
    assert.equal(historySearch.data.results[0].taxPolicy.defaultTaxRate, '6%');

    const automationPayload = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}/automation-payload`,
      {
        headers: { 'X-Admin-Key': 'test-admin-key' }
      }
    );
    assert.equal(automationPayload.response.status, 200);
    assert.equal(automationPayload.data.payload.id, singleRequest.data.request.id);
    assert.equal(automationPayload.data.payload.sourceChannel, 'quick_menu');
    assert.equal(automationPayload.data.payload.customer.id, '');
    assert.equal(automationPayload.data.payload.buyerMeta.verified, true);
    assert.equal(automationPayload.data.payload.buyer.companyName, '单张开票测试客户有限公司');
    assert.equal(automationPayload.data.payload.adjustment.key, 'commercial_discount');
    assert.equal(automationPayload.data.payload.adjustment.discountLines.length, 1);
    assert.ok(automationPayload.data.payload.evidenceChecklist.includes('服务合同'));
    assert.ok(automationPayload.data.payload.riskPrompts[0].includes('涉税服务'));
    assert.equal(automationPayload.data.payload.items[0].accountSubjectName, singleRequest.data.request.items[0].accountSubjectName);
    assert.ok(Array.isArray(automationPayload.data.payload.issuerChecklist));
    assert.equal(automationPayload.data.payload.searchMatch.taxClassificationCode, singleRequest.data.request.items[0].taxClassificationCode);
    assert.equal(automationPayload.data.payload.riskSummary.taxRateLocked, true);
    assert.ok(Array.isArray(automationPayload.data.payload.scenarioFieldDetails));

    const ownRequests = await request(baseUrl, '/v1/invoice-requests', {
      headers: accountHeaders
    });
    const ownSingleRequest = ownRequests.data.requests.find((item) => item.id === singleRequest.data.request.id);
    assert.ok(ownSingleRequest);
    assert.equal(ownSingleRequest.nextActionLabel, '等待会计审核');
    assert.equal(ownSingleRequest.nextActionDetail, '会计将核对购买方、项目、税率、科目和附件。');
    assert.equal(ownSingleRequest.canSupplement, false);
    assert.equal(ownSingleRequest.canDownloadInvoice, false);
    await updateBusinessState((store) => {
      Object.values(store.sessions)
        .filter((session) => session.accountId === 'demo_other_account')
        .forEach((session) => { session.tenantId = testTenantId; });
      return true;
    });
    const isolatedRequests = await request(baseUrl, '/v1/invoice-requests', {
      headers: otherHeaders
    });
    assert.equal(isolatedRequests.response.status, 200);
    assert.equal(isolatedRequests.data.requests.length, 0);
    await updateBusinessState((store) => {
      Object.values(store.sessions)
        .filter((session) => session.accountId === 'demo_other_account')
        .forEach((session) => { session.tenantId = demoTenantId('demo_other_account'); });
      return true;
    });

    const lazyDraft = await request(baseUrl, '/v1/lazy-invoice/draft', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({
        text: '给蓝鲸财税开 1060 元咨询服务费发票，普通票，税率 6%'
      })
    });
    assert.equal(lazyDraft.response.status, 200);
    assert.equal(lazyDraft.data.draft.form.companyName, '蓝鲸财税');
    assert.equal(lazyDraft.data.draft.form.invoiceType, '数电票（普通）');
    assert.equal(lazyDraft.data.draft.items[0].unitPrice, '1060');
    assert.equal(lazyDraft.data.draft.items[0].name, '*现代服务*咨询服务费');
    assert.ok(lazyDraft.data.missingFields.includes('购买方税号'));

    const incompleteLazyDraft = await request(baseUrl, '/v1/lazy-invoice/draft', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({ text: '开咨询服务费发票' })
    });
    assert.equal(incompleteLazyDraft.response.status, 200);
    assert.ok(incompleteLazyDraft.data.missingFields.includes('购买方企业名称'));
    assert.ok(incompleteLazyDraft.data.missingFields.includes('开票金额'));

    const discountPreview = await request(baseUrl, '/v1/invoice-adjustments/discount-preview', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({
        items: [{ name: '苹果', amount: '30.00' }],
        discountAmount: 5
      })
    });
    assert.equal(discountPreview.response.status, 200);
    assert.equal(discountPreview.data.adjustment.netAmount, '25.00');
    assert.equal(discountPreview.data.adjustment.discountLines.length, 1);
    assert.equal(discountPreview.data.adjustment.discountLines[0].discountAmount, '5.00');
    const remarkOnlyDiscount = await request(baseUrl, '/v1/invoice-adjustments/discount-preview', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({
        grossAmount: 30,
        discountAmount: 5,
        remarkOnly: true
      })
    });
    assert.equal(remarkOnlyDiscount.response.status, 200);
    assert.equal(remarkOnlyDiscount.data.adjustment.canApply, false);

    const issuerList = await request(baseUrl, '/issuer/api/requests', {
      headers: issuerHeaders
    });
    assert.equal(issuerList.response.status, 200);
    assert.ok(issuerList.data.requests.some((item) => item.id === singleRequest.data.request.id));
    const issuerDetail = await request(baseUrl, `/issuer/api/requests/${singleRequest.data.request.id}`, {
      headers: issuerHeaders
    });
    assert.equal(issuerDetail.response.status, 200);
    assert.equal(issuerDetail.data.request.id, singleRequest.data.request.id);

    const claimed = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}`,
      {
        method: 'PATCH',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operator: '测试开票员',
          action: 'claim',
          status: 'claimed'
        })
      }
    );
    assert.equal(claimed.response.status, 200);
    assert.equal(claimed.data.request.claimedBy, '测试开票员');

    const messagesAfterClaim = await request(baseUrl, '/v1/messages', {
      headers: accountHeaders
    });
    assert.equal(messagesAfterClaim.response.status, 200);
    assert.equal(messagesAfterClaim.data.unreadCount, 1);
    assert.equal(messagesAfterClaim.data.messages[0].type, 'status');
    assert.equal(messagesAfterClaim.data.messages[0].title, '开票申请已接收');
    assert.equal(messagesAfterClaim.data.messages[0].actionRequired, false);

    const otherMessages = await request(baseUrl, '/v1/messages', {
      headers: otherHeaders
    });
    assert.equal(otherMessages.data.unreadCount, 0);
    assert.equal(otherMessages.data.messages.length, 0);

    const readMessage = await request(
      baseUrl,
      `/v1/messages/${messagesAfterClaim.data.messages[0].id}/read`,
      {
        method: 'PATCH',
        headers: accountHeaders
      }
    );
    assert.equal(readMessage.response.status, 200);
    assert.ok(readMessage.data.message.readAt);

    const crossTenantRead = await request(
      baseUrl,
      `/v1/messages/${messagesAfterClaim.data.messages[0].id}/read`,
      {
        method: 'PATCH',
        headers: otherHeaders
      }
    );
    assert.equal(crossTenantRead.response.status, 404);

    const manualMessage = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}/messages`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operator: '测试开票员',
          type: 'action_required',
          title: '请补充开户行资料',
          content: '请补充购买方开户行及账号，方便开具专用发票。'
        })
      }
    );
    assert.equal(manualMessage.response.status, 201);
    assert.equal(manualMessage.data.message.requestNo, singleRequest.data.request.requestNo);

    const messagesAfterManual = await request(baseUrl, '/v1/messages', {
      headers: accountHeaders
    });
    assert.equal(messagesAfterManual.data.unreadCount, 1);
    assert.equal(messagesAfterManual.data.messages[0].title, '请补充开户行资料');
    assert.equal(messagesAfterManual.data.messages[0].actionRequired, true);

    const issuerDetailWithMessages = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}`,
      {
        headers: { 'X-Admin-Key': 'test-admin-key' }
      }
    );
    assert.equal(issuerDetailWithMessages.response.status, 200);
    assert.ok(issuerDetailWithMessages.data.request.clientMessages.length >= 2);
    assert.equal(issuerDetailWithMessages.data.request.attachments.length, 1);
    assert.equal(issuerDetailWithMessages.data.request.attachments[0].fileName, '交易资料.txt');

    const issuerAttachmentDownload = await rawRequest(
      baseUrl,
      `/issuer/api/attachments/${attachment.data.attachment.id}/download`,
      { headers: { 'X-Admin-Key': 'test-admin-key' } }
    );
    assert.equal(issuerAttachmentDownload.status, 200);
    assert.equal(await issuerAttachmentDownload.text(), '客户提供的合同和付款截图说明');

    const markAllRead = await request(baseUrl, '/v1/messages/read-all', {
      method: 'POST',
      headers: accountHeaders
    });
    assert.equal(markAllRead.response.status, 200);
    assert.equal(markAllRead.data.updatedCount, 1);

    const messagesAfterReadAll = await request(baseUrl, '/v1/messages', {
      headers: accountHeaders
    });
    assert.equal(messagesAfterReadAll.data.unreadCount, 0);

    const conflictingClaim = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}`,
      {
        method: 'PATCH',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operator: '其他开票员',
          action: 'claim',
          status: 'claimed'
        })
      }
    );
    assert.equal(conflictingClaim.response.status, 409);

    const incompleteIssueFailed = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}`,
      {
        method: 'PATCH',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operator: '测试开票员',
          action: 'issue_failed',
          status: 'issue_failed'
        })
      }
    );
    assert.equal(incompleteIssueFailed.response.status, 400);

    const issueFailed = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}`,
      {
        method: 'PATCH',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operator: '测试开票员',
          action: 'issue_failed',
          status: 'issue_failed',
          issueFailureReason: '税局提示购买方税号需复核',
          manualActionRequired: '请客户重新确认营业执照税号'
        })
      }
    );
    assert.equal(issueFailed.response.status, 200);
    assert.equal(issueFailed.data.request.status, 'issue_failed');

    const messagesAfterIssueFailed = await request(baseUrl, '/v1/messages', {
      headers: accountHeaders
    });
    assert.equal(messagesAfterIssueFailed.data.messages[0].title, '开票暂未成功');
    assert.equal(messagesAfterIssueFailed.data.messages[0].actionRequired, true);

    const failedClientList = await request(baseUrl, '/v1/invoice-requests', {
      headers: accountHeaders
    });
    assert.equal(failedClientList.data.requests[0].canSupplement, true);
    assert.equal(failedClientList.data.requests[0].nextActionLabel, '请按提示补资料');

    const incompleteIssue = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}`,
      {
        method: 'PATCH',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operator: '测试开票员',
          action: 'issued',
          status: 'issued'
        })
      }
    );
    assert.equal(incompleteIssue.response.status, 400);

    const issued = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}`,
      {
        method: 'PATCH',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operator: '测试开票员',
          action: 'issued',
          status: 'issued',
          formalInvoiceNumber: '254420000000001',
          formalInvoiceUrl: 'https://example.test/invoice.pdf'
        })
      }
    );
    assert.equal(issued.response.status, 200);
    assert.equal(issued.data.request.status, 'issued');

    const digitalVoid = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}/lifecycle-actions`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({ actionType: 'void', mode: 'full' })
      }
    );
    assert.equal(digitalVoid.response.status, 400);
    assert.equal(digitalVoid.data.code, 'INVOICE_LIFECYCLE_INVALID');
    const invalidPartialRedLetter = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}/lifecycle-actions`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actionType: 'red_letter',
          mode: 'partial',
          reason: 'sales_allowance'
        })
      }
    );
    assert.equal(invalidPartialRedLetter.response.status, 400);
    assert.equal(invalidPartialRedLetter.data.code, 'INVOICE_LIFECYCLE_INVALID');
    const invoiceErrorPartialRedLetter = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}/lifecycle-actions`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actionType: 'red_letter',
          mode: 'partial',
          reason: 'invoice_error',
          buyerUsageConfirmed: true
        })
      }
    );
    assert.equal(invoiceErrorPartialRedLetter.response.status, 400);
    const redLetterAction = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}/lifecycle-actions`,
      {
        method: 'POST',
        headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actionType: 'red_letter',
          mode: 'partial',
          reason: 'sales_allowance',
          buyerUsageConfirmed: true,
          redConfirmationNo: 'RCN-TEST-001'
        })
      }
    );
    assert.equal(redLetterAction.response.status, 201, JSON.stringify(redLetterAction.data));
    assert.equal(redLetterAction.data.action.actionType, 'red_letter');
    assert.equal(redLetterAction.data.action.redConfirmationNo, 'RCN-TEST-001');
    assert.equal(redLetterAction.data.action.cancelConfirmationAllowed, true);
    assert.ok(redLetterAction.data.action.warnings.some((item) => item.includes('确认单')));
    const lifecycleList = await request(
      baseUrl,
      `/issuer/api/requests/${singleRequest.data.request.id}/lifecycle-actions`,
      { headers: { 'X-Admin-Key': 'test-admin-key' } }
    );
    assert.equal(lifecycleList.response.status, 200);
    assert.equal(lifecycleList.data.actions.length, 1);

    const confirmedMemory = await request(baseUrl, '/v1/invoice-memory', {
      headers: accountHeaders
    });
    assert.equal(confirmedMemory.response.status, 200);
    assert.equal(confirmedMemory.data.memory.templateCount, 1);
    assert.equal(confirmedMemory.data.memory.commonItems[0].source, 'template');
    assert.equal(confirmedMemory.data.memory.commonItems[0].itemName, '*现代服务*咨询服务费');
    assert.equal(confirmedMemory.data.memory.commonItems[0].accountSubjectName, '主营业务收入-咨询服务');
    const templateSearch = await request(
      baseUrl,
      '/v1/invoice-items/search?q=%E5%92%A8%E8%AF%A2&businessScenario=normal',
      { headers: accountHeaders }
    );
    assert.equal(templateSearch.response.status, 200);
    assert.equal(templateSearch.data.results[0].source, 'template');

    const issuedClientList = await request(baseUrl, '/v1/invoice-requests', {
      headers: accountHeaders
    });
    assert.equal(issuedClientList.data.requests[0].canDownloadInvoice, true);
    assert.equal(issuedClientList.data.requests[0].nextActionLabel, '正式发票可下载');

    const subscription = await request(baseUrl, '/v1/notifications/subscription-intents', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({
        scene: 'invoice_issued',
        templateId: 'demo-template-id',
        accepted: true
      })
    });
    assert.equal(subscription.response.status, 201);
    assert.equal(subscription.data.intent.status, 'accepted');

    const notifications = await request(baseUrl, '/v1/notifications', {
      headers: accountHeaders
    });
    assert.equal(notifications.response.status, 200);
    assert.ok(notifications.data.intents.length >= 1);
    assert.ok(notifications.data.logs.length >= 1);

    const otherSeller = await request(baseUrl, '/v1/tenant/seller-profile', {
      headers: otherHeaders
    });
    assert.equal(otherSeller.response.status, 200);
    assert.equal(otherSeller.data.profile, null);
    assert.equal(otherSeller.data.sellerVerification.status, 'missing');

    const first = await request(
      baseUrl,
      '/v1/companies/search?keyword=%E8%8B%8F%E5%B7%9E%E6%98%9F%E6%B2%B3',
      { headers: accountHeaders }
    );
    assert.equal(first.response.status, 200);
    assert.equal(first.data.source, 'qcc');
    assert.equal(first.data.quota.qccCalls, 1);

    const second = await request(
      baseUrl,
      '/v1/companies/search?keyword=%E8%8B%8F%E5%B7%9E%E6%98%9F%E6%B2%B3',
      { headers: accountHeaders }
    );
    assert.equal(second.data.source, 'history');
    assert.equal(second.data.quota.qccCalls, 1);

    const ocr = await request(baseUrl, '/v1/licenses/ocr', {
      method: 'POST',
      headers: { ...accountHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: '123456789012345678901234567890', mimeType: 'image/jpeg' })
    });
    assert.equal(ocr.response.status, 200);
    assert.ok(ocr.data.company.taxNumber);

    const invoiceOcr = await request(baseUrl, '/v1/invoices/ocr', {
      method: 'POST',
      headers: { ...accountHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: '123456789012345678901234567890', mimeType: 'image/jpeg' })
    });
    assert.equal(invoiceOcr.response.status, 200);
    assert.equal(invoiceOcr.data.success, true);
    assert.equal(invoiceOcr.data.provider, 'demo');
    assert.ok(invoiceOcr.data.data.buyer.taxNumber);
    assert.ok(invoiceOcr.data.data.items.length >= 1);

    const saved = await request(baseUrl, '/v1/companies/history', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({ company: ocr.data.company })
    });
    assert.equal(saved.response.status, 201);

    const isolatedHistory = await request(
      baseUrl,
      '/v1/companies/search?keyword=%E8%89%BE%E8%B5%9B%E6%80%9D',
      { headers: otherHeaders }
    );
    assert.notEqual(isolatedHistory.data.source, 'history');

    const history = await request(
      baseUrl,
      '/v1/companies/search?keyword=%E8%89%BE%E8%B5%9B%E6%80%9D',
      { headers: accountHeaders }
    );
    assert.equal(history.data.source, 'history');
    assert.equal(history.data.quota.qccCalls, 1);

    const updated = await request(baseUrl, '/admin/api/accounts/demo_test_account', {
      method: 'PATCH',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ extraQuota: 50, unlimited: true })
    });
    assert.equal(updated.response.status, 200);
    assert.equal(updated.data.quota.unlimited, true);
    assert.equal(updated.data.quota.limit, 52);

    const warningBatch = await request(baseUrl, '/v1/batches', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({
        name: '风险确认测试批次',
        tasks: [{
          buyerName: '风险提示客户有限公司',
          buyerTaxNumber: '91320594MA21R5KQ01',
          invoiceType: '增值税电子普通发票',
          includeTax: true,
          items: [{
            name: '咨询服务费',
            unit: '项',
            quantity: 1,
            unitPrice: 100,
            taxRate: '6%'
          }]
        }]
      })
    });
    assert.equal(warningBatch.response.status, 201);
    assert.ok(warningBatch.data.batch.warningCount > 0);

    const unacknowledgedRisk = await request(baseUrl, '/v1/payments/orders', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({ batchId: warningBatch.data.batch.id })
    });
    assert.equal(unacknowledgedRisk.response.status, 409);
    assert.equal(unacknowledgedRisk.data.code, 'PER_INVOICE_PAYMENT_REMOVED');

    const acknowledgedRisk = await request(baseUrl, '/v1/payments/orders', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({
        batchId: warningBatch.data.batch.id,
        riskAccepted: true
      })
    });
    assert.equal(acknowledgedRisk.response.status, 409);
    assert.equal(acknowledgedRisk.data.code, 'PER_INVOICE_PAYMENT_REMOVED');

    const demoBatch = await request(baseUrl, '/v1/batches/demo', {
      method: 'POST',
      headers: accountHeaders
    });
    assert.equal(demoBatch.response.status, 201);
    assert.equal(demoBatch.data.batch.taskCount, 3);
    assert.equal(demoBatch.data.batch.invalidCount, 1);
    const batchId = demoBatch.data.batch.id;
    const invalidTask = demoBatch.data.batch.tasks.find((task) => task.status === 'invalid');

    const crossTenantBatch = await request(baseUrl, `/v1/batches/${batchId}`, {
      headers: otherHeaders
    });
    assert.equal(crossTenantBatch.response.status, 404);

    const repaired = await request(
      baseUrl,
      `/v1/batches/${batchId}/tasks/${invalidTask.id}`,
      {
        method: 'PATCH',
        headers: accountHeaders,
        body: JSON.stringify({
          buyerName: '苏州艾赛思安全科技有限公司',
          buyerTaxNumber: '91320506MA25XU8P2U',
          buyerAddress: '苏州市吴中区示范路18号',
          items: [{
            name: '*现代服务*咨询服务费',
            specification: '标准',
            unit: '项',
            quantity: 1,
            unitPrice: 800,
            taxRate: '6%'
          }]
        })
      }
    );
    assert.equal(repaired.response.status, 200);
    assert.equal(repaired.data.batch.invalidCount, 0);
    assert.equal(repaired.data.batch.quote.billingMode, 'subscription_quota');

    const payment = await request(baseUrl, '/v1/payments/orders', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({ batchId })
    });
    assert.equal(payment.response.status, 409);
    assert.equal(payment.data.code, 'PER_INVOICE_PAYMENT_REMOVED');

    const submitted = await request(baseUrl, `/v1/batches/${batchId}/confirm`, {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({})
    });
    assert.equal(submitted.response.status, 200);
    assert.equal(submitted.data.charged, false);
    assert.equal(submitted.data.payment, null);
    assert.equal(submitted.data.invoiceRequests.length, 3);
    assert.equal(submitted.data.invoiceRequests[0].sourceChannel, 'batch');
    assert.equal(submitted.data.invoiceRequests[0].buyerMeta.verified, true);
    assert.ok(submitted.data.invoiceRequests[0].policyChecks.length > 0);

    const submittedAgain = await request(baseUrl, `/v1/batches/${batchId}/confirm`, {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({})
    });
    assert.equal(submittedAgain.data.charged, false);

    const otherBatches = await request(baseUrl, '/v1/batches', {
      headers: otherHeaders
    });
    assert.equal(otherBatches.data.batches.length, 0);

    const taxServiceRequest = await request(baseUrl, '/v1/invoice-requests', {
      method: 'POST',
      headers: accountHeaders,
      body: JSON.stringify({
        invoiceType: '增值税电子普通发票',
        includeTax: true,
        businessScenario: 'tax_service',
        scenarioFields: {
          taxServiceType: '纳税申报代理',
          servicePeriod: '2026年7月',
          serviceMatter: '月度申报及税务资料整理'
        },
        buyer: {
          companyName: '涉税字段测试客户有限公司',
          taxNumber: '91320594MA21TAX001'
        },
        buyerMeta: {
          headerType: 'company',
          verified: true,
          selectedCompanyId: '91320594MA21TAX001',
          sourceLabel: '测试企业查询',
          matchStatus: '已选择：涉税字段测试客户有限公司',
          verifiedAt: '2026-06-17T00:00:00.000Z'
        },
        items: [{
          name: '*现代服务*涉税服务费',
          unit: '项',
          quantity: 1,
          unitPrice: 636,
          taxRate: '6%'
        }],
        totalAmount: '636.00',
        sourceChannel: 'item_search'
      })
    });
    assert.equal(taxServiceRequest.response.status, 201, JSON.stringify(taxServiceRequest.data));
    const taxServicePayload = await request(
      baseUrl,
      `/issuer/api/requests/${taxServiceRequest.data.request.id}/automation-payload`,
      { headers: { 'X-Admin-Key': 'test-admin-key' } }
    );
    assert.deepEqual(
      taxServicePayload.data.payload.scenarioFieldDetails.map((item) => [item.key, item.label, item.value]),
      [
        ['taxServiceType', '涉税服务类型', '纳税申报代理'],
        ['servicePeriod', '服务期间', '2026年7月'],
        ['serviceMatter', '服务事项说明', '月度申报及税务资料整理']
      ]
    );

    const locked = await request(baseUrl, '/admin/api/accounts/demo_test_account', {
      method: 'PATCH',
      headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'locked' })
    });
    assert.equal(locked.data.quota.status, 'locked');

    const blocked = await request(
      baseUrl,
      '/v1/companies/search?keyword=%E6%B1%9F%E8%8B%8F%E4%BA%91%E5%B8%86',
      { headers: accountHeaders }
    );
    assert.equal(blocked.response.status, 403);

    console.log('端到端测试通过：登录、租户隔离、按张支付关闭和批量提交均正常。');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
