'use strict';

const { readBusinessState } = require('./repositories/business-repository');

const LIMIT = 100;
const TIME_ZONE = 'Asia/Shanghai';

function dateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date(date));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function nextResetAt(key) {
  const [year, month, day] = key.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const nextKey = [
    next.getUTCFullYear(),
    String(next.getUTCMonth() + 1).padStart(2, '0'),
    String(next.getUTCDate()).padStart(2, '0')
  ].join('-');
  return new Date(`${nextKey}T00:00:00+08:00`).toISOString();
}

function quotaRecordInStore(store, tenantId, now = new Date(), create = false) {
  store.tenantSettings = store.tenantSettings && typeof store.tenantSettings === 'object'
    ? store.tenantSettings
    : {};
  const settings = store.tenantSettings[tenantId] || {};
  const key = dateKey(now);
  let quota = settings.sampleDraftDailyQuota;
  if (!quota || quota.date !== key) {
    quota = { date: key, used: 0 };
    if (create) {
      settings.sampleDraftDailyQuota = quota;
      store.tenantSettings[tenantId] = settings;
    }
  }
  return quota;
}

function publicQuotaInStore(store, tenantId, now = new Date()) {
  const quota = quotaRecordInStore(store, tenantId, now, false);
  const used = Math.max(0, Number(quota.used) || 0);
  return {
    edition: 'free_sample',
    period: 'daily',
    timeZone: TIME_ZONE,
    limit: LIMIT,
    used,
    remaining: Math.max(0, LIMIT - used),
    resetAt: nextResetAt(dateKey(now))
  };
}

function reserveSampleDraftsInStore(store, tenantId, count = 1, now = new Date()) {
  const requested = Number(count);
  if (!Number.isSafeInteger(requested) || requested < 0) {
    throw Object.assign(new Error('样票额度扣减数量无效'), {
      statusCode: 400,
      code: 'SAMPLE_DAILY_LIMIT_COUNT_INVALID'
    });
  }
  const quota = quotaRecordInStore(store, tenantId, now, true);
  const used = Math.max(0, Number(quota.used) || 0);
  if (used + requested > LIMIT) {
    const error = new Error(`今日还可新建 ${Math.max(0, LIMIT - used)} 张样票，额度不足`);
    error.statusCode = 429;
    error.code = 'SAMPLE_DAILY_LIMIT_REACHED';
    error.quota = publicQuotaInStore(store, tenantId, now);
    throw error;
  }
  quota.used = used + requested;
  quota.updatedAt = new Date(now).toISOString();
  return publicQuotaInStore(store, tenantId, now);
}

async function getSampleDraftQuota(tenantId, now = new Date()) {
  return publicQuotaInStore(await readBusinessState(), tenantId, now);
}

module.exports = {
  LIMIT,
  TIME_ZONE,
  dateKey,
  getSampleDraftQuota,
  publicQuotaInStore,
  reserveSampleDraftsInStore
};
