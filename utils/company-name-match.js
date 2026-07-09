'use strict';

const LEGAL_SUFFIXES = [
  '有限责任公司',
  '股份有限公司',
  '集团有限公司',
  '有限公司',
  '集团',
  '公司'
];

const LOCATION_PREFIXES = [
  '中华人民共和国',
  '江苏省',
  '浙江省',
  '安徽省',
  '上海市',
  '北京市',
  '天津市',
  '重庆市',
  '苏州市',
  '南京市',
  '无锡市',
  '常州市',
  '南通市',
  '扬州市',
  '镇江市',
  '泰州市',
  '徐州市',
  '盐城市',
  '淮安市',
  '宿迁市',
  '连云港市',
  '苏州',
  '南京',
  '无锡',
  '常州',
  '南通',
  '扬州',
  '镇江',
  '泰州',
  '徐州',
  '盐城',
  '淮安',
  '宿迁',
  '连云港'
];

function compact(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\s（）()·&\-_.，,]/g, '');
}

function coreName(value) {
  let result = compact(value);
  let removedPrefix = true;
  while (removedPrefix) {
    removedPrefix = false;
    for (const prefix of LOCATION_PREFIXES) {
      const normalized = compact(prefix);
      if (result.startsWith(normalized) && result.length - normalized.length >= 2) {
        result = result.slice(normalized.length);
        removedPrefix = true;
        break;
      }
    }
  }
  for (const suffix of LEGAL_SUFFIXES) {
    const normalized = compact(suffix);
    if (result.endsWith(normalized) && result.length - normalized.length >= 2) {
      result = result.slice(0, -normalized.length);
      break;
    }
  }
  return result;
}

function isSubsequence(keyword, target) {
  let index = 0;
  for (const character of target) {
    if (character === keyword[index]) index += 1;
    if (index === keyword.length) return true;
  }
  return false;
}

function companyMatches(company, keyword) {
  const query = compact(keyword);
  if (query.length < 2) return false;
  const queryCore = coreName(query);
  const name = compact(company && (company.name || company.companyName));
  const shortName = compact(company && (company.shortName || company.abbreviation || company.alias));
  const core = coreName(name);
  const taxNumber = compact(company && (company.taxNumber || company.creditCode));
  return name.includes(query)
    || shortName.includes(query)
    || core.includes(query)
    || (queryCore.length >= 2 && core.includes(queryCore))
    || taxNumber.includes(query)
    || (queryCore.length >= 2 && isSubsequence(queryCore, core));
}

function isStrongCompanyMatch(company, keyword) {
  const query = compact(keyword);
  const queryCore = coreName(query);
  const nameCore = coreName(company && (company.name || company.companyName));
  const shortName = compact(company && (company.shortName || company.abbreviation || company.alias));
  const taxNumber = compact(company && (company.taxNumber || company.creditCode));
  return query.length >= 6 && taxNumber.includes(query)
    || query.length >= 2 && shortName.includes(query)
    || queryCore.length >= 2 && nameCore.includes(queryCore);
}

module.exports = {
  companyMatches,
  compact,
  coreName,
  isStrongCompanyMatch
};
