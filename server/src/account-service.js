const config = require('./config');
const { readStore, updateStore } = require('./store');

function todayKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

function getAccount(store, accountId) {
  return store.accounts[accountId] || {
    accountId,
    status: 'active',
    unlimited: false,
    extraQuota: 0,
    createdAt: new Date().toISOString()
  };
}

function getUsage(store, accountId, dateKey) {
  const key = `${dateKey}:${accountId}`;
  return store.usage[key] || {
    accountId,
    date: dateKey,
    qccCalls: 0,
    searchCalls: 0,
    recentSearches: []
  };
}

function buildQuota(account, usage) {
  const extraQuota = account.extraQuotaDate === usage.date
    ? Number(account.extraQuota || 0)
    : 0;
  const limit = config.dailyLimit + extraQuota;
  return {
    date: usage.date,
    qccCalls: usage.qccCalls,
    defaultLimit: config.dailyLimit,
    extraQuota,
    limit,
    remaining: account.unlimited ? null : Math.max(limit - usage.qccCalls, 0),
    unlimited: Boolean(account.unlimited),
    status: account.status
  };
}

async function getQuota(accountId) {
  const store = await readStore();
  const account = getAccount(store, accountId);
  const usage = getUsage(store, accountId, todayKey());
  return buildQuota(account, usage);
}

async function recordSearch(accountId) {
  const now = Date.now();
  return updateStore((store) => {
    const dateKey = todayKey();
    const account = getAccount(store, accountId);
    const usage = getUsage(store, accountId, dateKey);
    if (account.status === 'locked') {
      const error = new Error('账号已被管理员锁定');
      error.statusCode = 403;
      throw error;
    }
    usage.recentSearches = usage.recentSearches
      .filter((timestamp) => now - timestamp < config.burstWindowMs);
    if (usage.recentSearches.length >= config.burstLimit) {
      const error = new Error('查询过于频繁，请一分钟后再试');
      error.statusCode = 429;
      throw error;
    }
    usage.recentSearches.push(now);
    usage.searchCalls += 1;
    store.accounts[accountId] = account;
    store.usage[`${dateKey}:${accountId}`] = usage;
    return buildQuota(account, usage);
  });
}

async function consumeQccQuota(accountId) {
  return updateStore((store) => {
    const dateKey = todayKey();
    const account = getAccount(store, accountId);
    const usage = getUsage(store, accountId, dateKey);
    const quota = buildQuota(account, usage);
    if (!account.unlimited && quota.remaining <= 0) {
      const error = new Error('今日企业 API 查询额度已用完，请联系管理员解锁');
      error.statusCode = 429;
      error.code = 'DAILY_QUOTA_EXCEEDED';
      throw error;
    }
    usage.qccCalls += 1;
    store.accounts[accountId] = account;
    store.usage[`${dateKey}:${accountId}`] = usage;
    return buildQuota(account, usage);
  });
}

async function releaseQccQuota(accountId) {
  return updateStore((store) => {
    const dateKey = todayKey();
    const account = getAccount(store, accountId);
    const usage = getUsage(store, accountId, dateKey);
    usage.qccCalls = Math.max(Number(usage.qccCalls || 0) - 1, 0);
    store.accounts[accountId] = account;
    store.usage[`${dateKey}:${accountId}`] = usage;
    return buildQuota(account, usage);
  });
}

async function updateAccount(accountId, patch) {
  return updateStore((store) => {
    const account = getAccount(store, accountId);
    if (typeof patch.unlimited === 'boolean') account.unlimited = patch.unlimited;
    if (Number.isFinite(Number(patch.extraQuota))) {
      account.extraQuota = Math.max(0, Number(patch.extraQuota));
      account.extraQuotaDate = todayKey();
    }
    if (patch.status === 'active' || patch.status === 'locked') {
      account.status = patch.status;
    }
    account.updatedAt = new Date().toISOString();
    store.accounts[accountId] = account;
    const usage = getUsage(store, accountId, todayKey());
    return buildQuota(account, usage);
  });
}

async function listAccounts() {
  const store = await readStore();
  const accountIds = [...new Set([
    ...Object.keys(store.accounts),
    ...Object.values(store.usage).map((usage) => usage.accountId)
  ])];
  return accountIds.map((accountId) => {
    const account = getAccount(store, accountId);
    const usage = getUsage(store, accountId, todayKey());
    return {
      accountId,
      ...buildQuota(account, usage)
    };
  }).sort((a, b) => b.qccCalls - a.qccCalls || a.accountId.localeCompare(b.accountId));
}

module.exports = {
  consumeQccQuota,
  getQuota,
  listAccounts,
  recordSearch,
  releaseQccQuota,
  todayKey,
  updateAccount
};
