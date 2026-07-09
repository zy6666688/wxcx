const { updateBusinessState } = require('./repositories/business-repository');

function nowIso() {
  return new Date().toISOString();
}

async function getSupportRuntimeMetadata(identity) {
  return updateBusinessState((store) => {
    const tenantId = identity.tenantId;
    const requests = (store.invoiceRequests || []).filter((item) => item.tenantId === tenantId);
    const jobs = (store.automationJobs || []).filter((item) => item.tenantId === tenantId);
    const agents = (store.vmAgents || []).filter((item) => item.tenantId === tenantId);
    const statusCounts = requests.reduce((result, item) => {
      result[item.status || 'unknown'] = Number(result[item.status || 'unknown'] || 0) + 1;
      return result;
    }, {});
    const at = nowIso();
    store.supportAccessAudit = Array.isArray(store.supportAccessAudit) ? store.supportAccessAudit : [];
    store.supportAccessAudit.unshift({
      id: `support_audit_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`,
      tenantId,
      actorAccountId: identity.accountId,
      action: 'runtime_metadata_viewed',
      businessContentRevealed: false,
      createdAt: at
    });
    store.supportAccessAudit = store.supportAccessAudit.slice(0, 10000);
    return {
      tenantId,
      generatedAt: at,
      requests: {
        total: requests.length,
        statusCounts
      },
      automation: {
        active: jobs.filter((item) => !['issued', 'failed', 'manual_required', 'owner_rejected'].includes(item.status)).length,
        resultUnknown: jobs.filter((item) => item.status === 'result_unknown').length
      },
      agents: {
        total: agents.length,
        online: agents.filter((item) => Date.now() - Date.parse(item.lastSeenAt || '') < 2 * 60 * 1000).length
      },
      businessContentRevealed: false
    };
  });
}

module.exports = { getSupportRuntimeMetadata };
