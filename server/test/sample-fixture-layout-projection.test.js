'use strict';

const assert = require('node:assert/strict');
const {
  displayValue,
  fieldContext,
  fieldFontSizePx,
  projectedSourcePath,
  valueAt
} = require('../scripts/verify-sample-fixture-layout');

const normal = fieldContext({ invoiceType: '数电票（普通）', businessScenario: 'normal' });
const vehicleFixture = {
  values: {
    'items.0.name': '错误的普通商品值',
    'form.special.vehicleModel': 'TEST-车辆型号'
  }
};
const vehicleTemplate = {
  fieldAliases: { 'form.special.vehicleModel': 'items.0.name' }
};
assert.equal(
  projectedSourcePath(vehicleTemplate, 'items.0.name', normal),
  'form.special.vehicleModel'
);
assert.equal(
  displayValue(vehicleFixture, vehicleTemplate, 'items.0.name', normal),
  'TEST-车辆型号',
  '布局截图必须与运行时一致，使用服务端模板别名来源而不是目标字段旧值'
);

const cargo = fieldContext({ invoiceType: '数电票（普通）', businessScenario: 'cargo_transport' });
const cargoTemplate = {
  fieldAliases: {
    'form.scenarioFields.actualCarrierName': 'form.remark'
  },
  remarkMetadata: {
    scenarioLabel: '货物运输服务',
    fields: [
      { fieldPath: 'form.scenarioFields.actualCarrierName', label: '实际承运人' }
    ]
  }
};
assert.equal(
  displayValue({
    values: {
      'form.scenarioFields.actualCarrierName': 'TEST-承运人',
      'form.remark': 'TEST-补充说明'
    }
  }, cargoTemplate, 'form.remark', cargo),
  '业务场景：货物运输服务；实际承运人：TEST-承运人；补充备注：TEST-补充说明',
  '备注必须沿用运行时标签化拼接合同'
);

const reverse = fieldContext({
  invoiceType: '数电票（普通）',
  businessScenario: 'agricultural_purchase'
});
assert.equal(reverse.partyRoleMode, 'reverse_purchase');
const agriculturalFixture = {
  data: {
    buyer: { companyName: '错误的普通购方' },
    seller: {
      companyName: 'TEST-收购企业',
      taxNumber: 'TEST-913200000000000001',
      address: 'TEST-企业地址',
      phone: '0512-00000000'
    },
    scenarioFields: {
      agriculturalSellerName: 'TEST-农户甲',
      agriculturalSellerIdNumber: 'TEST-320000000000000001',
      agriculturalSellerPhone: '13800000000',
      agriculturalProductName: 'TEST-白萝卜',
      agriculturalQuantity: 42.5,
      agriculturalUnit: '公斤',
      agriculturalUnitPrice: 1.7,
      agriculturalTotalAmount: 72.25
    }
  }
};
const agriculturalTemplate = {
  fieldAliases: {
    'seller.companyName': 'form.companyName',
    'seller.taxNumber': 'form.taxNumber',
    'form.scenarioFields.agriculturalSellerName': 'seller.companyName',
    'form.scenarioFields.agriculturalSellerIdNumber': 'seller.taxNumber',
    'form.scenarioFields.agriculturalProductName': 'items.0.name',
    'form.scenarioFields.agriculturalUnit': 'items.0.unit',
    'form.scenarioFields.agriculturalQuantity': 'items.0.quantity',
    'form.scenarioFields.agriculturalUnitPrice': 'items.0.unitPrice',
    'form.scenarioFields.agriculturalTotalAmount': 'items.0.amount'
  }
};
assert.equal(displayValue(agriculturalFixture, agriculturalTemplate, 'form.companyName', reverse), 'TEST-收购企业');
assert.equal(displayValue(agriculturalFixture, agriculturalTemplate, 'form.taxNumber', reverse), 'TEST-913200000000000001');
assert.equal(displayValue(agriculturalFixture, agriculturalTemplate, 'seller.companyName', reverse), 'TEST-农户甲');
assert.equal(displayValue(agriculturalFixture, agriculturalTemplate, 'seller.taxNumber', reverse), 'TEST-320000000000000001');
assert.equal(displayValue(agriculturalFixture, agriculturalTemplate, 'items.0.name', reverse), 'TEST-白萝卜');
assert.equal(displayValue(agriculturalFixture, agriculturalTemplate, 'items.0.quantity', reverse), '42.5');
assert.equal(displayValue(agriculturalFixture, agriculturalTemplate, 'items.0.amount', reverse), '72.25');

const workflowAliasTemplate = {
  fieldAliases: {
    'form.scenarioFields.agriculturalSellerPhone': 'seller.addressPhone'
  }
};
assert.equal(reverse.workflowOnly.has('form.scenarioFields.agriculturalSellerPhone'), true);
assert.equal(
  projectedSourcePath(workflowAliasTemplate, 'seller.addressPhone', reverse),
  '',
  '仅含 workflow_only 来源的票面别名必须被抑制'
);
assert.equal(
  displayValue(agriculturalFixture, workflowAliasTemplate, 'seller.addressPhone', reverse),
  '',
  'workflow_only 字段不得进入验收截图'
);

assert.equal(valueAt(agriculturalFixture, 'seller.addressPhone'), 'TEST-企业地址 0512-00000000');
assert.equal(valueAt({ data: { invoiceType: '数电票（普通）' } }, 'form.invoiceName'), '数电票（普通）');

const tinyFieldFont = fieldFontSizePx({
  width: 256,
  height: 128,
  pageHeightMm: 105,
  fieldHeightMm: 3
});
const tinyFieldHeight = 3 / 105 * 128;
assert.ok(tinyFieldFont * 1.18 <= tinyFieldHeight, '验收字体行高不得超过字段框可用高度');
assert.ok(tinyFieldFont < 8, '低分辨率验收不能使用破坏毫米框比例的 8px 下限');

console.log('sample fixture layout projection test passed');
