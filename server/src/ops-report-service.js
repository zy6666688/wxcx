const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value, maxLength = 500) {
  return String(value || '').trim().slice(0, maxLength);
}

function publicReport(report) {
  return {
    id: report.id,
    type: report.type,
    status: report.status,
    summary: report.summary,
    detail: report.detail || {},
    createdBy: report.createdBy || '',
    createdAt: report.createdAt
  };
}

async function listOpsReports(identity, options = {}) {
  const store = await readBusinessState();
  const reports = (store.opsRunReports || [])
    .filter((report) => !options.type || report.type === options.type)
    .slice(0, Number(options.limit || 100))
    .map(publicReport);
  return { reports };
}

async function recordOpsReport(identity, input = {}) {
  const report = await updateBusinessState((store) => {
    store.opsRunReports = store.opsRunReports || [];
    const created = {
      id: createId('ops_report'),
      type: cleanText(input.type || 'manual', 80),
      status: cleanText(input.status || 'recorded', 40),
      summary: cleanText(input.summary || '', 500),
      detail: input.detail && typeof input.detail === 'object' ? input.detail : {},
      createdBy: identity.accountId || 'system',
      createdAt: nowIso()
    };
    store.opsRunReports.unshift(created);
    store.opsRunReports = store.opsRunReports.slice(0, 5000);
    return created;
  });
  return { report: publicReport(report) };
}

async function createBackupRun(identity, input = {}) {
  return recordOpsReport(identity, {
    type: 'backup',
    status: input.status || 'requested',
    summary: input.summary || '生产备份任务已登记，请结合 npm run backup:production 的 manifest 验证结果。',
    detail: {
      backupRoot: input.backupRoot || '',
      manifest: input.manifest || null,
      notes: input.notes || ''
    }
  });
}

async function createRestoreDrill(identity, input = {}) {
  return recordOpsReport(identity, {
    type: 'restore_drill',
    status: input.status || 'recorded',
    summary: input.summary || '恢复演练记录已登记。',
    detail: {
      restoredDatabase: input.restoredDatabase || '',
      objectStorageChecked: Boolean(input.objectStorageChecked),
      dbVerifyOk: Boolean(input.dbVerifyOk),
      invoiceFileDownloadOk: Boolean(input.invoiceFileDownloadOk),
      crossTenantRejected: Boolean(input.crossTenantRejected),
      notes: input.notes || ''
    }
  });
}

module.exports = {
  createBackupRun,
  createRestoreDrill,
  listOpsReports,
  recordOpsReport
};
