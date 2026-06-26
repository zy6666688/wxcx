const { normalizeCompany } = require('./company-repository');
const { companyMatches } = require('../../utils/company-name-match');

const FALLBACK_COMPANIES = [
  {
    name: '蓝鲸财税咨询（苏州）有限公司',
    taxNumber: '91320594MA202DE81N',
    address: '苏州工业园区唯华路2号和泰都市生活广场2幢422室',
    phone: '0512-66668888',
    bankName: '中国建设银行苏州工业园区支行',
    bankAccount: '32050123456789001234'
  },
  {
    name: '厦门蓝鲸财税有限公司',
    taxNumber: '91350200M000015N3W',
    address: '厦门市湖里区安岭路1008号407室之二'
  },
  {
    name: '常熟市蓝鲸财税管理有限公司',
    taxNumber: '91320581MA26HBC80J',
    address: '常熟市黄河路12号国际贸易中心B幢1312'
  },
  {
    name: '苏州企孵宝企业服务有限公司',
    taxNumber: '91320506MA21EH7A0U',
    address: '江苏省苏州市吴中区经济开发区吴中商城26幢北9',
    phone: '0512-88886666'
  },
  {
    name: '苏州星河科技有限公司',
    taxNumber: '91320594MA27ABYF0W',
    address: '苏州工业园区星湖街328号'
  },
  {
    name: '江苏云帆物流有限公司',
    taxNumber: '91320000MA2CLOUD9X',
    address: '南京市江宁区诚信大道88号'
  }
];

function searchFallbackCompanies(keyword) {
  return FALLBACK_COMPANIES
    .filter((company) => companyMatches(company, keyword))
    .slice(0, 10)
    .map((company) => normalizeCompany(company, 'fallback', 'global'));
}

module.exports = {
  FALLBACK_COMPANIES,
  searchFallbackCompanies
};
