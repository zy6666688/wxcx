const assert = require('node:assert/strict');
const {
  applyTaxMappingToItem,
  normalizeTaxMappings
} = require('../../utils/tax-mapping-config');

const mappings = normalizeTaxMappings([
  {
    id: 'keyword-consulting',
    keyword: '咨询',
    itemPrefix: '*现代服务*咨询',
    taxClassificationCode: 'KW001',
    taxClassificationName: '关键词咨询服务',
    defaultTaxRate: '6%',
    accountSubjectCode: '600101',
    accountSubjectName: '主营业务收入-咨询',
    enabled: true,
    sortOrder: 10
  },
  {
    id: 'prefix-modern',
    keyword: '',
    itemPrefix: '*现代服务*',
    taxClassificationCode: 'PF001',
    taxClassificationName: '前缀现代服务',
    defaultTaxRate: '6%',
    accountSubjectCode: '600199',
    accountSubjectName: '主营业务收入-现代服务',
    enabled: true,
    sortOrder: 20
  }
]);

const manual = applyTaxMappingToItem({
  name: '*现代服务*咨询服务费',
  taxClassificationCode: 'MANUAL',
  taxClassificationName: '人工编码',
  accountSubjectCode: '600000',
  accountSubjectName: '人工科目'
}, '增值税电子普通发票', mappings);
assert.equal(manual.taxClassificationCode, 'MANUAL');
assert.equal(manual.mappingSource, 'manual');
assert.equal(manual.mappingConfidence, 1);

const menu = applyTaxMappingToItem({
  name: '*现代服务*咨询服务费',
  sourceMenu: {
    menuItemId: 'menu-consulting',
    taxClassificationCode: 'MENU',
    taxClassificationName: '菜单编码',
    accountSubjectCode: '600888',
    accountSubjectName: '菜单科目'
  }
}, '增值税电子普通发票', mappings);
assert.equal(menu.taxClassificationCode, 'MENU');
assert.equal(menu.mappingSource, 'menu');
assert.equal(menu.mappingConfidence, 1);

const keyword = applyTaxMappingToItem({
  name: '*现代服务*咨询服务费'
}, '增值税电子普通发票', mappings);
assert.equal(keyword.taxClassificationCode, 'KW001');
assert.equal(keyword.accountSubjectName, '主营业务收入-咨询');
assert.equal(keyword.mappingSource, 'keyword');

const prefix = applyTaxMappingToItem({
  name: '*现代服务*年度服务费'
}, '增值税电子普通发票', mappings);
assert.equal(prefix.taxClassificationCode, 'PF001');
assert.equal(prefix.mappingSource, 'itemPrefix');

const unmatched = applyTaxMappingToItem({
  name: '完全无法识别的项目'
}, '增值税电子普通发票', mappings);
assert.equal(unmatched.mappingSource, 'unmatched');
assert.equal(unmatched.mappingConfidence, 0);

console.log('税收分类编码/会计科目映射测试通过。');
