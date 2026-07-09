const assert = require('node:assert/strict');
const {
  DEFAULT_TAX_MAPPINGS,
  applyTaxMappingToItem,
  normalizeTaxMappings
} = require('../../utils/tax-mapping-config');
const { DEFAULT_ACCOUNT_SUBJECTS } = require('../../utils/account-subject-config');

const mappings = normalizeTaxMappings([
  {
    id: 'keyword-consulting',
    keyword: '咨询',
    itemPrefix: '*生产生活服务*咨询',
    legacyItemPrefixes: ['*现代服务*咨询'],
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
    itemPrefix: '*生产生活服务*',
    legacyItemPrefixes: ['*现代服务*'],
    taxClassificationCode: 'PF001',
    taxClassificationName: '前缀生产生活服务',
    defaultTaxRate: '6%',
    accountSubjectCode: '600199',
    accountSubjectName: '主营业务收入-生产生活服务',
    enabled: true,
    sortOrder: 20
  }
]);

const manual = applyTaxMappingToItem({
  name: '*生产生活服务*咨询服务费',
  taxClassificationCode: 'MANUAL',
  taxClassificationName: '人工编码',
  accountSubjectCode: '600000',
  accountSubjectName: '人工科目'
}, '增值税电子普通发票', mappings);
assert.equal(manual.taxClassificationCode, 'MANUAL');
assert.equal(manual.mappingSource, 'manual');
assert.equal(manual.mappingConfidence, 1);

const menu = applyTaxMappingToItem({
  name: '*生产生活服务*咨询服务费',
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
  name: '*生产生活服务*咨询服务费'
}, '增值税电子普通发票', mappings);
assert.equal(keyword.taxClassificationCode, 'KW001');
assert.equal(keyword.accountSubjectName, '主营业务收入-咨询');
assert.equal(keyword.mappingSource, 'keyword');

const prefix = applyTaxMappingToItem({
  name: '*生产生活服务*年度服务费'
}, '增值税电子普通发票', mappings);
assert.equal(prefix.taxClassificationCode, 'PF001');
assert.equal(prefix.mappingSource, 'itemPrefix');
assert.equal(prefix.mappingConfidence, 0.8);

const legacyPrefix = applyTaxMappingToItem({
  name: '*现代服务*年度服务费'
}, '增值税电子普通发票', mappings);
assert.equal(legacyPrefix.taxClassificationCode, 'PF001');
assert.equal(legacyPrefix.mappingSource, 'itemPrefix');
assert.equal(legacyPrefix.mappingConfidence, 0.7);

const defaultNewPrefix = applyTaxMappingToItem({
  name: '*生产生活服务*财税咨询服务费'
}, '增值税电子普通发票', DEFAULT_TAX_MAPPINGS);
assert.equal(defaultNewPrefix.accountSubjectCode, '600101');

const defaultLegacyPrefix = applyTaxMappingToItem({
  name: '*现代服务*财税咨询服务费'
}, '增值税电子普通发票', DEFAULT_TAX_MAPPINGS);
assert.equal(defaultLegacyPrefix.accountSubjectCode, '600101');
assert.ok(defaultLegacyPrefix.mappingConfidence < 1);

const gasoline = applyTaxMappingToItem({ name: '汽油' }, '增值税电子普通发票', DEFAULT_TAX_MAPPINGS);
assert.equal(gasoline.taxClassificationCode, '1070101010100000000');
assert.equal(gasoline.accountSubjectCode, '600201');

const unmatched = applyTaxMappingToItem({
  name: '完全无法识别的项目'
}, '增值税电子普通发票', mappings);
assert.equal(unmatched.mappingSource, 'unmatched');
assert.equal(unmatched.mappingConfidence, 0);

const subjectCodes = new Set(DEFAULT_ACCOUNT_SUBJECTS.map((subject) => subject.accountSubjectCode));
DEFAULT_TAX_MAPPINGS.forEach((mapping) => {
  assert.ok(
    subjectCodes.has(mapping.accountSubjectCode),
    `default tax mapping subject missing: ${mapping.accountSubjectCode}`
  );
});

console.log('税收分类编码/会计科目映射测试通过。');
