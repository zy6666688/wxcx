'use strict';

const assert = require('node:assert/strict');
const { buildInvoiceSchema } = require('../../utils/invoice-schema');
const {
  buildInvoiceCapability,
  normalizeEntryMode,
  stableHash
} = require('../src/invoice-capability-service');
const {
  freezeInvoiceRequestSnapshot
} = require('../src/invoice-request-contract-service');
const {
  assertNoClientSampleTemplateFields,
  buildRequest
} = require('../src/invoice-request-factory');
const { buildSamplePreview } = require('../src/invoice-request-query');
const { buildBatch } = require('../src/batch-service');

function seller(overrides = {}) {
  return {
    companyName: '能力目录销售方有限公司',
    taxNumber: '91320594MA21CAP001',
    address: '江苏省苏州市工业园区能力路1号',
    phone: '0512-88886666',
    bankName: '测试银行苏州分行',
    bankAccount: '6214830210000000000',
    payee: '收款人',
    reviewer: '复核人',
    drawer: '开票人',
    taxpayerType: 'general',
    industry: '现代服务',
    taxRegion: '江苏苏州',
    taxMethod: 'general',
    defaultInvoiceMedium: 'digital',
    defaultInvoiceKind: 'normal',
    defaultBusinessScenario: 'normal',
    updatedAt: '2026-07-14T00:00:00.000Z',
    ...overrides
  };
}

const normalSchema = buildInvoiceSchema({
  invoiceType: '数电票（普通）',
  businessScenario: 'normal'
});

const blueAuto = buildInvoiceCapability(normalSchema, {
  entryMode: 'scan_order',
  actionType: 'blue',
  amount: '10000.00'
}, seller());
assert.equal(blueAuto.productVisible, true);
assert.equal(blueAuto.mode, 'auto');
assert.equal(blueAuto.reasonCodes.includes('AUTO_WHITELIST_MATCH'), true);
assert.equal(blueAuto.binding.regionKey, 'jiangsu-suzhou');
assert.equal(blueAuto.capabilityKey.length, 64);

const blueOverLimit = buildInvoiceCapability(normalSchema, {
  entryMode: 'scan_order',
  actionType: 'blue',
  amount: '10000.01'
}, seller());
assert.equal(blueOverLimit.mode, 'manual');
assert.equal(blueOverLimit.reasonCodes.includes('BLUE_AUTO_LIMIT_EXCEEDED'), true);
assert.notEqual(blueOverLimit.capabilityKey, blueAuto.capabilityKey);

const dailyOverLimit = buildInvoiceCapability(normalSchema, {
  entryMode: 'scan_order',
  actionType: 'blue',
  amount: '100.00',
  tenantDailyUsedCents: 9995000
}, seller());
assert.equal(dailyOverLimit.mode, 'manual');
assert.equal(dailyOverLimit.reasonCodes.includes('TENANT_DAILY_AUTO_LIMIT_EXCEEDED'), true);

const redAuto = buildInvoiceCapability(normalSchema, {
  entryMode: 'red_letter',
  actionType: 'red',
  amount: '-5000.00',
  redLetterMode: 'full',
  originalIssuedBySystem: true,
  counterpartyConfirmationRequired: false
}, seller());
assert.equal(redAuto.mode, 'auto');

const unvalidatedRegion = buildInvoiceCapability(normalSchema, {
  entryMode: 'manual',
  actionType: 'blue',
  amount: '100.00'
}, seller({ taxRegion: '上海' }));
assert.equal(unvalidatedRegion.mode, 'unavailable');
assert.equal(unvalidatedRegion.reasonCodes.includes('REGION_NOT_VALIDATED'), true);

const captureSchema = buildInvoiceSchema({ invoiceType: '火车票', businessScenario: 'normal' });
const captureOnly = buildInvoiceCapability(captureSchema, {}, {});
assert.equal(captureOnly.productVisible, true);
assert.equal(captureOnly.mode, 'capture_only');

const versionChanged = buildInvoiceCapability(normalSchema, {
  entryMode: 'manual',
  actionType: 'blue',
  amount: '100.00',
  previousCapabilityKey: 'old-capability-key'
}, seller());
assert.equal(versionChanged.precheckRequired, true);
assert.equal(versionChanged.reasonCodes.includes('CAPABILITY_VERSION_CHANGED'), true);
assert.throws(() => normalizeEntryMode('unknown'), (error) => error.code === 'INVOICE_ENTRY_MODE_INVALID');

const request = {
  id: 'request_contract_1',
  tenantId: 'tenant_contract',
  accountId: 'account_contract',
  invoiceType: '数电票（普通）',
  invoiceMedium: 'digital',
  invoiceKind: 'normal',
  businessScenario: 'normal',
  layoutTemplate: 'rail',
  variantKey: '火车票::normal',
  scenarioFields: {},
  priceMode: 'tax_included',
  includeTax: true,
  buyer: { companyName: '能力目录购买方有限公司', taxNumber: '91320594MA21CAP002' },
  seller: seller(),
  items: [{
    name: '*现代服务*测试服务费',
    unit: '项',
    quantity: 1,
    unitPrice: 106,
    taxRate: '6%',
    amountWithoutTax: '100.00',
    taxAmount: '6.00',
    amount: '106.00',
    amountWithTax: '106.00',
    taxClassificationCode: '3040603990000000000'
  }],
  totalWithoutTax: '100.00',
  totalTax: '6.00',
  totalAmount: '106.00',
  totalUppercase: '壹佰零陆元整',
  remark: '',
  special: {},
  transport: {},
  sampleRevision: 1,
  sampleSnapshot: null,
  executionDecision: { mode: 'auto', capabilityKey: blueAuto.capabilityKey },
  billingReservationId: 'reservation-old'
};
const store = {
  sellerProfiles: { tenant_contract: seller() },
  invoiceRequests: [request],
  invoiceLifecycleActions: []
};
const firstFreeze = freezeInvoiceRequestSnapshot(store, request, { entryMode: 'manual' });
assert.equal(firstFreeze.invalidated, false);
assert.equal(request.entryMode, 'manual');
assert.equal(request.sampleSnapshot.revision, 1);
assert.equal(request.sampleSnapshot.template.version.length, 64);
assert.equal(request.sampleSnapshot.variantKey, '数电票（普通）::normal');
assert.equal(request.sampleSnapshot.templateKey, 'digital');
assert.equal(request.sampleSnapshot.contractSha256.length, 64);
assert.equal(request.sampleSnapshot.sampleTemplateRef.templateKey, 'digital');
assert.equal(request.sampleSnapshot.sampleTemplateRef.variantKey, '数电票（普通）::normal');
assert.equal(request.sampleSnapshot.sampleTemplateRef.contractSha256, request.sampleSnapshot.contractSha256);
assert.equal(Object.hasOwn(request.sampleSnapshot, 'evidenceBundleSha256'), true);
assert.equal(request.sampleSnapshot.regionKey, 'CN-32');
assert.equal(request.sampleSnapshot.partyRoleMode, 'standard_sale');
assert.equal(request.sampleSnapshot.template.contractSha256, request.sampleSnapshot.contractSha256);
assert.equal(request.sampleSnapshot.schema.version, 'invoice-schema-2026-07-v1');
assert.equal(request.sampleSnapshot.rule.version.includes('cn-vat-2026-02'), true);
assert.equal(request.sampleSnapshot.templateContract.key, 'digital');
assert.equal(request.sampleSnapshot.templateContract.variantKey, '数电票（普通）::normal');
assert.equal(request.sampleSnapshot.templateContract.partyRoleMode, 'standard_sale');
assert.deepEqual(request.sampleSnapshot.templateContract.fixedValues, {});
assert.deepEqual(request.sampleSnapshot.templateContract.valueSources, {});
assert.equal(request.sampleSnapshot.templateContract.page.unit, 'mm');
assert.equal(request.sampleSnapshot.templateContract.imagePath.includes('/assets/invoice-samples/generated/'), true);
assert.equal(Object.hasOwn(request.sampleSnapshot.templateContract, 'imageSha256'), true);
assert.equal(Object.hasOwn(request.sampleSnapshot.templateContract, 'imageMissingKey'), true);
assert.match(request.sampleSnapshot.templateContract.imageSha256, /^[a-f0-9]{64}$/);
assert.equal(request.sampleSnapshot.templateContract.imageMissingKey, '');
assert.equal(request.sampleSnapshot.templateContract.fields.length > 0, true);
assert.equal(request.sampleSnapshot.templateContract.fields.every((field) => (
  field.coordinateUnit === 'mm'
    && ['generated_visual_agent_approved', 'millimeter_contract'].includes(field.coordinateSource)
    && ['x', 'y', 'w', 'h'].every((key) => Number.isFinite(Number(field[key])))
    && ['x', 'y', 'w', 'h'].every((key) => Number.isFinite(Number(field.layoutPercent[key])))
)), true);
assert.equal(stableHash(request.sampleSnapshot.templateContract), request.sampleSnapshot.templateVersion);

const frozenPreview = buildSamplePreview(request);
assert.equal(frozenPreview.sampleTemplateStatus, 'frozen');
assert.equal(frozenPreview.sampleTemplateStale, false);
assert.equal(frozenPreview.sampleTemplate.key, request.sampleSnapshot.templateContract.key);
assert.deepEqual(
  frozenPreview.sampleTemplate.fields.map(({ fieldPath, x, y, w, h }) => ({ fieldPath, x, y, w, h })),
  request.sampleSnapshot.templateContract.fields.map(({ fieldPath, x, y, w, h }) => ({ fieldPath, x, y, w, h }))
);

const invalidContractRequest = JSON.parse(JSON.stringify(request));
invalidContractRequest.sampleSnapshot.templateContract.fields[0].x += 1;
const invalidContractPreview = buildSamplePreview(invalidContractRequest);
assert.equal(invalidContractPreview.sampleTemplateStatus, 'stale');
assert.equal(invalidContractPreview.sampleTemplate, null);
assert.equal(invalidContractPreview.sampleTemplateStaleReason, 'SAMPLE_TEMPLATE_CONTRACT_INVALID');

const changedAssetRequest = JSON.parse(JSON.stringify(request));
changedAssetRequest.sampleSnapshot.templateContract.imageSha256 = 'f'.repeat(64);
changedAssetRequest.sampleSnapshot.templateContract.imageMissingKey = '';
changedAssetRequest.sampleSnapshot.templateVersion = stableHash(changedAssetRequest.sampleSnapshot.templateContract);
const changedAssetPreview = buildSamplePreview(changedAssetRequest);
assert.equal(changedAssetPreview.sampleTemplateStatus, 'stale');
assert.equal(changedAssetPreview.sampleTemplateStaleReason, 'SAMPLE_TEMPLATE_ASSET_CHANGED');

const legacyRequest = JSON.parse(JSON.stringify(request));
delete legacyRequest.sampleSnapshot.templateContract;
const legacyPreview = buildSamplePreview(legacyRequest);
assert.equal(legacyPreview.sampleTemplateStatus, 'legacy_verified');
assert.equal(legacyPreview.sampleTemplateStale, false);

const staleLegacyContractRequest = JSON.parse(JSON.stringify(legacyRequest));
staleLegacyContractRequest.sampleSnapshot.contractSha256 = '0'.repeat(64);
const staleLegacyContractPreview = buildSamplePreview(staleLegacyContractRequest);
assert.equal(staleLegacyContractPreview.sampleTemplateStatus, 'stale');
assert.equal(staleLegacyContractPreview.sampleTemplateStaleReason, 'SAMPLE_TEMPLATE_CONTRACT_CHANGED');

const staleLegacyEvidenceRequest = JSON.parse(JSON.stringify(legacyRequest));
staleLegacyEvidenceRequest.sampleSnapshot.evidenceBundleSha256 = '1'.repeat(64);
const staleLegacyEvidencePreview = buildSamplePreview(staleLegacyEvidenceRequest);
assert.equal(staleLegacyEvidencePreview.sampleTemplateStatus, 'stale');
assert.equal(staleLegacyEvidencePreview.sampleTemplateStaleReason, 'SAMPLE_EVIDENCE_CHANGED');
const oldFieldHash = request.sampleSnapshot.fieldHash;
request.executionDecision = { mode: 'auto', capabilityKey: request.sampleSnapshot.capabilityKey };
request.billingReservationId = 'reservation-old';
request.remark = '修改后必须失效';
const secondFreeze = freezeInvoiceRequestSnapshot(store, request);
assert.equal(secondFreeze.invalidated, true);
assert.notEqual(request.sampleSnapshot.fieldHash, oldFieldHash);
assert.equal(request.sampleSnapshot.revision, 2);
assert.equal(request.executionDecision.mode, 'auto');
assert.equal(request.executionPrecheckRequired, true);
assert.equal(request.executionDecision.capabilityKey, request.sampleSnapshot.capabilityKey);
assert.equal(request.billingReservationId, '');
assert.deepEqual(request.contractInvalidation.reasonCodes, ['SAMPLE_FIELDS_CHANGED']);

request.sampleContractState.templateContractSha256 = '0'.repeat(64);
const thirdFreeze = freezeInvoiceRequestSnapshot(store, request);
assert.equal(thirdFreeze.templateChanged, true);
assert.equal(request.sampleSnapshot.revision, 3);
assert.deepEqual(request.contractInvalidation.reasonCodes, ['SAMPLE_TEMPLATE_CHANGED']);

function requestInput(invoiceType, selection = {}) {
  return {
    invoiceType,
    invoiceMedium: 'digital',
    invoiceKind: 'normal',
    businessScenario: 'normal',
    buyer: { companyName: '样票变体购买方有限公司', taxNumber: '91320594MA21CAP002' },
    items: [{
      name: '*现代服务*测试服务费',
      unit: '项',
      quantity: 1,
      unitPrice: 106,
      taxRate: '6%',
      taxClassificationCode: '3040603990000000000',
      taxClassificationName: '生产生活服务'
    }],
    ...selection
  };
}

function requestStore(sellerProfile = seller()) {
  return {
    sellerProfiles: {
      tenant_contract: { ...sellerProfile, verificationStatus: 'approved' }
    },
    sellerProfileChangeRequests: [],
    invoiceRequests: [],
    executionPermits: [],
    automationCapabilities: [],
    taxMappings: {},
    tenantSettings: {}
  };
}

const requestIdentity = { tenantId: 'tenant_contract', accountId: 'account_contract' };
assert.throws(
  () => assertNoClientSampleTemplateFields({ variantKey: 'taxi-cn-32' }),
  (error) => error.code === 'CLIENT_SAMPLE_TEMPLATE_FIELDS_FORBIDDEN'
    && error.fields.includes('variantKey')
);
assert.throws(
  () => assertNoClientSampleTemplateFields({ sampleSnapshot: { variantKey: 'taxi-cn-32' } }),
  (error) => error.code === 'CLIENT_SAMPLE_TEMPLATE_FIELDS_FORBIDDEN'
    && error.fields.includes('sampleSnapshot')
);
assert.throws(
  () => assertNoClientSampleTemplateFields({ partyRoleMode: 'reverse_purchase' }),
  (error) => error.code === 'CLIENT_SAMPLE_TEMPLATE_FIELDS_FORBIDDEN'
    && error.fields.includes('partyRoleMode')
);
assert.throws(
  () => buildRequest(requestStore(), requestIdentity, requestInput('数电票（通行费）')),
  (error) => error.code === 'TOLL_TAX_TREATMENT_REQUIRED'
);
assert.throws(
  () => buildRequest(requestStore(), requestIdentity, requestInput('数电票（通行费）', {
    scenarioFields: { tollTaxTreatment: 'taxed' },
    special: { tollTaxTreatment: 'non_taxed' }
  })),
  (error) => error.code === 'TOLL_TAX_TREATMENT_CONFLICT'
);

const taxedToll = buildRequest(requestStore(), requestIdentity, requestInput('数电票（通行费）', {
  special: {
    tollTaxTreatment: 'taxed',
    passDateStart: '2026-07-01',
    passDateEnd: '2026-07-31'
  },
  transport: { vehicleType: '客车', vehicleNumber: '苏E12345' }
}));
assert.equal(taxedToll.businessData.tollTaxTreatment, 'taxed');
assert.equal(taxedToll.scenarioFields.tollTaxTreatment, 'taxed');
assert.equal(taxedToll.special.tollTaxTreatment, 'taxed');
assert.equal(taxedToll.sampleSnapshot.variantKey, 'digital-toll-taxed');
assert.equal(taxedToll.sampleSnapshot.regionKey, 'CN-32');
assert.equal(taxedToll.sampleSnapshot.businessData.tollTaxTreatment, 'taxed');

const nonTaxedTollInput = requestInput('数电票（通行费）', {
  businessData: { tollTaxTreatment: 'non_taxed' },
  special: { passDateStart: '2026-07-01', passDateEnd: '2026-07-31' },
  transport: { vehicleType: '客车', vehicleNumber: '苏E12345' }
});
nonTaxedTollInput.items[0].taxRate = '0%';
const nonTaxedToll = buildRequest(requestStore(), requestIdentity, nonTaxedTollInput);
assert.equal(nonTaxedToll.sampleSnapshot.variantKey, 'digital-toll-non-taxed');

assert.throws(
  () => buildRequest(
    requestStore(seller({ taxRegion: '上海', address: '上海市浦东新区测试路1号' })),
    requestIdentity,
    requestInput('出租车发票')
  ),
  (error) => error.code === 'SAMPLE_VARIANT_REGION_UNAVAILABLE'
);
const jiangsuTaxi = buildRequest(requestStore(), requestIdentity, requestInput('出租车发票'));
assert.equal(jiangsuTaxi.sampleSnapshot.variantKey, 'taxi-cn-32');
assert.equal(jiangsuTaxi.sampleSnapshot.regionKey, 'CN-32');

assert.throws(
  () => buildRequest(requestStore(), requestIdentity, requestInput('二手车销售统一发票')),
  (error) => error.code === 'USED_VEHICLE_TRADE_MODE_REQUIRED'
);
assert.throws(
  () => buildRequest(requestStore(), requestIdentity, requestInput('二手车销售统一发票', {
    special: { usedVehicleTradeMode: 'auction' }
  })),
  (error) => error.code === 'USED_VEHICLE_TRADE_MODE_UNAVAILABLE'
);
const usedVehicle = buildRequest(requestStore(), requestIdentity, requestInput('二手车销售统一发票', {
  special: {
    usedVehicleTradeMode: 'dealer_self_sale',
    vehicleModel: 'TEST-MODEL',
    vin: 'TESTVIN00000000001'
  }
}));
assert.equal(usedVehicle.special.usedVehicleTradeMode, 'dealer_self_sale');
assert.equal(usedVehicle.sampleSnapshot.partyRoleMode, 'standard_sale');

assert.throws(
  () => buildRequest(requestStore(), requestIdentity, requestInput('数电票（机动车）', {
    special: {
      vehicleModel: 'TEST-MODEL',
      vin: 'TESTVIN00000000001',
      engineNumber: 'TEST-ENGINE-001'
    }
  })),
  (error) => error.code === 'SAMPLE_FIELD_PROJECTION_CONFLICT'
);

const agriculturalPurchase = buildRequest(requestStore(), requestIdentity, {
  ...requestInput('数电票（普通）'),
  businessScenario: 'agricultural_purchase',
  scenarioFields: {
    agriculturalSellerName: '测试农户',
    agriculturalSellerIdNumber: 'TEST-ID-0001',
    agriculturalSellerPhone: '13800000000',
    agriculturalProductName: '测试农产品',
    agriculturalSelfProducedFlag: '是',
    agriculturalInvoiceRegistrationFlag: '是',
    agriculturalLocalIssueFlag: '是',
    agriculturalSummaryIssueFlag: '否',
    agriculturalQuantity: '10',
    agriculturalUnit: '千克',
    agriculturalUnitPrice: '10',
    agriculturalTotalAmount: '100'
  }
});
assert.equal(agriculturalPurchase.partyRoleMode, 'reverse_purchase');
assert.equal(agriculturalPurchase.sampleSnapshot.partyRoleMode, 'reverse_purchase');
const agriculturalStore = requestStore();
agriculturalStore.invoiceRequests.push(agriculturalPurchase);
freezeInvoiceRequestSnapshot(agriculturalStore, agriculturalPurchase);
const agriculturalPreview = buildSamplePreview(agriculturalPurchase);
assert.equal(agriculturalPreview.partyRoleMode, 'reverse_purchase');
const agriculturalFieldValues = Object.fromEntries(
  agriculturalPreview.sampleTemplate.fields.map((field) => [field.fieldPath, field.value])
);
assert.equal(agriculturalFieldValues['form.companyName'], agriculturalPurchase.seller.companyName);
assert.equal(agriculturalFieldValues['seller.companyName'], '测试农户');
assert.equal(agriculturalFieldValues['items.0.name'], '测试农产品');

const tollBatchTask = {
  buyerName: '通行费批量客户有限公司',
  buyerTaxNumber: '91320594MA21BAT001',
  invoiceType: '数电票（通行费）',
  items: [{
    name: '*运输服务*通行费',
    unit: '次',
    quantity: 1,
    unitPrice: 103,
    taxRate: '3%',
    taxClassificationCode: '3010500000000000000'
  }]
};
const missingTreatmentBatch = buildBatch('acct-batch', 'tenant-batch', {
  tasks: [tollBatchTask]
}, { sellerProfile: seller() });
assert.equal(missingTreatmentBatch.tasks[0].status, 'invalid');
assert.ok(missingTreatmentBatch.tasks[0].errors.includes('票面信息缺失：通行费税务处理'));
const selectedTreatmentBatch = buildBatch('acct-batch', 'tenant-batch', {
  tasks: [{ ...tollBatchTask, special: { tollTaxTreatment: 'non_taxed' } }]
}, { sellerProfile: seller() });
assert.equal(selectedTreatmentBatch.tasks[0].errors.includes('票面信息缺失：通行费税务处理'), false);

console.log('invoice capability and sample contract test passed');
