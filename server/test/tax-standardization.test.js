'use strict';

const assert = require('node:assert/strict');
const {
  invoiceAdjustmentDefinitions,
  invoiceFieldCatalog,
  invoiceLifecycleActionDefinitions,
  specialScenarioRegistry,
  validateTaxStandardConfig
} = require('../../utils/tax-standard-config');
const {
  BOSS_BUSINESS_SCENARIO_KEYS,
  BUSINESS_SCENARIOS,
  getBusinessScenarioConfig,
  missingScenarioFields,
  validateScenarioFieldValues
} = require('../../utils/business-scenario-config');
const { previewDiscount } = require('../src/invoice-adjustment-service');
const { buildLifecycleAction, validateLifecycleAction } = require('../src/invoice-lifecycle-service');

assert.equal(validateTaxStandardConfig(), true);

for (const scenario of Object.values(specialScenarioRegistry)) {
  assert.ok(scenario.sourceIds.length, `${scenario.key} 缺少税务标准来源`);
  assert.ok(['active', 'reserved'].includes(scenario.status), `${scenario.key} 状态非法`);
  for (const fieldKey of [
    ...(scenario.fieldKeys || []),
    ...(scenario.bossRequiredFields || []),
    ...(scenario.issuerConfirmFields || [])
  ]) {
    assert.ok(invoiceFieldCatalog[fieldKey], `${scenario.key} 缺少字段目录 ${fieldKey}`);
    assert.ok(invoiceFieldCatalog[fieldKey].sourceIds.length, `${fieldKey} 缺少来源`);
  }
}

const activeScenarios = [
  'construction',
  'cargo_transport',
  'real_estate_lease',
  'agricultural_purchase',
  'tax_service',
  'vehicle',
  'refined_oil',
  'recycled_product_purchase',
  'passenger_transport',
  'real_estate_sale',
  'photovoltaic_purchase',
  'vehicle_vessel_tax',
  'self_produced_agricultural_sale',
  'differential_taxation',
  'used_vehicle',
  'agency_invoice',
  'toll',
  'medical_service',
  'tractor_harvester',
  'rare_earth'
];
for (const key of activeScenarios) {
  assert.ok(specialScenarioRegistry[key], `${key} 未在特定业务目录`);
  assert.equal(specialScenarioRegistry[key].status, 'active', `${key} 应作为已批准场景开放`);
}
assert.deepEqual(BOSS_BUSINESS_SCENARIO_KEYS, [
  'normal',
  'tax_service',
  'construction',
  'cargo_transport',
  'real_estate_lease',
  'agricultural_purchase',
  'refined_oil',
  'recycled_product_purchase',
  'passenger_transport',
  'real_estate_sale',
  'photovoltaic_purchase',
  'vehicle_vessel_tax',
  'self_produced_agricultural_sale',
  'differential_taxation',
  'vehicle',
  'used_vehicle',
  'agency_invoice',
  'toll',
  'medical_service',
  'tractor_harvester',
  'rare_earth'
]);
for (const key of BOSS_BUSINESS_SCENARIO_KEYS) {
  assert.ok(BUSINESS_SCENARIOS[key], `${key} 缺少老板端场景配置`);
}

assert.equal(getBusinessScenarioConfig('农产品收购').key, 'agricultural_purchase');
assert.equal(specialScenarioRegistry.agricultural_purchase.businessTag, 'agricultural_purchase');
assert.deepEqual(
  missingScenarioFields('agricultural_purchase', {}).map((field) => field.key),
  [
    'agriculturalSellerName',
    'agriculturalSellerIdNumber',
    'agriculturalSellerPhone',
    'agriculturalProductName',
    'agriculturalSelfProducedFlag',
    'agriculturalInvoiceRegistrationFlag',
    'agriculturalLocalIssueFlag',
    'agriculturalQuantity',
    'agriculturalUnit',
    'agriculturalUnitPrice',
    'agriculturalTotalAmount',
    'agriculturalSummaryIssueFlag'
  ]
);
assert.ok(specialScenarioRegistry.agricultural_purchase.requiredEvidence.some((item) => item.includes('购货清单')));
assert.ok(specialScenarioRegistry.agricultural_purchase.requiredEvidence.some((item) => item.includes('付款凭证')));
assert.equal(
  validateScenarioFieldValues('不动产租赁', { leaseStartDate: '2026-07-31', leaseEndDate: '2026-07-01' })[0].status,
  'blocked'
);
assert.equal(
  validateScenarioFieldValues('农产品收购', {
    agriculturalSelfProducedFlag: '是',
    agriculturalInvoiceRegistrationFlag: '是',
    agriculturalLocalIssueFlag: '是',
    agriculturalQuantity: '42.5',
    agriculturalUnitPrice: '1.70',
    agriculturalTotalAmount: '70.00'
  })[0].code,
  'AGRICULTURAL_TOTAL_MISMATCH'
);

assert.equal(invoiceAdjustmentDefinitions.commercial_discount.supportsLineAllocation, true);
const discount = previewDiscount({
  items: [{ id: 'apple', name: '苹果', amount: '30.00', taxRate: '13%' }],
  discountAmount: '5'
});
assert.equal(discount.canApply, true);
assert.equal(discount.netAmount, '25.00');
assert.equal(discount.discountLines.length, 1);
assert.equal(discount.discountLines[0].discountAmount, '5.00');
assert.equal(discount.discountLines[0].netAmount, '25.00');
assert.equal(discount.requireSameInvoiceAmountColumn, true);

const multiLineDiscount = previewDiscount({
  items: [
    { id: 'consulting', name: '咨询服务', amount: '60.00', taxRate: '6%' },
    { id: 'device', name: '设备', amount: '40.00', taxRate: '13%' }
  ],
  discountAmount: '10'
});
assert.equal(multiLineDiscount.canApply, true);
assert.deepEqual(
  multiLineDiscount.discountLines.map((line) => [line.itemId, line.taxRate, line.discountAmount, line.netAmount]),
  [
    ['consulting', '6%', '6.00', '54.00'],
    ['device', '13%', '4.00', '36.00']
  ]
);
assert.equal(
  multiLineDiscount.discountLines.reduce((sum, line) => sum + Number(line.discountAmount), 0).toFixed(2),
  '10.00'
);

const remarkOnlyDiscount = previewDiscount({
  grossAmount: '30',
  discountAmount: '5',
  remarkOnly: true
});
assert.equal(remarkOnlyDiscount.canApply, false);
assert.ok(remarkOnlyDiscount.errors.some((item) => item.includes('备注')));

assert.ok(invoiceLifecycleActionDefinitions.red_letter.fieldKeys.includes('redConfirmationNo'));
const digitalVoid = validateLifecycleAction(
  { status: 'issued', invoiceType: '数电票（普通）' },
  { actionType: 'void', mode: 'full' }
);
assert.equal(digitalVoid.valid, false);
assert.ok(digitalVoid.errors.some((item) => item.includes('不能作废')));

const invoiceErrorPartial = validateLifecycleAction(
  { status: 'issued', invoiceType: '数电票（普通）' },
  { actionType: 'red_letter', mode: 'partial', reason: 'invoice_error', buyerUsageConfirmed: true }
);
assert.equal(invoiceErrorPartial.valid, false);
assert.ok(invoiceErrorPartial.errors.some((item) => item.includes('全额红冲')));

const partialWithoutBuyerConfirm = validateLifecycleAction(
  { status: 'issued', invoiceType: '数电票（普通）' },
  { actionType: 'red_letter', mode: 'partial', reason: 'sales_allowance' }
);
assert.equal(partialWithoutBuyerConfirm.valid, false);
assert.ok(partialWithoutBuyerConfirm.errors.some((item) => item.includes('购买方')));

const redLetter = validateLifecycleAction(
  { status: 'issued', invoiceType: '数电票（普通）' },
  { actionType: 'red_letter', mode: 'partial', reason: 'sales_allowance', buyerBooked: true }
);
assert.equal(redLetter.valid, true);
assert.ok(redLetter.warnings.some((item) => item.includes('确认单')));

const lifecycleAction = buildLifecycleAction(
  {
    id: 'request-1',
    status: 'issued',
    invoiceType: '数电票（普通）',
    tenantId: 'tenant-a',
    accountId: 'account-a',
    requestNo: 'INV-1',
    formalInvoiceNumber: 'BLUE-001'
  },
  {
    actionType: 'red_letter',
    mode: 'partial',
    reason: 'sales_allowance',
    buyerUsageConfirmed: true,
    redConfirmationNo: 'RCN-001',
    redInvoiceNumber: ''
  },
  { accountId: 'issuer-a', displayName: '开票员' }
);
assert.equal(lifecycleAction.sourceBlueInvoiceId, 'request-1');
assert.equal(lifecycleAction.blueInvoiceNumber, 'BLUE-001');
assert.equal(lifecycleAction.redConfirmationNo, 'RCN-001');
assert.equal(lifecycleAction.buyerUsageConfirmed, true);
assert.equal(lifecycleAction.cancelConfirmationAllowed, true);
assert.equal(lifecycleAction.status, 'confirmation_required');
assert.equal(lifecycleAction.confirmationStatus, 'required');

console.log('tax standardization test passed');
