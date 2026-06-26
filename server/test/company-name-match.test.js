'use strict';

const assert = require('node:assert/strict');
const {
  companyMatches,
  coreName,
  isStrongCompanyMatch
} = require('../../utils/company-name-match');

const company = {
  name: '江苏省苏州市企孵宝企业服务有限公司',
  taxNumber: '91320594MA21ABCDE1'
};

assert.equal(coreName(company.name), '企孵宝企业服务');
assert.equal(companyMatches(company, '企孵宝'), true);
assert.equal(companyMatches(company, '企服'), true);
assert.equal(companyMatches(company, '苏州企孵'), true);
assert.equal(companyMatches(company, '91320594'), true);
assert.equal(companyMatches(company, '云帆'), false);
assert.equal(isStrongCompanyMatch(company, '企孵宝'), true);
assert.equal(isStrongCompanyMatch(company, '企服'), false);
assert.equal(isStrongCompanyMatch(company, '苏州'), false);

console.log('企业简称匹配测试通过：核心名称、简称和税号均可检索。');
