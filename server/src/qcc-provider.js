const crypto = require('node:crypto');
const config = require('./config');
const { normalizeCompany } = require('./company-repository');
const { companyMatches } = require('../../utils/company-name-match');

const DEMO_RESULTS = [
  {
    name: '苏州企孵宝企业服务有限公司',
    taxNumber: '91320594MA21ABCDE1',
    address: '苏州工业园区示范路88号'
  },
  {
    name: '苏州星河信息科技有限公司',
    taxNumber: '91320505MA27FGHJK2',
    address: '苏州市高新区科技城科创路18号'
  },
  {
    name: '江苏云帆商务服务有限公司',
    taxNumber: '91320115MA25LMNPQ3',
    address: '南京市江宁区创新大道66号'
  }
];

function normalizeQccItem(item) {
  return normalizeCompany(item, 'qcc');
}

async function searchDemo(keyword) {
  return DEMO_RESULTS
    .filter((company) => companyMatches(company, keyword))
    .map((company) => normalizeCompany(company, 'qcc-demo'));
}

async function searchQcc(keyword) {
  if (!config.qccAppKey || !config.qccSecretKey) {
    throw new Error('企查查凭证未配置');
  }
  const timespan = String(Math.floor(Date.now() / 1000));
  const token = crypto
    .createHash('md5')
    .update(`${config.qccAppKey}${timespan}${config.qccSecretKey}`)
    .digest('hex')
    .toUpperCase();
  const url = new URL(config.qccSearchUrl);
  url.searchParams.set('key', config.qccAppKey);
  url.searchParams.set('searchKey', keyword);
  try {
    const response = await fetch(url, {
      headers: {
        Token: token,
        Timespan: timespan
      },
      signal: AbortSignal.timeout(6500)
    });
    const data = await response.json();
    if (!response.ok || String(data.Status) !== '200') {
      const error = new Error(data.Message || `企查查请求失败（${response.status}）`);
      error.statusCode = response.status >= 500 ? 503 : 502;
      error.code = 'QCC_REQUEST_FAILED';
      throw error;
    }
    const result = Array.isArray(data.Result) ? data.Result : [];
    return result.map(normalizeQccItem);
  } catch (error) {
    if (error.code === 'QCC_REQUEST_FAILED') throw error;
    const isTimeout = error.name === 'TimeoutError' || error.name === 'AbortError';
    const friendlyError = new Error(isTimeout
      ? '企业查询服务响应超时，请稍后点击“确认查询”重试，本次不扣查询额度'
      : '企业查询服务暂时不可用，请检查网络后重试，本次不扣查询额度');
    friendlyError.statusCode = 503;
    friendlyError.code = isTimeout ? 'QCC_TIMEOUT' : 'QCC_UNAVAILABLE';
    friendlyError.cause = error;
    throw friendlyError;
  }
}

function searchCompanies(keyword) {
  if (config.companyProvider === 'disabled') {
    throw Object.assign(new Error('外部企业查询当前未开放，请手工录入或选择租户内历史购方'), {
      statusCode: 503,
      code: 'PROVIDER_DISABLED'
    });
  }
  return config.companyProvider === 'qcc' ? searchQcc(keyword) : searchDemo(keyword);
}

module.exports = {
  searchCompanies
};
