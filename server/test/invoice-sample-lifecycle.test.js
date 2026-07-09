const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-sample-lifecycle-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.UPLOAD_DIR = path.join(temporaryDirectory, 'uploads');
process.env.ADMIN_KEY = 'test-admin-key';
process.env.PRODUCT_MODE = 'full';

const { createServer } = require('../src/server');
const { readStore, updateStore } = require('../src/store');
const { resolveSampleTemplateImageUrl } = require('../src/invoice-request-query');

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json();
  return { response, data };
}

async function clientLogin(baseUrl) {
  const result = await request(baseUrl, '/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      deviceId: 'sample_lifecycle_device_12345678',
      legacyAccountId: 'sample_lifecycle_account'
    })
  });
  assert.equal(result.response.status, 200);
  return {
    Authorization: `Bearer ${result.data.token}`,
    'Content-Type': 'application/json'
  };
}

async function getTenantId(baseUrl, headers) {
  const result = await request(baseUrl, '/v1/tenant/preferences', { headers });
  assert.equal(result.response.status, 200);
  return result.data.account.tenantId;
}

async function saveSellerProfile(baseUrl, clientHeaders) {
  const seller = await request(baseUrl, '/admin/api/tenant/seller-profile', {
    method: 'PUT',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tenantId: await getTenantId(baseUrl, clientHeaders),
      companyName: '样票生命周期销售方有限公司',
      taxNumber: '91320594MA21TE5TA1',
      address: '苏州市销售方路1号',
      phone: '0512-88889999',
      bankName: '招商银行苏州分行',
      bankAccount: '6214830210000000000',
      payee: '样票收款人',
      reviewer: '样票复核人',
      drawer: '样票开票人',
      taxpayerType: 'general',
      industry: '现代服务',
      taxRegion: '江苏苏州',
      taxMethod: 'general',
      defaultInvoiceMedium: 'digital',
      defaultInvoiceKind: 'normal',
      defaultBusinessScenario: 'normal'
    })
  });
  assert.equal(seller.response.status, 200, JSON.stringify(seller.data));
}

async function createInvoice(baseUrl, headers) {
  const created = await request(baseUrl, '/v1/invoice-requests', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      invoiceType: '增值税电子普通发票',
      includeTax: true,
      buyer: {
        companyName: '样票生命周期客户有限公司',
        taxNumber: '91320594MA21MATURE'
      },
      items: [{
        name: '*现代服务*样票测试费',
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
      remark: '样票生命周期备注',
      buyerMeta: {
        headerType: 'company',
        verified: true,
        selectedCompanyId: '91320594MA21MATURE',
        sourceLabel: '测试企业查询',
        matchStatus: '已选择：样票生命周期客户有限公司',
        verifiedAt: '2026-06-29T00:00:00.000Z'
      }
    })
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  return created.data.request;
}

async function createTollInvoice(baseUrl, headers) {
  const created = await request(baseUrl, '/v1/invoice-requests', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      invoiceType: '数电票（通行费）',
      includeTax: true,
      buyer: {
        companyName: '通行费样票客户有限公司',
        taxNumber: '91320594MA21TL1001'
      },
      special: {
        tollTaxTreatment: 'taxed',
        passDateStart: '2026-07-01',
        passDateEnd: '2026-07-31'
      },
      transport: { vehicleType: '客车', vehicleNumber: '苏E12345' },
      items: [{
        name: '*运输服务*通行费',
        unit: '次',
        quantity: 1,
        unitPrice: 103,
        taxRate: '3%',
        taxClassificationCode: '3010500000000000000',
        taxClassificationName: '运输服务'
      }],
      buyerMeta: {
        headerType: 'company',
        verified: true,
        selectedCompanyId: '91320594MA21TL1001',
        sourceLabel: '测试企业查询',
        matchStatus: '已选择：通行费样票客户有限公司',
        verifiedAt: '2026-07-16T00:00:00.000Z'
      }
    })
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  return created.data.request;
}

async function run() {
  assert.equal(resolveSampleTemplateImageUrl({
    imagePath: '/assets/sample.png',
    imageUrl: 'http://127.0.0.1:8787/assets/sample.png'
  }, { nodeEnv: 'production', publicBaseUrl: '' }), '/assets/sample.png');
  assert.equal(resolveSampleTemplateImageUrl({
    imagePath: '/assets/sample.png',
    imageUrl: 'http://127.0.0.1:8787/assets/sample.png'
  }, { nodeEnv: 'production', publicBaseUrl: 'https://invoice.example.com/' }), 'https://invoice.example.com/assets/sample.png');
  assert.equal(resolveSampleTemplateImageUrl({
    imagePath: '/assets/sample.png'
  }, {
    nodeEnv: 'production',
    productMode: 'sample_only',
    publicBaseUrl: 'https://api.sample.example.cn/'
  }), 'https://api.sample.example.cn/assets/sample.png');

  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const issuerHeaders = { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/json' };

  try {
    const clientHeaders = await clientLogin(baseUrl);
    await saveSellerProfile(baseUrl, clientHeaders);
    const created = await createInvoice(baseUrl, clientHeaders);
    assert.equal(created.sampleSnapshot.buyer.companyName, '样票生命周期客户有限公司');
    assert.equal(created.canClientWithdraw, true);

    const toll = await createTollInvoice(baseUrl, clientHeaders);
    assert.equal(toll.sampleSnapshot.variantKey, 'digital-toll-taxed');
    const tollEdited = await request(baseUrl, `/issuer/api/requests/${toll.id}/sample`, {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({
        operator: '样票开票员',
        reason: '切换通行费税务处理变体',
        special: { tollTaxTreatment: 'non_taxed' }
      })
    });
    assert.equal(tollEdited.response.status, 200, JSON.stringify(tollEdited.data));
    assert.equal(tollEdited.data.request.businessData.tollTaxTreatment, 'non_taxed');
    assert.equal(tollEdited.data.request.special.tollTaxTreatment, 'non_taxed');
    assert.equal(tollEdited.data.request.scenarioFields.tollTaxTreatment, 'non_taxed');
    assert.equal(tollEdited.data.request.sampleSnapshot.variantKey, 'digital-toll-non-taxed');

    const issuerDetail = await request(baseUrl, `/issuer/api/requests/${created.id}`, { headers: issuerHeaders });
    assert.equal(issuerDetail.response.status, 200, JSON.stringify(issuerDetail.data));
    const sharedTemplate = issuerDetail.data.request.samplePreview.sampleTemplate;
    assert.equal(sharedTemplate.coordinateUnit, 'mm');
    assert.equal(sharedTemplate.page.unit, 'mm');
    assert.ok(sharedTemplate.fields.length > 0);
    assert.equal(sharedTemplate.fields.every((field) => field.coordinateUnit === 'mm'), true);
    assert.equal(sharedTemplate.fields.find((field) => field.fieldPath === 'form.remark').value, '样票生命周期备注');
    assert.equal(sharedTemplate.fields.find((field) => field.fieldPath === 'form.drawer').value, '样票开票人');

    const withdrawn = await request(baseUrl, `/v1/invoice-requests/${created.id}/withdraw`, {
      method: 'POST',
      headers: clientHeaders
    });
    assert.equal(withdrawn.response.status, 200, JSON.stringify(withdrawn.data));
    assert.equal(withdrawn.data.request.status, 'draft');
    assert.equal(withdrawn.data.request.canClientEditSample, true);

    const blockedClientResubmit = await request(baseUrl, `/v1/invoice-requests/${created.id}/resubmit`, {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({ invoiceType: '机动车销售统一发票' })
    });
    assert.equal(blockedClientResubmit.response.status, 400);
    assert.equal(blockedClientResubmit.data.code, 'CLIENT_SAMPLE_FIELD_FORBIDDEN');

    const resubmitted = await request(baseUrl, `/v1/invoice-requests/${created.id}/resubmit`, {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({
        buyer: { address: '苏州市样票路1号' },
        remark: '客户撤回后补充地址'
      })
    });
    assert.equal(resubmitted.response.status, 200, JSON.stringify(resubmitted.data));
    assert.equal(resubmitted.data.request.status, 'pending');
    assert.equal(resubmitted.data.request.sampleSnapshot.buyer.address, '苏州市样票路1号');
    const beforeIssuerRevision = resubmitted.data.request.sampleRevision;
    const beforeIssuerSnapshotHash = resubmitted.data.request.sampleSnapshot.snapshotHash;

    for (const patch of [
      { totalAmount: '0.01' },
      { items: { 0: { taxRate: '1%' } } },
      { buyerMeta: { unknownVerificationField: true } }
    ]) {
      const blockedClientSupplement = await request(baseUrl, `/v1/invoice-requests/${created.id}/supplement`, {
        method: 'PATCH',
        headers: clientHeaders,
        body: JSON.stringify(patch)
      });
      assert.equal(blockedClientSupplement.response.status, 400, JSON.stringify(blockedClientSupplement.data));
      assert.equal(blockedClientSupplement.data.code, 'CLIENT_SAMPLE_FIELD_FORBIDDEN');
    }

    const edited = await request(baseUrl, `/issuer/api/requests/${created.id}/sample`, {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({
        operator: '样票开票员',
        reason: '完整修订购方、商品和业务场景',
        buyer: {
          companyName: '样票修订后客户有限公司',
          taxNumber: '91320594MA21ED1T01',
          address: '苏州市修订路2号',
          phone: '0512-66668888',
          bankName: '测试银行',
          bankAccount: '622200001111',
          headerType: 'company'
        },
        items: {
          0: {
            name: '*生产生活服务*财税咨询',
            specification: '年度',
            unit: '项',
            quantity: 2,
            unitPrice: 106
          }
        },
        businessScenario: 'tax_service',
        scenarioFields: {
          taxServiceType: '财税咨询',
          servicePeriod: '2026年度',
          serviceMatter: '年度财税咨询服务'
        },
        transport: { vehicleType: '其他', vehicleNumber: '测试业务字段' },
        remark: '样票字段白名单正向测试'
      })
    });
    assert.equal(edited.response.status, 200, JSON.stringify(edited.data));
    assert.equal(edited.data.request.sampleRevisions.length >= 1, true);
    assert.equal(edited.data.request.sampleSnapshot.buyer.companyName, '样票修订后客户有限公司');
    assert.equal(edited.data.request.sampleSnapshot.buyer.bankName, '测试银行');
    assert.equal(edited.data.request.sampleSnapshot.items[0].quantity, 2);
    assert.equal(edited.data.request.sampleSnapshot.items[0].taxRate, '6%');
    assert.equal(edited.data.request.sampleSnapshot.items[0].taxClassificationCode.length, 19);
    assert.equal(edited.data.request.sampleSnapshot.businessScenario, 'tax_service');
    assert.equal(edited.data.request.sampleSnapshot.scenarioFields.serviceMatter, '年度财税咨询服务');
    assert.equal(edited.data.request.sampleSnapshot.remark, '样票字段白名单正向测试');
    assert.equal(edited.data.request.buyerMeta.sourceLabel, '开票员样票修订');
    assert.ok(edited.data.request.sampleRevision > beforeIssuerRevision);
    assert.notEqual(edited.data.request.sampleSnapshot.snapshotHash, beforeIssuerSnapshotHash);
    assert.equal(edited.data.request.sampleSnapshot.snapshotHash.length, 64);
    assert.equal(edited.data.request.sampleSnapshot.revision, edited.data.request.sampleRevision);
    assert.equal(edited.data.request.sampleSnapshot.productMode, 'full');
    assert.equal(edited.data.request.sampleSnapshot.sellerVerification.status, 'approved');
    assert.equal(edited.data.request.sampleSnapshot.sellerSourceId, edited.data.request.sellerSourceId);
    assert.equal(edited.data.request.sampleSnapshot.sellerSourceHash, edited.data.request.sellerSourceHash);
    assert.equal(
      edited.data.request.executionDecision.sampleSnapshotHash,
      edited.data.request.sampleSnapshot.snapshotHash
    );

    const savedAgain = await request(baseUrl, `/issuer/api/requests/${created.id}/sample`, {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({
        operator: '样票开票员',
        reason: '重复保存也生成独立快照',
        remark: '样票字段白名单正向测试'
      })
    });
    assert.equal(savedAgain.response.status, 200, JSON.stringify(savedAgain.data));
    assert.ok(savedAgain.data.request.sampleRevision > edited.data.request.sampleRevision);
    assert.notEqual(
      savedAgain.data.request.sampleSnapshot.snapshotHash,
      edited.data.request.sampleSnapshot.snapshotHash
    );

    const forbiddenPatches = [
      { seller: { companyName: '伪造销售方' } },
      { totalAmount: '0.01' },
      { invoiceType: '机动车销售统一发票' },
      { drawer: '伪造开票人' },
      { items: { 0: { taxRate: '1%' } } },
      { items: { 0: { taxClassificationCode: '1010101010000000000' } } },
      { items: { 0: { amount: '0.01' } } },
      { special: { unknownField: '越权字段' } }
    ];
    for (const patch of forbiddenPatches) {
      const blockedEdit = await request(baseUrl, `/issuer/api/requests/${created.id}/sample`, {
        method: 'PATCH',
        headers: issuerHeaders,
        body: JSON.stringify({ operator: '样票开票员', ...patch })
      });
      assert.equal(blockedEdit.response.status, 400, JSON.stringify({ patch, response: blockedEdit.data }));
      assert.equal(blockedEdit.data.code, 'ISSUER_SAMPLE_FIELD_FORBIDDEN');
    }

    const restoredScenario = await request(baseUrl, `/issuer/api/requests/${created.id}/sample`, {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({
        operator: '样票开票员',
        reason: '恢复普通业务场景继续验证既有正式流程',
        businessScenario: 'normal',
        scenarioFields: {}
      })
    });
    assert.equal(restoredScenario.response.status, 200, JSON.stringify(restoredScenario.data));
    assert.equal(restoredScenario.data.request.businessScenario, 'normal');

    const reviewing = await request(baseUrl, `/issuer/api/requests/${created.id}`, {
      method: 'PATCH',
      headers: issuerHeaders,
      body: JSON.stringify({
        operator: '样票开票员',
        status: 'reviewing'
      })
    });
    assert.equal(reviewing.response.status, 200, JSON.stringify(reviewing.data));

    const rollback = await request(baseUrl, `/issuer/api/requests/${created.id}/rollback`, {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({
        operator: '样票开票员',
        nextStatus: 'needs_customer_info',
        reason: '请补充付款截图',
        missingTypes: ['attachment'],
        customerMessage: '请上传付款截图，不用重填整张票'
      })
    });
    assert.equal(rollback.response.status, 200, JSON.stringify(rollback.data));
    assert.equal(rollback.data.request.status, 'needs_customer_info');
    assert.equal(rollback.data.request.rollbackInfo.missingTypes[0], 'attachment');

    await request(baseUrl, `/v1/invoice-requests/${created.id}/resubmit`, {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({})
    });
    await request(baseUrl, `/issuer/api/compliance/reviews/${created.id}/approve`, {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({ operator: '样票会计' })
    });
    assert.equal(
      (await readStore()).auditEvents.some((event) => (
        event.action === 'sample_compliance_approved' && event.targetId === created.id
      )),
      true
    );
    await updateStore((store) => {
      const legacyIssued = store.invoiceRequests.find((item) => item.id === created.id);
      legacyIssued.status = 'issued';
      legacyIssued.formalInvoiceNumber = 'SAMPLE-ISSUED-001';
      legacyIssued.formalInvoiceUrl = 'https://example.test/sample.pdf';
    });

    const issuedRollback = await request(baseUrl, `/issuer/api/requests/${created.id}/rollback`, {
      method: 'POST',
      headers: issuerHeaders,
      body: JSON.stringify({
        operator: '样票开票员',
        nextStatus: 'reviewing',
        reason: '尝试普通回退'
      })
    });
    assert.equal(issuedRollback.response.status, 409);
    assert.equal(issuedRollback.data.code, 'ISSUED_POST_ACTION_REQUIRED');

    await updateStore((store) => {
      const legacy = store.invoiceRequests.find((item) => item.id === created.id);
      legacy.productMode = 'sample_only';
      legacy.formalInvoiceNumber = 'LEGACY-FORMAL-001';
      legacy.formalInvoiceUrl = 'https://legacy.example.test/formal.pdf';
      legacy.formalInvoiceFileId = 'legacy_formal_file';
      legacy.formalInvoiceFileIds = ['legacy_formal_file'];
      store.invoiceFiles = store.invoiceFiles || [];
      store.invoiceFiles.push({
        id: 'legacy_formal_file',
        tenantId: legacy.tenantId,
        invoiceRequestId: legacy.id,
        role: 'formal_invoice_pdf',
        originalName: 'legacy-formal.pdf',
        mimeType: 'application/pdf',
        size: 12,
        sha256: 'a'.repeat(64),
        storageProvider: 'local',
        createdAt: new Date().toISOString()
      });
      store.automationJobs = store.automationJobs || [];
      store.automationJobs.push({
        id: 'legacy_automation_job',
        tenantId: legacy.tenantId,
        invoiceRequestId: legacy.id,
        status: 'issued',
        updatedAt: new Date().toISOString()
      });
      store.clientMessages = store.clientMessages || [];
      store.clientMessages.push({
        id: 'legacy_issued_message',
        tenantId: legacy.tenantId,
        accountId: legacy.accountId,
        requestId: legacy.id,
        type: 'issued',
        title: '发票已开具',
        content: '正式发票号码：LEGACY-FORMAL-001'
      });
    });

    const clientList = await request(baseUrl, '/v1/invoice-requests', { headers: clientHeaders });
    const clientLegacy = clientList.data.requests.find((item) => item.id === created.id);
    assert.equal(clientLegacy.formalInvoiceNumber, '');
    assert.equal(clientLegacy.formalInvoiceUrl, '');
    assert.deepEqual(clientLegacy.formalInvoiceFileIds, []);
    assert.equal(clientLegacy.executionSummary, null);
    assert.equal(clientLegacy.canDownloadInvoice, false);
    assert.equal(clientLegacy.nextAction, 'view_sample');
    assert.ok(clientLegacy.samplePreview.sampleTemplate.fields.length > 0);

    const clientMessages = await request(baseUrl, '/v1/messages', { headers: clientHeaders });
    assert.equal(clientMessages.response.status, 200);
    assert.equal(clientMessages.data.messages.some((item) => item.type === 'issued'), false);
    const hiddenMessageRead = await request(baseUrl, '/v1/messages/legacy_issued_message/read', {
      method: 'POST',
      headers: clientHeaders
    });
    assert.equal(hiddenMessageRead.response.status, 404);

    const issuerList = await request(baseUrl, '/issuer/api/requests', { headers: issuerHeaders });
    const issuerLegacy = issuerList.data.requests.find((item) => item.id === created.id);
    assert.equal(issuerLegacy.formalInvoiceNumber, '');
    assert.equal(issuerLegacy.formalInvoiceUrl, '');
    assert.deepEqual(issuerLegacy.formalInvoiceFileIds, []);
    assert.deepEqual(issuerLegacy.invoiceFiles, []);

    const sanitizedDetail = await request(baseUrl, `/issuer/api/requests/${created.id}`, { headers: issuerHeaders });
    assert.equal(sanitizedDetail.data.request.formalInvoiceNumber, '');
    assert.equal(sanitizedDetail.data.request.formalInvoiceUrl, '');
    assert.deepEqual(sanitizedDetail.data.request.formalInvoiceFileIds, []);
    assert.deepEqual(sanitizedDetail.data.request.invoiceFiles, []);
    assert.equal(sanitizedDetail.data.request.executionSummary, null);
    assert.equal(sanitizedDetail.data.request.clientMessages.some((item) => item.type === 'issued'), false);
    assert.equal(sanitizedDetail.data.request.issuerChecklist.at(-1), '核对附件并保存样票');
    assert.ok(sanitizedDetail.data.request.samplePreview.sampleTemplate.fields.length > 0);

    console.log('样票快照、撤回、人工编辑、结构化回退测试通过。');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
