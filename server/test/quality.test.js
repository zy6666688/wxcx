const assert = require('node:assert/strict');
const { calculateInvoice, convertItemsPriceMode } = require('../../utils/invoice-calculator');
const { auditInvoice } = require('../../utils/invoice-quality');
const { getScenarioDefaultFields, missingScenarioFields, resolveInvoiceTypeByMode } = require('../../utils/business-scenario-config');
const { applyTaxPolicyToItems, resolveTaxPolicy } = require('../../utils/tax-policy');
const { buildInvoicePolicyChecks } = require('../src/invoice-policy-service');

function buildInvoice(overrides = {}) {
  const items = overrides.items || [{
    name: '*生产生活服务*咨询服务费',
    unit: '项',
    quantity: '1',
    unitPrice: '1000',
    taxRate: '6%',
    taxClassificationCode: '3040603990000000000',
    taxClassificationName: '其他咨询服务',
    accountSubjectCode: '600101',
    accountSubjectName: '主营业务收入-咨询服务'
  }];
  const calculation = calculateInvoice(items, true);
  return {
    seller: {
      companyName: '测试销售方有限公司',
      taxNumber: '91320594MA21TE5TA1',
      address: '苏州市测试路1号',
      phone: '0512-60000000',
      bankName: '测试银行',
      bankAccount: '123456789'
    },
    buyer: {
      companyName: '测试购买方有限公司',
      taxNumber: '91320594MA21TE5TB2',
      address: '苏州市购买路2号',
      phone: '0512-61111111',
      bankName: '购买方银行',
      bankAccount: '987654321',
      headerType: 'company'
    },
    invoiceType: '增值税电子普通发票',
    items: calculation.items,
    totalWithoutTax: calculation.amountWithoutTax,
    totalTax: calculation.taxAmount,
    totalAmount: calculation.amountWithTax,
    ...overrides
  };
}

const valid = auditInvoice(buildInvoice());
assert.deepEqual(valid.errors, []);
assert.deepEqual(valid.warnings, []);

const includedCalculation = calculateInvoice([{
  name: '*生产生活服务*咨询服务费',
  unit: '项',
  quantity: '1',
  unitPrice: '1060',
  taxRate: '6%'
}], 'tax_included');
assert.equal(includedCalculation.amountWithoutTax, '1000.00');
assert.equal(includedCalculation.taxAmount, '60.00');
assert.equal(includedCalculation.amountWithTax, '1060.00');
assert.equal(includedCalculation.items[0].standardUnitPrice, '1000.00');

const excludedCalculation = calculateInvoice([{
  name: '*生产生活服务*咨询服务费',
  unit: '项',
  quantity: '1',
  unitPrice: '1000',
  taxRate: '6%'
}], 'tax_excluded');
assert.equal(excludedCalculation.amountWithoutTax, '1000.00');
assert.equal(excludedCalculation.taxAmount, '60.00');
assert.equal(excludedCalculation.amountWithTax, '1060.00');

const converted = calculateInvoice(
  convertItemsPriceMode(includedCalculation.items, 'tax_excluded', 'tax_included'),
  'tax_excluded'
);
assert.equal(converted.items[0].unitPrice, '1000.00');
assert.equal(converted.amountWithTax, includedCalculation.amountWithTax);

const sameCompany = auditInvoice(buildInvoice({
  buyer: {
    companyName: '测试销售方有限公司',
    taxNumber: '91320594MA21TE5TA1',
    address: '苏州市测试路1号',
    headerType: 'company'
  }
}));
assert.ok(sameCompany.errors.some((message) => message.includes('不能相同')));

const risky = auditInvoice(buildInvoice({
  invoiceType: '增值税专用发票',
  buyer: {
    companyName: '资料不全购买方有限公司',
    taxNumber: '91320594MA21TE5TB2',
    headerType: 'company'
  },
  items: [{
    name: '咨询服务费',
    unit: '项',
    quantity: '1',
    unitPrice: '1000',
    taxRate: '6%',
    amountWithoutTax: '943.40',
    taxAmount: '56.60',
    amount: '1000.00'
  }]
}));
assert.ok(risky.errors.some((message) => message.includes('官方税收分类')));
assert.ok(risky.warnings.some((message) => message.includes('税收分类')));
assert.ok(risky.warnings.some((message) => message.includes('可选会计科目')));
assert.ok(risky.warnings.some((message) => message.includes('专用发票')));

const invalid = auditInvoice(buildInvoice({
  items: [{
    name: '*生产生活服务*异常项目',
    unit: '项',
    quantity: '1.1234567',
    unitPrice: '100000001',
    taxRate: '99%',
    amountWithoutTax: '100000001.00',
    taxAmount: '0.00',
    amount: '100000001.00'
  }],
  totalWithoutTax: '100000001.00',
  totalTax: '0.00',
  totalAmount: '100000001.00'
}));
assert.ok(invalid.errors.some((message) => message.includes('税率')));
assert.ok(invalid.errors.some((message) => message.includes('6 位小数')));
assert.ok(invalid.errors.some((message) => message.includes('金额异常')));

const rangeRateInvoice = buildInvoice({
  items: [{
    name: '*生产生活服务*范围税率',
    unit: '项',
    quantity: '1',
    unitPrice: '1000',
    taxRate: '3%-13%'
  }]
});
const rangeRate = auditInvoice(rangeRateInvoice);
assert.ok(rangeRate.errors.some((message) => message.includes('不能填写范围')));

const generalConstruction = resolveTaxPolicy({
  sellerTaxpayerType: 'general',
  businessScenario: 'construction',
  taxMethod: 'general',
  date: '2026-06-25'
});
assert.equal(generalConstruction.defaultTaxRate, '9%');
assert.equal(generalConstruction.taxRateLocked, true);
assert.ok(generalConstruction.source.some((item) => item.includes('建筑服务')));
assert.ok(generalConstruction.source.every((item) => !/^https?:\/\//.test(item)));
assert.ok(generalConstruction.sourceIds.includes('latest_vat_rate_table_2026'));
assert.ok(generalConstruction.sourceDetails.every((source) => source.issuer && source.verifiedAt));

const generalServicePolicy = resolveTaxPolicy({
  sellerTaxpayerType: 'general',
  businessScenario: 'normal',
  taxMethod: 'general',
  itemName: '*service*consulting',
  date: '2026-06-25'
});
assert.equal(generalServicePolicy.defaultTaxRate, '6%');
assert.ok(generalServicePolicy.allowedTaxRates.includes('9%'));
assert.ok(generalServicePolicy.allowedTaxRates.includes('13%'));
assert.equal(applyTaxPolicyToItems([{
  name: '*service*transport-confirmed',
  taxRate: '9%'
}], generalServicePolicy)[0].taxRate, '9%');

const customRulePolicy = resolveTaxPolicy({
  sellerTaxpayerType: 'general',
  businessScenario: 'construction',
  taxMethod: 'general',
  date: '2026-06-25',
  policyRules: [{
    id: 'test-construction-override',
    effectiveStart: '2026-01-01',
    effectiveEnd: '2026-12-31',
    taxpayerType: 'general',
    taxMethod: 'general',
    businessScenario: 'construction',
    defaultTaxRate: '8%',
    allowedTaxRates: ['8%'],
    reason: '测试规则覆盖',
    sortOrder: 1
  }]
});
assert.equal(customRulePolicy.defaultTaxRate, '8%');
assert.equal(customRulePolicy.ruleId, 'test-construction-override');
assert.deepEqual(customRulePolicy.allowedTaxRates, ['8%']);

const scopedPolicy = resolveTaxPolicy({
  sellerTaxpayerType: 'general',
  businessScenario: 'normal',
  taxMethod: 'general',
  sellerIndustry: '生产生活服务',
  taxRegion: '江苏省苏州市',
  itemName: '*生产生活服务*行业地区测试服务费',
  date: '2026-06-25',
  policyRules: [{
    id: 'test-scoped-policy',
    effectiveStart: '2026-01-01',
    effectiveEnd: '2026-12-31',
    taxpayerType: 'general',
    taxMethod: 'general',
    industryScope: '生产生活服务',
    regionScope: '江苏',
    businessScenario: 'normal',
    defaultTaxRate: '5%',
    allowedTaxRates: ['5%'],
    reason: '测试行业地区规则',
    sortOrder: 1
  }, {
    id: 'test-fallback-policy',
    effectiveStart: '2026-01-01',
    effectiveEnd: '2026-12-31',
    taxpayerType: 'general',
    taxMethod: 'general',
    businessScenario: 'normal',
    defaultTaxRate: '6%',
    allowedTaxRates: ['6%'],
    reason: '测试兜底规则',
    sortOrder: 2
  }]
});
assert.equal(scopedPolicy.defaultTaxRate, '5%');
assert.equal(scopedPolicy.ruleId, 'test-scoped-policy');

const scopedFallback = resolveTaxPolicy({
  sellerTaxpayerType: 'general',
  businessScenario: 'normal',
  taxMethod: 'general',
  sellerIndustry: '商品销售',
  taxRegion: '江苏省苏州市',
  date: '2026-06-25',
  policyRules: [{
    id: 'test-scoped-policy',
    effectiveStart: '2026-01-01',
    effectiveEnd: '2026-12-31',
    taxpayerType: 'general',
    taxMethod: 'general',
    industryScope: '生产生活服务',
    regionScope: '江苏',
    businessScenario: 'normal',
    defaultTaxRate: '5%',
    allowedTaxRates: ['5%'],
    reason: '测试行业地区规则',
    sortOrder: 1
  }, {
    id: 'test-fallback-policy',
    effectiveStart: '2026-01-01',
    effectiveEnd: '2026-12-31',
    taxpayerType: 'general',
    taxMethod: 'general',
    businessScenario: 'normal',
    defaultTaxRate: '6%',
    allowedTaxRates: ['6%'],
    reason: '测试兜底规则',
    sortOrder: 2
  }]
});
assert.equal(scopedFallback.defaultTaxRate, '6%');
assert.equal(scopedFallback.ruleId, 'test-fallback-policy');

const simpleConstruction = resolveTaxPolicy({
  sellerTaxpayerType: 'general',
  businessScenario: '建筑',
  taxMethod: 'simple',
  date: '2026-06-25'
});
assert.equal(simpleConstruction.defaultTaxRate, '3%');
assert.equal(simpleConstruction.requiresIssuerConfirmation, true);

const smallScaleNormal = resolveTaxPolicy({
  sellerTaxpayerType: 'small_scale',
  businessScenario: 'normal',
  date: '2026-06-25'
});
assert.equal(smallScaleNormal.defaultTaxRate, '1%');
assert.ok(smallScaleNormal.allowedTaxRates.includes('0%'));
assert.ok(smallScaleNormal.sourceIds.includes('cn_vat_transition_2026'));

const smallScaleAfterTransition = resolveTaxPolicy({
  sellerTaxpayerType: 'small_scale',
  businessScenario: 'normal',
  date: '2028-01-01'
});
assert.equal(smallScaleAfterTransition.defaultTaxRate, '3%');

const cargoPolicy = resolveTaxPolicy({
  sellerTaxpayerType: 'general',
  businessScenario: '货物运输',
  taxMethod: 'general',
  date: '2026-06-25'
});
assert.equal(cargoPolicy.defaultTaxRate, '9%');

const leasePolicy = resolveTaxPolicy({
  sellerTaxpayerType: 'general',
  businessScenario: '不动产租赁',
  taxMethod: 'simple',
  date: '2026-06-25'
});
assert.equal(leasePolicy.defaultTaxRate, '5%');
assert.equal(leasePolicy.requiresIssuerConfirmation, true);

const smallScaleLeasePolicy = resolveTaxPolicy({
  sellerTaxpayerType: 'small_scale',
  businessScenario: '不动产租赁',
  date: '2026-06-25'
});
assert.equal(smallScaleLeasePolicy.version, 'cn-vat-2026-02');
assert.equal(smallScaleLeasePolicy.defaultTaxRate, '3%');
assert.deepEqual(smallScaleLeasePolicy.allowedTaxRates, ['3%']);
assert.equal(smallScaleLeasePolicy.requiresIssuerConfirmation, true);
assert.equal(smallScaleLeasePolicy.verificationStatus, 'conflict');

const smallScaleAgriculturalPolicy = resolveTaxPolicy({
  sellerTaxpayerType: 'small_scale',
  businessScenario: 'self_produced_agricultural_sale',
  date: '2026-06-25'
});
assert.equal(smallScaleAgriculturalPolicy.defaultTaxRate, '0%');
assert.ok(smallScaleAgriculturalPolicy.allowedTaxRates.includes('1%'));
assert.equal(applyTaxPolicyToItems([{
  name: '*农产品*自产农产品销售',
  taxRate: '0%'
}], smallScaleAgriculturalPolicy)[0].taxTreatmentCode, 'exempt');

const smallScaleUsedVehiclePolicy = resolveTaxPolicy({
  sellerTaxpayerType: 'small_scale',
  businessScenario: 'used_vehicle',
  date: '2026-06-25'
});
assert.equal(smallScaleUsedVehiclePolicy.defaultTaxRate, '0.5%');
assert.ok(smallScaleUsedVehiclePolicy.allowedTaxRates.includes('2%'));

const missingConstruction = missingScenarioFields('建筑服务', {});
assert.ok(missingConstruction.some((field) => field.label === '建筑服务发生地'));
const missingLease = missingScenarioFields('不动产租赁', {
  realEstateAddress: '苏州市工业园区示例路1号',
  leaseStartDate: '2026-07-01',
  leaseEndDate: '2027-06-30',
  crossCityFlag: '否',
  propertyCertificateNo: '苏房权证示例号',
  areaUnit: '平方米'
});
assert.ok(missingLease.some((field) => field.label === '面积/数量'));
assert.deepEqual(getScenarioDefaultFields('不动产租赁'), {
  crossCityFlag: '否',
  areaUnit: '平方米',
  advanceRentAmount: '0',
  depositAmount: '0'
});
const invalidLeaseChecks = buildInvoicePolicyChecks(buildInvoice({
  businessScenario: 'real_estate_lease',
  scenarioFields: {
    realEstateAddress: '苏州市工业园区示例路1号',
    leaseStartDate: '2026-07-31',
    leaseEndDate: '2026-07-01',
    crossCityFlag: '否',
    propertyCertificateNo: '苏房权证示例号',
    areaUnit: '平方米',
    area: '100',
    advanceRentAmount: '0',
    depositAmount: '0'
  }
}), {});
assert.equal(invalidLeaseChecks.find((item) => item.key === 'lease_period').status, 'blocked');
const agriculturalChecks = buildInvoicePolicyChecks(buildInvoice({
  businessScenario: 'agricultural_purchase',
  scenarioFields: {
    agriculturalSellerName: '罗林',
    agriculturalSellerIdNumber: '510524197105121651',
    agriculturalSellerPhone: '13800000000',
    agriculturalProductName: '白萝卜',
    agriculturalSelfProducedFlag: '是',
    agriculturalInvoiceRegistrationFlag: '是',
    agriculturalLocalIssueFlag: '是',
    agriculturalQuantity: '42.5',
    agriculturalUnit: '斤',
    agriculturalUnitPrice: '1.70',
    agriculturalTotalAmount: '70.00',
    agriculturalSummaryIssueFlag: '否'
  }
}), {});
assert.equal(agriculturalChecks.find((item) => item.key === 'agricultural_amount_match').status, 'warning');
const switchedTaxRateChecks = buildInvoicePolicyChecks(buildInvoice({
  items: [{
    ...buildInvoice().items[0],
    taxRate: '9%'
  }]
}), {});
assert.equal(switchedTaxRateChecks.find((item) => item.key === 'tax_policy').status, 'warning');
assert.equal(resolveInvoiceTypeByMode('paper', 'normal'), '增值税普通发票');

console.log('样票质量测试通过：关键错误可阻断，资料风险可提示。');
