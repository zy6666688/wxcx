const { readJson, sendJson } = require('../http-utils');
const {
  acceptTenantInvitation
} = require('../tenant-ops-service');
const {
  listArchiveJobs,
  runArchiveJobs
} = require('../file-archive-service');
const {
  createBackupRun,
  createRestoreDrill,
  listOpsReports
} = require('../ops-report-service');

async function handleAdminRoute(request, response, url, context) {
  const { requireIssuer } = context;
  const tenantInvitationAcceptMatch = url.pathname.match(
    /^\/admin\/api\/tenant\/invitations\/([^/]+)\/accept$/
  );
  if (request.method === 'POST' && tenantInvitationAcceptMatch) {
    sendJson(response, 200, await acceptTenantInvitation({
      ...(await readJson(request)),
      invitationId: decodeURIComponent(tenantInvitationAcceptMatch[1])
    }));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/ops/reports') {
    const identity = await requireIssuer(request, url, 'audit.view');
    sendJson(response, 200, await listOpsReports(identity, {
      type: url.searchParams.get('type'),
      limit: url.searchParams.get('limit')
    }));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/admin/api/ops/backup-runs') {
    const identity = await requireIssuer(request, url, 'audit.view');
    sendJson(response, 201, await createBackupRun(identity, await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/admin/api/ops/restore-drills') {
    const identity = await requireIssuer(request, url, 'audit.view');
    sendJson(response, 201, await createRestoreDrill(identity, await readJson(request)));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/admin/api/files/archive-jobs') {
    const identity = await requireIssuer(request, url, 'audit.view');
    sendJson(response, 200, await listArchiveJobs(identity, {
      status: url.searchParams.get('status')
    }));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/admin/api/files/archive-jobs/run') {
    const identity = await requireIssuer(request, url, 'audit.view');
    sendJson(response, 201, await runArchiveJobs(identity, await readJson(request)));
    return true;
  }
  return false;
}

module.exports = {
  handleAdminRoute
};
