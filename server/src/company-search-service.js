const {
  consumeQccQuota,
  getQuota,
  recordSearch,
  releaseQccQuota
} = require('./account-service');
const { saveCompanies, searchHistory } = require('./company-repository');
const { searchFallbackCompanies } = require('./company-fallback-service');
const { searchCompanies: searchQcc } = require('./qcc-provider');
const { readStore, updateStore } = require('./store');
const { isStrongCompanyMatch } = require('../../utils/company-name-match');
const { formatErrorMessage } = require('../../utils/error-message');
const config = require('./config');

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function validateKeyword(keyword) {
  const value = String(keyword || '').trim();
  if (value.length < 2) {
    const error = new Error('企业关键词至少输入两个字符');
    error.statusCode = 400;
    throw error;
  }
  if (value.length > 60) {
    const error = new Error('企业关键词不能超过 60 个字符');
    error.statusCode = 400;
    throw error;
  }
  if (!/^[\u4e00-\u9fa5A-Za-z0-9（）()·&\-\s]+$/.test(value)) {
    const error = new Error('企业关键词包含不支持的字符');
    error.statusCode = 400;
    throw error;
  }
  return value;
}

async function getCache(keyword) {
  const store = await readStore();
  const entry = store.queryCache[keyword.toLowerCase()];
  if (!entry
    || !Array.isArray(entry.results)
    || !entry.results.length
    || Date.now() - entry.createdAt > CACHE_TTL_MS) return null;
  return entry.results;
}

async function setCache(keyword, results) {
  return updateStore((store) => {
    store.queryCache[keyword.toLowerCase()] = {
      createdAt: Date.now(),
      results
    };
  });
}

async function addLog(log) {
  return updateStore((store) => {
    store.logs.unshift({
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      createdAt: new Date().toISOString(),
      ...log
    });
    store.logs = store.logs.slice(0, 1000);
  });
}

function mergeResults(...groups) {
  const result = [];
  const seen = new Set();
  groups.flat().forEach((company) => {
    const key = company.taxNumber || company.id || company.name;
    if (!key || seen.has(key)) return;
    seen.add(key);
    result.push(company);
  });
  return result.slice(0, 10);
}

async function searchCompanies(accountId, tenantId, rawKeyword) {
  const keyword = validateKeyword(rawKeyword);
  await recordSearch(accountId);

  const historicalResults = await searchHistory(tenantId, keyword);
  if (config.companyProvider === 'disabled') {
    const quota = await getQuota(accountId);
    await addLog({ accountId, tenantId, keyword, source: 'history', resultCount: historicalResults.length });
    return { results: historicalResults, source: 'history', quota, externalProvider: 'disabled' };
  }
  if (historicalResults.some((company) => isStrongCompanyMatch(company, keyword))) {
    const quota = await getQuota(accountId);
    await addLog({ accountId, keyword, source: 'history', resultCount: historicalResults.length });
    return { results: historicalResults, source: 'history', quota };
  }

  const cachedResults = await getCache(keyword);
  if (cachedResults) {
    const quota = await getQuota(accountId);
    const results = mergeResults(historicalResults, cachedResults);
    await addLog({ accountId, keyword, source: 'cache', resultCount: results.length });
    return { results, source: 'cache', quota };
  }

  const fallbackResults = searchFallbackCompanies(keyword);

  await consumeQccQuota(accountId);
  let qccResults;
  try {
    qccResults = await searchQcc(keyword);
  } catch (error) {
    const quota = await releaseQccQuota(accountId);
    await addLog({
      accountId,
      tenantId,
      keyword,
      source: 'qcc',
      resultCount: 0,
      status: 'failed',
      errorCode: error.code || 'QCC_ERROR',
      quotaRemaining: quota.remaining
    });
    if (fallbackResults.length) {
      const results = mergeResults(historicalResults, fallbackResults);
      await saveCompanies(tenantId, fallbackResults, 'fallback');
      await addLog({
        accountId,
        tenantId,
        keyword,
        source: 'fallback',
        resultCount: results.length,
        status: 'qcc_failed_fallback',
        errorCode: error.code || 'QCC_ERROR',
        quotaRemaining: quota.remaining
      });
      return {
        results,
        source: 'fallback',
        fallbackReason: error.code || 'QCC_ERROR',
        fallbackReasonMessage: formatErrorMessage(error.code || 'QCC_ERROR'),
        quota
      };
    }
    error.statusCode = error.statusCode || 503;
    error.code = error.code || 'QCC_ERROR';
    throw error;
  }
  const quota = await getQuota(accountId);
  const usedFallback = !qccResults.length && fallbackResults.length;
  const results = mergeResults(historicalResults, usedFallback ? fallbackResults : qccResults);
  if (qccResults.length) {
    await setCache(keyword, qccResults);
    await saveCompanies(tenantId, qccResults, 'qcc');
  } else if (usedFallback) {
    await saveCompanies(tenantId, fallbackResults, 'fallback');
  }
  await addLog({
    accountId,
    tenantId,
    keyword,
    source: usedFallback ? 'fallback' : 'qcc',
    resultCount: results.length,
    status: usedFallback ? 'qcc_empty_fallback' : 'success'
  });
  return {
    results,
    source: usedFallback ? 'fallback' : 'qcc',
    fallbackReason: usedFallback ? 'QCC_EMPTY_RESULT' : '',
    fallbackReasonMessage: usedFallback ? formatErrorMessage('QCC_EMPTY_RESULT') : '',
    quota
  };
}

module.exports = {
  searchCompanies,
  validateKeyword
};
