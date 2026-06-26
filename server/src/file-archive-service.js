const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function publicArchiveJob(job) {
  return {
    id: job.id,
    tenantId: job.tenantId,
    status: job.status,
    fileCount: job.fileIds ? job.fileIds.length : 0,
    fileIds: job.fileIds || [],
    archiveObjectKey: job.archiveObjectKey || '',
    reason: job.reason || '',
    errorMessage: job.errorMessage || '',
    createdBy: job.createdBy || '',
    createdAt: job.createdAt,
    completedAt: job.completedAt || ''
  };
}

async function listArchiveJobs(identity, options = {}) {
  const store = await readBusinessState();
  const jobs = (store.fileArchiveJobs || [])
    .filter((job) => identity.allTenants || job.tenantId === identity.tenantId)
    .filter((job) => !options.status || job.status === options.status)
    .map(publicArchiveJob);
  return { jobs };
}

function archiveCandidates(store, identity, options = {}) {
  const now = Date.now();
  const tenantId = options.tenantId || identity.tenantId;
  return (store.invoiceFiles || [])
    .filter((file) => identity.allTenants || file.tenantId === tenantId)
    .filter((file) => file.archiveStatus !== 'archived')
    .filter((file) => {
      if (Array.isArray(options.fileIds) && options.fileIds.length) {
        return options.fileIds.includes(file.id);
      }
      return file.retentionUntil && Date.parse(file.retentionUntil) <= now;
    });
}

async function runArchiveJobs(identity, input = {}) {
  const fileIds = Array.isArray(input.fileIds) ? input.fileIds.map(String).filter(Boolean) : [];
  const result = await updateBusinessState((store) => {
    store.fileArchiveJobs = store.fileArchiveJobs || [];
    const candidates = archiveCandidates(store, identity, {
      tenantId: input.tenantId,
      fileIds
    });
    const job = {
      id: createId('archive_job'),
      tenantId: input.tenantId || identity.tenantId || '',
      status: candidates.length ? 'completed' : 'skipped',
      fileIds: candidates.map((file) => file.id),
      archiveObjectKey: candidates.length
        ? `archives/${input.tenantId || identity.tenantId || 'default'}/${Date.now()}.manifest.json`
        : '',
      reason: candidates.length ? 'retention_expired_or_manual' : 'no_candidates',
      createdBy: identity.accountId,
      createdAt: nowIso(),
      completedAt: nowIso(),
      errorMessage: ''
    };
    candidates.forEach((file) => {
      file.archiveStatus = 'archived';
      file.archiveJobId = job.id;
      file.archivedAt = nowIso();
    });
    store.fileArchiveJobs.unshift(job);
    store.fileArchiveJobs = store.fileArchiveJobs.slice(0, 5000);
    return {
      job: publicArchiveJob(job),
      archivedFiles: candidates.map((file) => ({
        id: file.id,
        tenantId: file.tenantId,
        fileName: file.originalName,
        sha256: file.sha256
      }))
    };
  });
  return result;
}

module.exports = {
  listArchiveJobs,
  runArchiveJobs
};
