'use strict';

const assert = require('assert');
const { getAllTypes, getSpecialFieldDefinitions } = require('../../utils/invoice-types-config');
const {
  OFFICIAL_BASIC_FIELD_PATHS,
  canonicalMillimeterField,
  getSampleTemplate,
  listSampleTemplateIssues
} = require('../../utils/invoice-sample-template-config');
const {
  CONTRACT_VERSION,
  coordinateFor,
  profileFor
} = require('../../utils/generated-sample-coordinate-contract');

function run() {
  assert.equal(CONTRACT_VERSION, 'generated-visual-coordinate-v7');
  assert.equal(
    profileFor({ imagePath: '/assets/invoice-samples/generated/electronic-normal.png' }).name,
    'electronic'
  );
  const electronicItem = coordinateFor({
    templateKey: 'electronic',
    variantKey: '',
    imagePath: '/assets/invoice-samples/generated/electronic-normal.png',
    fieldPath: 'items.0.name',
    page: { width: 210, height: 105 }
  });
  assert.equal(electronicItem.y, 44.94);
  assert.equal(electronicItem.coordinateProfile, 'electronic');
  const electronicNumber = coordinateFor({
    templateKey: 'electronic',
    imagePath: '/assets/invoice-samples/generated/electronic-normal.png',
    fieldPath: 'form.invoiceNumber',
    page: { width: 210, height: 105 }
  });
  const electronicDate = coordinateFor({
    templateKey: 'electronic',
    imagePath: '/assets/invoice-samples/generated/electronic-normal.png',
    fieldPath: 'form.invoiceDate',
    page: { width: 210, height: 105 }
  });
  assert.equal(electronicDate.x, electronicNumber.x, 'electronic invoice date must align below the invoice number');
  assert.ok(electronicDate.y > electronicNumber.y, 'electronic invoice date must stay below the invoice number');
  assert.deepEqual(
    canonicalMillimeterField({
      fieldPath: 'form.remark',
      label: '备注',
      coordinateUnit: 'mm',
      coordinateSource: 'millimeter_contract',
      x: 21,
      y: 10.5,
      w: 42,
      h: 5.25
    }, { width: 210, height: 105 }),
    {
      fieldPath: 'form.remark',
      label: '备注',
      coordinateUnit: 'mm',
      coordinateSource: 'millimeter_contract',
      x: 21,
      y: 10.5,
      w: 42,
      h: 5.25,
      editable: true,
      layoutPercent: { x: 10, y: 10, w: 20, h: 5 }
    }
  );
  assert.deepEqual(listSampleTemplateIssues(), []);
  getAllTypes().forEach((type) => {
    const template = getSampleTemplate({
      invoiceType: type.key,
      layoutTemplate: type.group,
      buyer: { companyName: '测试购买方', taxNumber: '913200000000000000' },
      items: [
        { name: '服务费A', unitPrice: '100.00' },
        { name: '服务费B', unitPrice: '88.00' }
      ],
      special: {},
      transport: {},
      scenarioFields: {}
    });
    assert.ok(template.imageUrl.includes('/assets/'), type.key);
    assert.equal(template.coordinateUnit, 'mm', type.key);
    assert.ok(template.page.width > 0 && template.page.height > 0, type.key);
    assert.ok(template.fields.every((field) => field.coordinateUnit === 'mm'), type.key);
    assert.ok(template.fields.length > 0, type.key);
  });
  const roll = getSampleTemplate({
    invoiceType: '增值税普通发票（卷式）',
    buyer: {},
    items: [
      { name: '服务费A', unitPrice: '100.00' },
      { name: '服务费B', unitPrice: '88.00' }
    ],
    special: {},
    transport: {},
    scenarioFields: {}
  });
  assert.ok(roll.fields.some((field) => field.fieldPath === 'items.1.unitPrice'));
  assert.equal(roll.fields.filter((field) => field.fieldPath.endsWith('.taxAmount')).length, 1);
  assert.deepEqual(roll.page, { width: 76, height: 177.8, unit: 'mm' });

  const digital = getSampleTemplate({
    invoiceType: '数电票（普通）',
    buyer: {},
    seller: {},
    items: [{}],
    special: {},
    transport: {},
    scenarioFields: {}
  });
  const digitalPaths = new Set(digital.fields.map((field) => field.fieldPath));
  OFFICIAL_BASIC_FIELD_PATHS.forEach((fieldPath) => {
    assert.ok(digitalPaths.has(fieldPath), `missing official basic field: ${fieldPath}`);
  });
  const baseItemName = digital.fields.find((field) => field.fieldPath === 'items.0.name');
  const baseItemSpecification = digital.fields.find((field) => field.fieldPath === 'items.0.specification');
  assert.ok(baseItemName.x + baseItemName.w <= baseItemSpecification.x, '项目名称与规格型号不得重叠');

  const forcedCaptureTemplate = getSampleTemplate({
    invoiceType: '火车票',
    layoutTemplate: 'digital',
    variantKey: '数电票（普通）::normal',
    businessScenario: 'normal',
    special: {}
  });
  assert.equal(forcedCaptureTemplate.key, 'rail', '服务端票种映射必须覆盖客户端伪造的模板族');
  assert.equal(forcedCaptureTemplate.variantKey, '火车票::normal');
  ['rail', 'air', 'taxi'].forEach((templateKey) => {
    const type = getAllTypes().find((item) => item.group === templateKey);
    const paths = getSampleTemplate({ invoiceType: type.key, businessScenario: 'normal' })
      .fields.map((field) => field.fieldPath);
    assert.equal(paths.some((fieldPath) => /^(seller\.|items\.|totals\.)/.test(fieldPath)), false, type.key);
    assert.equal(paths.includes('form.companyName'), false, type.key);
    assert.equal(paths.includes('form.taxNumber'), false, type.key);
  });

  const jiangsuTaxi = getSampleTemplate({
    invoiceType: '出租车发票',
    variantKey: 'forged-client-variant',
    seller: { taxRegion: '江苏苏州' }
  });
  assert.equal(jiangsuTaxi.variantKey, 'taxi-cn-32');
  assert.equal(jiangsuTaxi.regionKey, 'CN-32');
  assert.equal(jiangsuTaxi.available, true);
  assert.deepEqual(jiangsuTaxi.page, { width: 127, height: 44, unit: 'mm' });
  const outsideJiangsuTaxi = getSampleTemplate({
    invoiceType: '出租车发票',
    regionKey: 'CN-31'
  });
  assert.equal(outsideJiangsuTaxi.available, false);
  assert.equal(outsideJiangsuTaxi.unavailableReason, 'SAMPLE_VARIANT_REGION_UNAVAILABLE');

  const taxedToll = getSampleTemplate({
    invoiceType: '数电票（通行费）',
    businessData: { tollTaxTreatment: 'taxed' },
    variantKey: 'forged-client-variant'
  });
  assert.equal(taxedToll.variantKey, 'digital-toll-taxed');
  assert.equal(taxedToll.available, true);
  const nonTaxedToll = getSampleTemplate({
    invoiceType: '数电票（通行费）',
    special: {
      tollTaxTreatment: 'non_taxed',
      passDateStart: '2026-07-01',
      passDateEnd: '2026-07-31'
    },
    transport: { vehicleType: '客车', vehicleNumber: '苏E12345' },
    items: [{ name: '*运输服务*通行费', taxRate: '0%' }]
  });
  assert.equal(nonTaxedToll.variantKey, 'digital-toll-non-taxed');
  assert.equal(nonTaxedToll.fields.find((field) => field.fieldPath === 'items.0.taxRate').value, '不征税');
  const tollPaths = new Set(nonTaxedToll.fields.map((field) => field.fieldPath));
  [
    'items.0.name',
    'transport.vehicleType',
    'transport.vehicleNumber',
    'form.special.passDateStart',
    'form.special.passDateEnd',
    'items.0.amount',
    'items.0.taxRate',
    'items.0.taxAmount'
  ]
    .forEach((fieldPath) => assert.ok(tollPaths.has(fieldPath), fieldPath));
  ['form.special.passDate', 'form.special.tollEntry', 'form.special.tollExit']
    .forEach((fieldPath) => assert.equal(tollPaths.has(fieldPath), false, fieldPath));
  const unselectedToll = getSampleTemplate({ invoiceType: '数电票（通行费）' });
  assert.equal(unselectedToll.available, false);
  assert.equal(unselectedToll.selectionRequired, true);
  assert.equal(unselectedToll.unavailableReason, 'TOLL_TAX_TREATMENT_REQUIRED');
  assert.deepEqual(
    getSpecialFieldDefinitions('数电票（通行费）').find((item) => item.key === 'tollTaxTreatment'),
    {
      key: 'tollTaxTreatment',
      label: '通行费税务处理',
      placeholder: '请选择征税或不征税',
      inputType: 'select',
      options: ['征税', '不征税'],
      optionValues: ['taxed', 'non_taxed'],
      required: true
    }
  );
  assert.equal(
    getSampleTemplate({ invoiceType: '数电票（普通）', businessScenario: 'toll' }).variantKey,
    '数电票（普通）::toll',
    '普通数电票 toll 场景不得被重复拆分'
  );

  [
    ['数电票（机动车）', 'digital-vehicle', 210, 105],
    ['机动车销售统一发票', 'motor-vehicle-uniform', 241, 177.8],
    ['二手车销售统一发票', 'used-vehicle-uniform', 241, 178]
  ].forEach(([invoiceType, variantKey, width, height]) => {
    const template = getSampleTemplate({ invoiceType });
    assert.equal(template.variantKey, variantKey);
    assert.deepEqual(template.page, { width, height, unit: 'mm' });
  });

  const digitalVehicle = getSampleTemplate({
    invoiceType: '数电票（机动车）',
    special: { vehicleModel: '测试车型 A', vin: 'TESTVIN00000000001', engineNumber: 'EN-001' },
    items: [{ name: '*机动车*机动车', amount: '100.00' }],
    totalWithoutTax: '100.00'
  });
  const digitalVehicleValues = new Map(digitalVehicle.fields.map((field) => [field.fieldPath, field.value]));
  assert.equal(digitalVehicleValues.get('items.0.name'), '测试车型 A');
  assert.equal(digitalVehicleValues.get('items.0.specification'), 'TESTVIN00000000001');
  assert.equal(digitalVehicleValues.get('items.0.unit'), '辆');
  assert.equal(digitalVehicleValues.get('items.0.quantity'), '1');
  assert.equal(digitalVehicleValues.get('items.0.amount'), '100.00');
  assert.equal(digitalVehicle.available, true);
  assert.ok(digitalVehicle.projectionRules.some((rule) => rule.targetPath === 'items.0.name'));
  const conflictingDigitalVehicle = getSampleTemplate({
    invoiceType: '数电票（机动车）',
    special: { vehicleModel: '测试车型 A', vin: 'TESTVIN00000000001' },
    items: [{ name: '另一车型' }]
  });
  assert.equal(conflictingDigitalVehicle.available, false);
  assert.equal(conflictingDigitalVehicle.unavailableReason, 'SAMPLE_FIELD_PROJECTION_CONFLICT');
  assert.equal(conflictingDigitalVehicle.projectionIssues[0].targetPath, 'items.0.name');

  for (const invoiceType of ['机动车销售统一发票', '二手车销售统一发票']) {
    const special = invoiceType === '二手车销售统一发票'
      ? { usedVehicleTradeMode: 'dealer_self_sale' }
      : {};
    const template = getSampleTemplate({ invoiceType, special });
    const buyerIdPaths = template.fields.filter((field) => (
      ['form.taxNumber', 'form.special.buyerIdNumber'].includes(field.fieldPath)
    ));
    assert.equal(buyerIdPaths.length, 1, `${invoiceType} 购方证件号只能显示一次`);
  }
  const unsupportedUsedVehicle = getSampleTemplate({
    invoiceType: '二手车销售统一发票',
    special: { usedVehicleTradeMode: 'auction' }
  });
  assert.equal(unsupportedUsedVehicle.available, false);
  assert.equal(unsupportedUsedVehicle.unavailableReason, 'USED_VEHICLE_TRADE_MODE_UNAVAILABLE');

  const agriculturalPurchase = getSampleTemplate({
    invoiceType: '数电票（普通）',
    businessScenario: 'agricultural_purchase',
    seller: { companyName: '测试收购企业', taxNumber: '913200000000000001' },
    scenarioFields: {
      agriculturalSellerName: '测试农户',
      agriculturalSellerIdNumber: '320000000000000001',
      agriculturalSellerPhone: '13800000000',
      agriculturalProductName: '白萝卜',
      agriculturalUnit: '公斤',
      agriculturalQuantity: '10',
      agriculturalUnitPrice: '2.00',
      agriculturalTotalAmount: '20.00',
      agriculturalSelfProducedFlag: '是',
      agriculturalInvoiceRegistrationFlag: '是',
      agriculturalLocalIssueFlag: '是',
      agriculturalSummaryIssueFlag: '否'
    }
  });
  assert.equal(agriculturalPurchase.partyRoleMode, 'reverse_purchase');
  const agriculturalValues = new Map(agriculturalPurchase.fields.map((field) => [field.fieldPath, field.value]));
  assert.equal(agriculturalValues.get('form.companyName'), '测试收购企业');
  assert.equal(agriculturalValues.get('seller.companyName'), '测试农户');
  assert.equal(agriculturalValues.get('items.0.name'), '白萝卜');
  assert.equal(agriculturalValues.get('items.0.amount'), '20.00');
  assert.equal(agriculturalPurchase.fields.some((field) => (
    /agricultural(SellerPhone|SelfProducedFlag|InvoiceRegistrationFlag|LocalIssueFlag|SummaryIssueFlag)$/.test(field.fieldPath)
  )), false);

  const taxService = getSampleTemplate({
    invoiceType: '数电票（普通）',
    businessScenario: 'tax_service',
    remark: '客户补充',
    scenarioFields: {
      taxServiceType: '税务咨询',
      servicePeriod: '2026-07',
      serviceMatter: '年度复核'
    }
  });
  assert.equal(taxService.imagePath, digital.imagePath);
  assert.deepEqual(taxService.fieldAliases, {
    'form.scenarioFields.taxServiceType': 'form.remark',
    'form.scenarioFields.servicePeriod': 'form.remark',
    'form.scenarioFields.serviceMatter': 'form.remark'
  });
  assert.equal(
    taxService.fields.find((field) => field.fieldPath === 'form.remark').value,
    '业务场景：涉税服务；服务类型：税务咨询；服务期间：2026-07；服务事项：年度复核；补充备注：客户补充'
  );
  const taxServiceSchema = require('../../utils/invoice-schema').buildInvoiceSchema({
    invoiceType: '数电票（普通）',
    businessScenario: 'tax_service'
  });
  ['taxServiceType', 'servicePeriod', 'serviceMatter'].forEach((key) => {
    const mapped = taxServiceSchema.fields.find((field) => field.fieldPath === `form.scenarioFields.${key}`);
    assert.equal(mapped.sampleTemplate.embeddedIn, 'form.remark');
  });

  const genericSpecial = getSampleTemplate({
    invoiceType: '数电票（普通）',
    businessScenario: 'special',
    remark: '人工说明'
  });
  assert.equal(genericSpecial.imagePath, digital.imagePath);
  assert.equal(
    genericSpecial.fields.find((field) => field.fieldPath === 'form.remark').value,
    '业务场景：特殊业务；补充备注：人工说明'
  );

  const special = getSampleTemplate({
    invoiceType: '增值税专用发票',
    buyer: {
      companyName: '测试购买方',
      taxNumber: '913200000000000000',
      address: '苏州市测试路 1 号',
      phone: '0512-12345678',
      bankName: '测试银行苏州分行',
      bankAccount: '6222000000000000'
    },
    seller: {},
    items: [{}],
    special: {},
    transport: {},
    scenarioFields: {}
  });
  assert.deepEqual(special.page, { width: 240, height: 140, unit: 'mm' });
  const specialValues = new Map(special.fields.map((field) => [field.fieldPath, field.value]));
  assert.equal(specialValues.get('form.address'), '苏州市测试路 1 号');
  assert.equal(specialValues.get('form.phone'), '0512-12345678');
  assert.equal(specialValues.get('form.bankName'), '测试银行苏州分行');
  assert.equal(specialValues.get('form.bankAccount'), '6222000000000000');
  ['form.address', 'form.phone', 'form.bankName', 'form.bankAccount'].forEach((fieldPath) => {
    const mapped = special.fields.find((field) => field.fieldPath === fieldPath);
    assert.ok(mapped && mapped.w > 0 && mapped.h > 0, `missing special buyer coordinate: ${fieldPath}`);
  });
}

run();
console.log('invoice sample template test passed');
