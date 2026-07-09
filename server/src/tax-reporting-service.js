'use strict';

const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { assertRealIssuanceAllowed } = require('./product-mode');

const RECORD_TYPES = new Set(['clear_card', 'disk_sync', 'monitoring', 'summary']);
const RECORD_STATUSES = new Set(['recorded', 'pending', 'done', 'warning', 'failed']);

function nowIso() {
  return new Date().toISOString();
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function cleanText(value, maxLength = 200) {
  return String(value || '').trim().slice(0, maxLength);
}

function currentTaxPeriod(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit'
  }).formatToParts(date);
  const year = parts.find((item) => item.type === 'year')?.value;
  const month = parts.find((item) => item.type === 'month')?.value;
  return `${year}-${month}`;
}

function tenantIdFor(identity, inputTenantId = '') {
  if (identity.allTenants) return cleanText(inputTenantId || identity.tenantId || 'default', 80) || 'default';
  return identity.tenantId;
}

function publicRecord(item) {
  return {
    id: item.id,
    tenantId: item.tenantId,
    type: item.type,
    period: item.period,
    status: item.status,
    operator: item.operator,
    reason: item.reason,
    evidenceAttachmentId: item.evidenceAttachmentId || '',
    detail: item.detail || {},
    createdAt: item.createdAt
  };
}

function summarize(records) {
  const currentPeriod = currentTaxPeriod();
  return records.reduce((summary, item) => {
    summary.byType[item.type] = (summary.byType[item.type] || 0) + 1;
    summary.byStatus[item.status] = (summary.byStatus[item.status] || 0) + 1;
    if (item.period === currentPeriod) {
      summary.currentPeriodCount += 1;
      summary.currentPeriodByStatus[item.status] = (summary.currentPeriodByStatus[item.status] || 0) + 1;
    }
    return summary;
  }, {
    currentPeriod,
    currentPeriodCount: 0,
    currentPeriodByStatus: {},
    latestPeriod: records[0]?.period || '',
    byType: {},
    byStatus: {}
  });
}

async function listTaxReportingRecords(identity, filter = {}) {
  const tenantId = tenantIdFor(identity, filter.tenantId);
  const store = await readBusinessState();
  const records = (store.taxReportingRecords || [])
    .filter((item) => identity.allTenants || item.tenantId === tenantId)
    .filter((item) => !filter.type || item.type === filter.type)
    .filter((item) => !filter.status || item.status === filter.status)
    .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
    .map(publicRecord);
  return { summary: summarize(records), records };
}

async function createTaxReportingRecord(identity, input = {}) {
  assertRealIssuanceAllowed();
  const type = cleanText(input.type, 40);
  if (!RECORD_TYPES.has(type)) {
    throw Object.assign(new Error('抄报记录类型不支持'), { statusCode: 400, code: 'TAX_REPORTING_TYPE_INVALID' });
  }
  const operator = cleanText(input.operator || identity.displayName || identity.accountId, 120);
  const reason = cleanText(input.reason || input.note, 500);
  if (!operator || !reason) {
    throw Object.assign(new Error('抄报记录需要操作人和说明'), { statusCode: 400, code: 'TAX_REPORTING_AUDIT_REQUIRED' });
  }
  const period = cleanText(input.period || currentTaxPeriod(), 20);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
    throw Object.assign(new Error('所属期间格式必须为 YYYY-MM'), {
      statusCode: 400,
      code: 'TAX_REPORTING_PERIOD_INVALID'
    });
  }
  const status = cleanText(input.status || 'recorded', 40);
  if (!RECORD_STATUSES.has(status)) {
    throw Object.assign(new Error('抄报状态不支持'), {
      statusCode: 400,
      code: 'TAX_REPORTING_STATUS_INVALID'
    });
  }
  const record = {
    id: createId('tax_report'),
    tenantId: tenantIdFor(identity, input.tenantId),
    type,
    period,
    status,
    operator,
    reason,
    evidenceAttachmentId: cleanText(input.evidenceAttachmentId, 120),
    detail: input.detail && typeof input.detail === 'object' && !Array.isArray(input.detail) ? input.detail : {},
    createdAt: nowIso()
  };
  await updateBusinessState((store) => {
    store.taxReportingRecords = Array.isArray(store.taxReportingRecords) ? store.taxReportingRecords : [];
    store.taxReportingRecords.unshift(record);
    store.taxReportingRecords = store.taxReportingRecords.slice(0, 10000);
    return record;
  });
  return { record: publicRecord(record) };
}

module.exports = {
  createTaxReportingRecord,
  currentTaxPeriod,
  listTaxReportingRecords
};
