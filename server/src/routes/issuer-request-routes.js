const { readJson, readUploadInput, sendJson } = require('../http-utils');
const {
  applyIssuerAutomationResult,
  buildIssuerCsv,
  getIssuerAutomationPayload,
  getIssuerRequest,
  listIssuerRequests,
  updateIssuerRequest
} = require('../invoice-request-service');
const { createIssuerMessage } = require('../client-message-service');
const {
  getIssuerAttachment,
  getInvoiceFileForDownload,
  getInvoiceFileForPreview,
  listInvoiceFilesForRequest,
  uploadInvoiceFile
} = require('../attachment-service');
const {
  createInvoiceLifecycleAction,
  listInvoiceLifecycleActions
} = require('../invoice-lifecycle-service');
const {
  createIssueJob,
  listIssueJobs,
  manualCompleteIssueJob,
  retryIssueJob,
  syncIssueJob
} = require('../invoice-job-service');
const {
  listExceptionTasks,
  resolveExceptionTask
} = require('../exception-task-service');
const {
  submitIssuerProviderRequest,
  syncIssuerProviderRequest,
  reconcileIssuerProviderRequests
} = require('../invoice-issuer-adapter');
const {
  sendAttachment,
  sendInvoiceFilePreview
} = require('../file-response');

async function handleIssuerRequestRoute(request, response, url, context) {
  const { requireIssuer, publish, subscribe } = context;
  if (request.method === 'GET' && url.pathname === '/issuer/events') {
    await requireIssuer(request, url);
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });
    response.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    subscribe(response);
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/requests/export.csv') {
    const identity = await requireIssuer(request, url, 'invoice.request.export');
    const requests = await listIssuerRequests({
      identity,
      status: url.searchParams.get('status'),
      keyword: url.searchParams.get('keyword')
    });
    const csv = buildIssuerCsv(requests);
    response.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="invoice-requests.csv"'
    });
    response.end(csv);
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/requests') {
    const identity = await requireIssuer(request, url);
    sendJson(response, 200, {
      requests: await listIssuerRequests({
        identity,
        status: url.searchParams.get('status'),
        keyword: url.searchParams.get('keyword')
      })
    });
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/provider-reconcile') {
    await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await reconcileIssuerProviderRequests(await readJson(request)));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/exception-tasks') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listExceptionTasks(identity, {
      status: url.searchParams.get('status'),
      type: url.searchParams.get('type')
    }));
    return true;
  }
  const exceptionTaskMatch = url.pathname.match(/^\/issuer\/api\/exception-tasks\/([^/]+)\/resolve$/);
  if (request.method === 'PATCH' && exceptionTaskMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await resolveExceptionTask(
      identity,
      decodeURIComponent(exceptionTaskMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  const issuerAttachmentMatch = url.pathname.match(/^\/issuer\/api\/attachments\/([^/]+)\/download$/);
  if (request.method === 'GET' && issuerAttachmentMatch) {
    await requireIssuer(request, url, 'invoice.request.export');
    await sendAttachment(
      response,
      await getIssuerAttachment(decodeURIComponent(issuerAttachmentMatch[1]))
    );
    return true;
  }
  const issuerRequestFilesMatch = url.pathname.match(/^\/issuer\/api\/requests\/([^/]+)\/files$/);
  if (request.method === 'GET' && issuerRequestFilesMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.export');
    sendJson(response, 200, {
      files: await listInvoiceFilesForRequest(
        identity,
        decodeURIComponent(issuerRequestFilesMatch[1])
      )
    });
    return true;
  }
  if (request.method === 'POST' && issuerRequestFilesMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 201, {
      file: await uploadInvoiceFile(
        identity,
        decodeURIComponent(issuerRequestFilesMatch[1]),
        await readUploadInput(request)
      )
    });
    return true;
  }
  const issuerInvoiceFileDownloadMatch = url.pathname.match(/^\/issuer\/api\/invoice-files\/([^/]+)\/download$/);
  if (request.method === 'GET' && issuerInvoiceFileDownloadMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.export');
    await sendAttachment(
      response,
      await getInvoiceFileForDownload(
        identity,
        decodeURIComponent(issuerInvoiceFileDownloadMatch[1]),
        'issuer'
      )
    );
    return true;
  }
  const issuerInvoiceFilePreviewMatch = url.pathname.match(/^\/issuer\/api\/invoice-files\/([^/]+)\/preview$/);
  if (request.method === 'GET' && issuerInvoiceFilePreviewMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.export');
    await sendInvoiceFilePreview(
      response,
      await getInvoiceFileForPreview(
        identity,
        decodeURIComponent(issuerInvoiceFilePreviewMatch[1]),
        'issuer'
      )
    );
    return true;
  }
  const issuerMessageMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/messages$/
  );
  if (request.method === 'POST' && issuerMessageMatch) {
    await requireIssuer(request, url, 'invoice.request.reject');
    const body = await readJson(request);
    const message = await createIssuerMessage(
      decodeURIComponent(issuerMessageMatch[1]),
      body
    );
    publish('client-message', { action: 'created', message });
    sendJson(response, 201, { message });
    return true;
  }
  const issuerProviderSubmitMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/provider-submit$/
  );
  if (request.method === 'POST' && issuerProviderSubmitMatch) {
    await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 200, await submitIssuerProviderRequest(
      decodeURIComponent(issuerProviderSubmitMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  const issuerAutomationPayloadMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/automation-payload$/
  );
  if (request.method === 'GET' && issuerAutomationPayloadMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 200, await getIssuerAutomationPayload(
      decodeURIComponent(issuerAutomationPayloadMatch[1]),
      identity
    ));
    return true;
  }
  const issuerLifecycleMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/lifecycle-actions$/
  );
  if (request.method === 'GET' && issuerLifecycleMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, {
      actions: await listInvoiceLifecycleActions(identity, decodeURIComponent(issuerLifecycleMatch[1]))
    });
    return true;
  }
  if (request.method === 'POST' && issuerLifecycleMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 201, {
      action: await createInvoiceLifecycleAction(
        identity,
        decodeURIComponent(issuerLifecycleMatch[1]),
        await readJson(request)
      )
    });
    return true;
  }
  const issuerAutomationResultMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/automation-result$/
  );
  if (request.method === 'POST' && issuerAutomationResultMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await applyIssuerAutomationResult(
      decodeURIComponent(issuerAutomationResultMatch[1]),
      await readJson(request),
      identity
    ));
    return true;
  }
  const issuerProviderSyncMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/provider-sync$/
  );
  if (request.method === 'POST' && issuerProviderSyncMatch) {
    await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await syncIssuerProviderRequest(
      decodeURIComponent(issuerProviderSyncMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  const issueJobsForRequestMatch = url.pathname.match(
    /^\/issuer\/api\/requests\/([^/]+)\/issue-jobs$/
  );
  if (request.method === 'GET' && issueJobsForRequestMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listIssueJobs(
      identity,
      decodeURIComponent(issueJobsForRequestMatch[1])
    ));
    return true;
  }
  if (request.method === 'POST' && issueJobsForRequestMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 201, await createIssueJob(
      identity,
      decodeURIComponent(issueJobsForRequestMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  const issueJobRetryMatch = url.pathname.match(/^\/issuer\/api\/issue-jobs\/([^/]+)\/retry$/);
  if (request.method === 'POST' && issueJobRetryMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await retryIssueJob(
      identity,
      decodeURIComponent(issueJobRetryMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  const issueJobSyncMatch = url.pathname.match(/^\/issuer\/api\/issue-jobs\/([^/]+)\/sync$/);
  if (request.method === 'POST' && issueJobSyncMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await syncIssueJob(
      identity,
      decodeURIComponent(issueJobSyncMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  const issueJobManualMatch = url.pathname.match(/^\/issuer\/api\/issue-jobs\/([^/]+)\/manual-complete$/);
  if (request.method === 'POST' && issueJobManualMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 200, await manualCompleteIssueJob(
      identity,
      decodeURIComponent(issueJobManualMatch[1]),
      await readJson(request)
    ));
    return true;
  }
  const issuerRequestMatch = url.pathname.match(/^\/issuer\/api\/requests\/([^/]+)$/);
  if (request.method === 'GET' && issuerRequestMatch) {
    const identity = await requireIssuer(request, url);
    sendJson(response, 200, {
      request: await getIssuerRequest(decodeURIComponent(issuerRequestMatch[1]), identity)
    });
    return true;
  }
  if (request.method === 'PATCH' && issuerRequestMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.review');
    sendJson(response, 200, {
      request: await updateIssuerRequest(
        decodeURIComponent(issuerRequestMatch[1]),
        await readJson(request),
        identity
      )
    });
    return true;
  }
  return false;
}

module.exports = {
  handleIssuerRequestRoute
};
