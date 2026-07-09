'use strict';

const { performance } = require('node:perf_hooks');

const baseUrl = process.env.LOAD_BASE_URL || 'http://127.0.0.1:8791';
const total = Number(process.env.LOAD_REQUESTS || 50);
const concurrency = Number(process.env.LOAD_CONCURRENCY || 20);

async function json(pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

function requestBody(index) {
  const amountWithoutTax = 100 + index;
  const taxAmount = Number((amountWithoutTax * 0.06).toFixed(2));
  const amount = Number((amountWithoutTax + taxAmount).toFixed(2));
  return {
    entryMode: 'manual',
    invoiceType: '数电票（普通）',
    invoiceMedium: 'digital',
    invoiceKind: 'normal',
    businessScenario: 'normal',
    includeTax: true,
    buyer: {
      companyName: `PostgreSQL 并发验收客户 ${index}`,
      taxNumber: '91320594MA21ABCD01'
    },
    buyerMeta: {
      headerType: 'company',
      verified: true,
      selectedCompanyId: '91320594MA21ABCD01',
      sourceLabel: '并发验收',
      matchStatus: '已核验',
      verifiedAt: new Date().toISOString()
    },
    items: [{
      name: '*现代服务*技术服务费',
      specification: '标准服务',
      unit: '项',
      quantity: 1,
      unitPrice: amount,
      taxRate: '6%',
      taxClassificationCode: '3040603990000000000',
      taxClassificationName: '生产生活服务',
      amountWithoutTax: amountWithoutTax.toFixed(2),
      taxAmount: taxAmount.toFixed(2),
      amount: amount.toFixed(2)
    }],
    totalWithoutTax: amountWithoutTax.toFixed(2),
    totalTax: taxAmount.toFixed(2),
    totalAmount: amount.toFixed(2),
    totalUppercase: `并发验收金额 ${amount.toFixed(2)}`,
    sourceChannel: 'postgres_load_probe',
    remark: `load-${Date.now()}-${index}`
  };
}

async function runPool(task) {
  let next = 0;
  const results = [];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < total) {
      const index = next++;
      const startedAt = performance.now();
      try {
        const result = await task(index);
        results.push({
          index,
          status: result.status,
          elapsedMs: performance.now() - startedAt,
          id: result.data.request && result.data.request.id,
          code: result.data.code,
          message: result.data.message
        });
      } catch (error) {
        results.push({ index, status: 0, elapsedMs: performance.now() - startedAt, error: error.code || error.message });
      }
    }
  }));
  return results.sort((left, right) => left.index - right.index);
}

function percentile(values, value) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * value))] || 0;
}

async function main() {
  const accountId = `pg_load_${Date.now()}`;
  const login = await json('/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ legacyAccountId: accountId, deviceId: `${accountId}_device` })
  });
  if (login.status !== 200) throw new Error(`登录失败：${login.status} ${JSON.stringify(login.data)}`);
  const headers = { Authorization: `Bearer ${login.data.token}`, 'Content-Type': 'application/json' };
  const tenantId = login.data.account.tenantId;
  const seller = await json('/admin/api/tenant/seller-profile', {
    method: 'PUT',
    headers: { 'X-Admin-Key': 'demo-admin-key', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tenantId,
      companyName: 'PostgreSQL 并发验收销售方',
      taxNumber: '91320506MA21TE5TA1',
      address: '苏州市测试路 1 号',
      phone: '0512-66668888',
      bankName: '测试银行苏州支行',
      bankAccount: '32050123456789001234',
      payee: '测试收款人',
      reviewer: '测试复核人',
      drawer: '测试开票人',
      taxpayerType: 'general',
      industry: '现代服务',
      taxRegion: '江苏苏州',
      taxMethod: 'general',
      defaultInvoiceMedium: 'digital',
      defaultInvoiceKind: 'normal',
      defaultBusinessScenario: 'normal'
    })
  });
  if (seller.status !== 200) throw new Error(`销售方初始化失败：${seller.status} ${JSON.stringify(seller.data)}`);

  const startedAt = performance.now();
  const results = await runPool((index) => json('/v1/invoice-requests', {
    method: 'POST', headers, body: JSON.stringify(requestBody(index))
  }));
  const elapsedMs = performance.now() - startedAt;
  const ids = results.map((item) => item.id).filter(Boolean);
  const { readStore, updateStore } = require('../src/store');
  const persistedBeforeCleanup = (await readStore()).invoiceRequests.filter((item) => ids.includes(item.id)).length;
  if (process.env.LOAD_CLEANUP === '1') {
    await updateStore((store) => {
      store.invoiceRequests = store.invoiceRequests.filter((item) => !ids.includes(item.id));
      delete store.sellerProfiles[tenantId];
      delete store.users[accountId];
      Object.keys(store.sessions).forEach((key) => {
        if (store.sessions[key].accountId === accountId) delete store.sessions[key];
      });
      delete store.tenants[tenantId];
      delete store.tenantSettings[tenantId];
      store.tenantMembers = store.tenantMembers.filter((item) => item.tenantId !== tenantId);
      store.roles = store.roles.filter((item) => item.tenantId !== tenantId);
      store.memberRoles = store.memberRoles.filter((item) => item.tenantId !== tenantId);
      store.tenantCompanies = store.tenantCompanies.filter((item) => item.tenantId !== tenantId);
      return true;
    });
  }
  const statusCounts = results.reduce((counts, item) => {
    counts[item.status] = (counts[item.status] || 0) + 1;
    return counts;
  }, {});
  const elapsed = results.map((item) => item.elapsedMs);
  const report = {
    ok: statusCounts[201] === total && persistedBeforeCleanup === total,
    baseUrl,
    total,
    concurrency,
    statusCounts,
    persistedBeforeCleanup,
    networkErrors: results.filter((item) => item.status === 0).map((item) => item.error),
    failures: results.filter((item) => item.status !== 201).slice(0, 3),
    throughputPerSecond: Number((total / (elapsedMs / 1000)).toFixed(1)),
    latencyMs: {
      p50: Number(percentile(elapsed, 0.5).toFixed(1)),
      p95: Number(percentile(elapsed, 0.95).toFixed(1)),
      p99: Number(percentile(elapsed, 0.99).toFixed(1))
    },
    cleanedUp: process.env.LOAD_CLEANUP === '1'
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
