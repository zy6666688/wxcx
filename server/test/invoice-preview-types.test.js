'use strict';

const assert = require('assert');
const fs = require('node:fs');
const path = require('node:path');
const {
  getAllTypeNames,
  getTypeConfig,
  getBusinessTags,
  getSpecialFieldDefinitions
} = require('../../utils/invoice-types-config');
const invoicePreviewService = require('../../services/invoice-preview-service');
const { buildTaskPreview } = require('../../pages/batch/preview-controller');

const seller = {
  companyName: '苏州演示科技有限公司',
  taxNumber: '91320594MA1ABCDE12',
  address: '苏州市工业园区演示路 1 号',
  phone: '0512-88886666',
  bankName: '中国工商银行苏州分行',
  bankAccount: '6222020000000000000',
  payee: '王收款',
  reviewer: '李复核',
  drawer: '赵开票',
  taxRegion: '江苏苏州',
  regionKey: 'CN-32'
};

for (const invoiceType of getAllTypeNames()) {
  const config = getTypeConfig(invoiceType);
  const special = {};
  for (const field of getSpecialFieldDefinitions(invoiceType)) {
    special[field.key] = field.required ? `测试${field.label}` : '';
  }

  const form = {
    invoiceType,
    headerType: 'company',
    companyName: '江苏测试购买方有限公司',
    taxNumber: '91320100MA1ABCDE34',
    address: '南京市测试路 8 号',
    phone: '025-88886666',
    bankName: '中国建设银行南京分行',
    bankAccount: '6217000000000000000',
    businessTag: getBusinessTags(invoiceType).length ? 'building_service' : '',
    special
  };
  const items = [{
    id: `item-${invoiceType}`,
    name: invoiceType.includes('火车') ? '铁路旅客运输服务' : '演示商品或服务',
    unit: '项',
    quantity: '1',
    unitPrice: '100.00',
    taxRate: config.defaultTaxRate,
    taxClassificationCode: '3040603990000000000',
    taxClassificationName: '生产生活服务'
  }];

  const result = invoicePreviewService.buildPreviewData(
    form,
    items,
    seller,
    {
      vehicleType: '公路运输',
      vehicleNumber: '苏E12345',
      departure: '苏州',
      destination: '上海',
      cargoName: '演示货物'
    },
    true
  );

  assert.strictEqual(result.preview.layoutTemplate, config.group, `${invoiceType} 版式不匹配`);
  assert.strictEqual(result.preview.invoiceType, invoiceType, `${invoiceType} 类型丢失`);
  assert.strictEqual(result.preview.seller.taxRegion, '江苏苏州', `${invoiceType} 销售方税务地区丢失`);
  assert.strictEqual(result.preview.regionKey, 'CN-32', `${invoiceType} 样票地区键丢失`);
  assert.ok(result.preview.priceMode, `${invoiceType} 缺少价格口径`);
  assert.ok(result.preview.items[0].enteredUnitPrice, `${invoiceType} 缺少录入单价`);
  assert.ok(result.preview.items[0].standardUnitPrice, `${invoiceType} 缺少标准单价`);
  assert.strictEqual(result.preview.items[0].taxClassificationCode, '3040603990000000000');
  if (getBusinessTags(invoiceType).length) {
    assert.strictEqual(result.preview.businessTagLabel, '建筑服务', `${invoiceType} 特定业务标签丢失`);
  }
  assert.ok(Number(result.preview.totalAmount) > 0, `${invoiceType} 金额未生成`);
  if (invoiceType === '机动车销售统一发票' || invoiceType === '数电票（机动车）') {
    assert.ok(
      getSpecialFieldDefinitions(invoiceType).some((field) => field.key === 'engineNumber' && field.required),
      `${invoiceType} 发动机号应为必填`
    );
  }
  if (config.layout && config.layout.issuerRowFields && config.layout.issuerRowFields.includes('drawer')) {
    assert.strictEqual(result.preview.drawer, seller.drawer, `${invoiceType} 开票人未使用销售方档案`);
  }
  if (invoiceType === '增值税电子专用发票') {
    assert.strictEqual(result.preview.invoiceDisplayTitle, '电子发票（增值税专用发票）');
  }
  assert.ok(result.preview.collectionNumber, `${invoiceType} 缺少采集表编号`);
  assert.deepStrictEqual(result.quality.errors, [], `${invoiceType} 存在错误：${result.quality.errors.join('；')}`);
}

for (const tag of getBusinessTags('数电票（普通）')) {
  const result = invoicePreviewService.buildPreviewData(
    {
      invoiceType: '数电票（普通）',
      businessTag: tag.key,
      headerType: 'company',
      companyName: '江苏业务标签测试有限公司',
      taxNumber: '91320100MA1ABCDE34'
    },
    [{
      id: `tag-${tag.key}`,
      name: `*${tag.label}*测试服务`,
      unit: '项',
      quantity: '1',
      unitPrice: '106.00',
      taxRate: '6%',
      taxClassificationCode: '3040603990000000000',
      taxClassificationName: '生产生活服务'
    }],
    seller,
    {},
    true
  );
  assert.strictEqual(result.preview.businessTagLabel, tag.label, `${tag.label} 标签样票未生成`);
  assert.deepStrictEqual(result.quality.errors, [], `${tag.label} 标签样票存在错误`);
}

const scenarioWxml = fs.readFileSync(
  path.join(__dirname, '../../components/invoice-preview/index.wxml'),
  'utf8'
);
assert.ok(scenarioWxml.includes('二维码占位'));
assert.ok(scenarioWxml.includes('不可查验'));
assert.ok(scenarioWxml.includes('监制标识占位'));
assert.ok(scenarioWxml.includes('不可用'));
assert.ok(!scenarioWxml.includes('全国统一发票监制章'));
assert.ok(scenarioWxml.includes('preview.sampleTemplate.page.width'));
assert.ok(scenarioWxml.includes('preview.sampleTemplate.page.height'));
const scenarioWxss = fs.readFileSync(
  path.join(__dirname, '../../components/invoice-preview/index.wxss'),
  'utf8'
);
assert.ok(!scenarioWxss.includes('aspect-ratio: 1672 / 941'));
assert.ok(!scenarioWxss.includes('height: 653rpx'));
[
  '建筑服务发生地',
  '建筑项目名称',
  '运输工具种类',
  '运输工具牌号',
  '不动产权证号',
  '面积单位',
  '不动产地址',
  '涉税服务类型',
  '服务期间',
  '服务事项说明'
].forEach((label) => {
  assert.ok(scenarioWxml.includes(label), `样票缺少业务场景字段：${label}`);
});

const scenarioCases = [
  {
    businessScenario: 'normal',
    scenarioFields: {},
    item: { name: '*现代服务*咨询服务费', unit: '项', quantity: '1', unitPrice: '1060.00', taxRate: '6%' }
  },
  {
    businessScenario: 'construction',
    scenarioFields: {
      constructionLocation: '江苏省苏州市工业园区',
      constructionProjectName: '园区厂房装修项目'
    },
    item: { name: '*建筑服务*工程服务费', unit: '项', quantity: '1', unitPrice: '1090.00', taxRate: '9%' }
  },
  {
    businessScenario: 'cargo_transport',
    scenarioFields: {
      transportVehicleType: '公路运输',
      transportVehicleNumber: '苏E12345',
      departurePlace: '苏州',
      arrivalPlace: '上海',
      cargoName: '五金配件'
    },
    item: { name: '*交通运输服务*货物运输服务', unit: '趟', quantity: '1', unitPrice: '1090.00', taxRate: '9%' }
  },
  {
    businessScenario: 'real_estate_lease',
    scenarioFields: {
      realEstateAddress: '苏州市工业园区示例路88号1幢',
      leaseStartDate: '2026-07-01',
      leaseEndDate: '2027-06-30',
      crossCityFlag: '否',
      propertyCertificateNo: '苏房权证示例字第001号',
      areaUnit: '平方米',
      area: '120'
    },
    item: { name: '*经营租赁*不动产租赁服务', unit: '平方米', quantity: '120', unitPrice: '10.90', taxRate: '9%' }
  },
  {
    businessScenario: 'tax_service',
    scenarioFields: {
      taxServiceType: '纳税申报代理',
      servicePeriod: '2026年7月',
      serviceMatter: '月度申报及税务资料整理'
    },
    item: { name: '*现代服务*涉税服务费', unit: '项', quantity: '1', unitPrice: '6000.00', taxRate: '6%' }
  }
];

for (const item of scenarioCases) {
  const result = invoicePreviewService.buildPreviewData(
    {
      invoiceType: '数电票（普通）',
      businessScenario: item.businessScenario,
      scenarioFields: item.scenarioFields,
      headerType: 'company',
      companyName: '江苏业务场景测试有限公司',
      taxNumber: '91320100MA1ABCDE34'
    },
    [{
      id: `scenario-${item.businessScenario}`,
      taxClassificationCode: '3040603990000000000',
      taxClassificationName: '生产生活服务',
      ...item.item
    }],
    seller,
    {},
    true
  );
  assert.strictEqual(result.preview.businessScenario, item.businessScenario);
  assert.deepStrictEqual(result.preview.scenarioFields, item.scenarioFields);
  if (item.businessScenario === 'cargo_transport') {
    assert.strictEqual(result.preview.hasTransportInfo, true, '货物运输样票应从业务字段识别运输信息');
  }
  assert.ok(Number(result.preview.totalAmount) > 0, `${item.businessScenario} 样票金额未生成`);
  assert.deepStrictEqual(result.quality.errors, [], `${item.businessScenario} 样票存在错误`);
}

for (const item of scenarioCases) {
  const preview = buildTaskPreview({
    invoiceType: '数电票（普通）',
    invoiceMedium: 'digital',
    invoiceKind: 'normal',
    businessScenario: item.businessScenario,
    scenarioFields: item.scenarioFields,
    priceMode: 'tax_included',
    includeTax: true,
    headerType: 'company',
    buyerName: '江苏批量预览测试有限公司',
    buyerTaxNumber: '91320100MA1ABCDE34',
    items: [{ id: `batch-scenario-${item.businessScenario}`, ...item.item }]
  }, seller);
  assert.strictEqual(preview.businessScenario, item.businessScenario, `${item.businessScenario} 批量样票场景丢失`);
  assert.deepStrictEqual(preview.scenarioFields, item.scenarioFields, `${item.businessScenario} 批量样票业务字段丢失`);
}

const batchPreview = buildTaskPreview({
  invoiceType: '数电票（普通）',
  invoiceMedium: 'digital',
  invoiceKind: 'normal',
  businessScenario: 'cargo_transport',
  businessTag: 'cargo_transport',
  sellerTaxpayerType: 'general',
  taxMethod: 'general',
  taxRateLocked: true,
  taxPolicyVersion: 'visual-audit',
  taxPolicySource: 'official',
  priceMode: 'tax_included',
  includeTax: true,
  headerType: 'company',
  buyerName: '江苏批量预览测试有限公司',
  buyerTaxNumber: '91320100MA1ABCDE34',
  scenarioFields: {
    transportVehicleType: '货车',
    transportVehicleNumber: '苏E12345',
    departurePlace: '苏州',
    arrivalPlace: '上海',
    cargoName: '五金配件'
  },
  transport: {
    vehicleType: '货车',
    vehicleNumber: '苏E12345',
    departure: '苏州',
    destination: '上海',
    cargoName: '五金配件'
  },
  items: [{
    id: 'batch-preview-cargo',
    name: '*交通运输服务*货物运输服务',
    unit: '趟',
    quantity: '1',
    unitPrice: '1090.00',
    taxRate: '9%'
  }]
}, seller);
assert.strictEqual(batchPreview.businessScenario, 'cargo_transport');
assert.strictEqual(batchPreview.invoiceMedium, 'digital');
assert.strictEqual(batchPreview.invoiceKind, 'normal');
assert.strictEqual(batchPreview.taxRateLocked, true);
assert.strictEqual(batchPreview.scenarioFields.transportVehicleNumber, '苏E12345');
assert.strictEqual(batchPreview.transport.destination, '上海');
assert.strictEqual(batchPreview.items[0].taxRate, '9%');

console.log(`invoice preview types test passed (${getAllTypeNames().length} types)`);
