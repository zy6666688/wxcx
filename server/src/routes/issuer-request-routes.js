const { readJson, readUploadInput, sendJson } = require('../http-utils');
const {
  applyIssuerAutomationResult,
  buildIssuerCsv,
  getIssuerAutomationPayload,
  getIssuerRequest,
  listIssuerRequests,
  rollbackIssuerRequest,
  updateIssuerRequest,
  updateIssuerSample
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
  confirmRedLetterAction,
  createRedConfirmationSheet,
  createInvoiceLifecycleAction,
  listInvoiceLifecycleActions
} = require('../invoice-lifecycle-service');
const {
  createIssueJob,
  listIssueJobs,
  retryIssueJob,
  syncIssueJob
} = require('../invoice-job-service');
const {
  listExceptionTasks
} = require('../exception-task-service');
const {
  syncIssuerProviderRequest,
  reconcileIssuerProviderRequests
} = require('../invoice-issuer-adapter');
const {
  sendAttachment,
  sendInvoiceFilePreview
} = require('../file-response');
const {
  getControlCenterMetrics,
  listControlCenterTasks,
} = require('../control-center-service');
const {
  executeControlCenterCommand,
  listControlCenterCommandAudit
} = require('../control-center-command-service');
const {
  createInvoiceInventoryOperation,
  listInvoiceInventory
} = require('../invoice-inventory-service');
const {
  createTaxReportingRecord,
  listTaxReportingRecords
} = require('../tax-reporting-service');
const { getTaxControlReportStatus, runTaxControlAutoReport } = require('../tax-control-device-service');
const { getIssuerBatchResults } = require('../batch-service');
const {
  approveSellerProfileChangeRequest,
  getSellerProfileEvidenceAttachment,
  listIssuerSellerProfileChangeRequests,
  rejectSellerProfileChangeRequest
} = require('../seller-profile-change-service');
const { assertRealIssuanceAllowed, isSampleOnly } = require('../product-mode');

const SAMPLE_ONLY_ISSUER_PATH = /^(?:\/issuer\/api\/(?:invoice-inventory|tax-reporting|provider-reconcile|invoice-files\/|requests\/[^/]+\/(?:files|provider-submit|lifecycle-actions|automation-payload|automation-result|provider-sync|issue-jobs)|issue-jobs\/[^/]+\/(?:retry|sync|manual-complete)))/;

async function handleIssuerRequestRoute(request, response, url, context) {
  const { requireIssuer, publish, subscribe } = context;
  if (isSampleOnly() && SAMPLE_ONLY_ISSUER_PATH.test(url.pathname)) {
    assertRealIssuanceAllowed();
  }
  if (request.method === 'GET' && url.pathname === '/issuer/events') {
    const identity = await requireIssuer(request, url);
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    response.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    subscribe(response, identity);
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
        keyword: url.searchParams.get('keyword'),
        sourceBatchId: url.searchParams.get('sourceBatchId')
      })
    });
    return true;
  }
  const issuerBatchResultsMatch = url.pathname.match(/^\/issuer\/api\/batches\/([^/]+)\/results$/);
  if (request.method === 'GET' && issuerBatchResultsMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await getIssuerBatchResults(identity, decodeURIComponent(issuerBatchResultsMatch[1])));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/control-center/tasks') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listControlCenterTasks(identity, {
      lane: url.searchParams.get('lane'),
      status: url.searchParams.get('status'),
      keyword: url.searchParams.get('keyword'),
      assignedOperator: url.searchParams.get('assignedOperator'),
      sourceChannel: url.searchParams.get('sourceChannel'),
      errorType: url.searchParams.get('errorType'),
      vmId: url.searchParams.get('vmId'),
      minAmount: url.searchParams.get('minAmount'),
      maxAmount: url.searchParams.get('maxAmount'),
      sort: url.searchParams.get('sort'),
      limit: url.searchParams.get('limit')
    }));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/control-center/metrics') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await getControlCenterMetrics(identity, {
      lane: url.searchParams.get('lane'),
      status: url.searchParams.get('status'),
      keyword: url.searchParams.get('keyword'),
      assignedOperator: url.searchParams.get('assignedOperator'),
      sourceChannel: url.searchParams.get('sourceChannel'),
      errorType: url.searchParams.get('errorType'),
      vmId: url.searchParams.get('vmId')
    }));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/control-center/command-audit') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listControlCenterCommandAudit(identity, {
      requestId: url.searchParams.get('requestId'),
      jobId: url.searchParams.get('jobId'),
      exceptionTaskId: url.searchParams.get('exceptionTaskId') || url.searchParams.get('taskId'),
      vmId: url.searchParams.get('vmId'),
      terminalId: url.searchParams.get('terminalId'),
      limit: url.searchParams.get('limit')
    }));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/control-center/commands') {
    const identity = await requireIssuer(request, url, 'invoice.request.manual_intervene');
    sendJson(response, 200, await executeControlCenterCommand(identity, await readJson(request)));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/invoice-inventory') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, await listInvoiceInventory(identity, {
      tenantId: url.searchParams.get('tenantId'),
      type: url.searchParams.get('type'),
      status: url.searchParams.get('status')
    }));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/invoice-inventory/operations') {
    const identity = await requireIssuer(request, url, 'invoice.inventory.manage');
    sendJson(response, 201, await createInvoiceInventoryOperation(identity, await readJson(request)));
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/tax-reporting') {
    const identity = await requireIssuer(request, url, 'invoice.request.view_tenant');
    sendJson(response, 200, {
      ...(await listTaxReportingRecords(identity, {
        tenantId: url.searchParams.get('tenantId'),
        type: url.searchParams.get('type'),
        status: url.searchParams.get('status')
      })),
      bridge: getTaxControlReportStatus()
    });
    return true;
  }
  if (request.method === 'GET' && url.pathname === '/issuer/api/seller-profile-change-requests') {
    const identity = await requireIssuer(request, url, 'seller_profile.review');
    sendJson(response, 200, await listIssuerSellerProfileChangeRequests(identity, {
      status: url.searchParams.get('status')
    }));
    return true;
  }
  const sellerProfileApproveMatch = url.pathname.match(/^\/issuer\/api\/seller-profile-change-requests\/([^/]+)\/approve$/);
  if (request.method === 'POST' && sellerProfileApproveMatch) {
    const identity = await requireIssuer(request, url, 'seller_profile.review');
    const body = await readJson(request);
    sendJson(response, 200, await approveSellerProfileChangeRequest(
      identity,
      decodeURIComponent(sellerProfileApproveMatch[1]),
      { ...body, requestId: request.requestId }
    ));
    return true;
  }
  const sellerProfileRejectMatch = url.pathname.match(/^\/issuer\/api\/seller-profile-change-requests\/([^/]+)\/reject$/);
  if (request.method === 'POST' && sellerProfileRejectMatch) {
    const identity = await requireIssuer(request, url, 'seller_profile.review');
    const body = await readJson(request);
    sendJson(response, 200, await rejectSellerProfileChangeRequest(
      identity,
      decodeURIComponent(sellerProfileRejectMatch[1]),
      { ...body, requestId: request.requestId }
    ));
    return true;
  }
  const sellerProfileEvidenceMatch = url.pathname.match(/^\/issuer\/api\/seller-profile-change-requests\/([^/]+)\/evidence\/([^/]+)\/download$/);
  if (request.method === 'GET' && sellerProfileEvidenceMatch) {
    const identity = await requireIssuer(request, url, 'seller_profile.review');
    await sendAttachment(response, await getSellerProfileEvidenceAttachment(
      { ...identity, requestId: request.requestId },
      decodeURIComponent(sellerProfileEvidenceMatch[1]),
      decodeURIComponent(sellerProfileEvidenceMatch[2])
    ));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/tax-reporting/records') {
    const identity = await requireIssuer(request, url, 'tax_reporting.manage');
    sendJson(response, 201, await createTaxReportingRecord(identity, await readJson(request)));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/tax-reporting/auto-report') {
    const identity = await requireIssuer(request, url, 'tax_reporting.manage');
    sendJson(response, 201, await runTaxControlAutoReport(identity, await readJson(request)));
    return true;
  }
  if (request.method === 'PATCH' && url.pathname === '/issuer/api/control-center/tasks/bulk') {
    const identity = await requireIssuer(request, url, 'invoice.request.manual_intervene');
    const body = await readJson(request);
    const actionMap = {
      claim: 'bulk_claim',
      release: 'bulk_release',
      priority: 'bulk_set_priority',
      manual_required: 'bulk_manual_required'
    };
    sendJson(response, 200, await executeControlCenterCommand(identity, {
      command: actionMap[body.action] || body.action,
      requestIds: body.ids,
      operator: body.operator,
      reason: body.reason || body.message,
      payload: body
    }));
    return true;
  }
  const controlTaskClaimMatch = url.pathname.match(/^\/issuer\/api\/control-center\/tasks\/([^/]+)\/claim$/);
  if (request.method === 'POST' && controlTaskClaimMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    const body = await readJson(request);
    sendJson(response, 200, await executeControlCenterCommand(identity, {
      command: 'claim',
      requestId: decodeURIComponent(controlTaskClaimMatch[1]),
      operator: body.operator,
      payload: body
    }));
    return true;
  }
  const controlTaskReleaseMatch = url.pathname.match(/^\/issuer\/api\/control-center\/tasks\/([^/]+)\/release$/);
  if (request.method === 'POST' && controlTaskReleaseMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    const body = await readJson(request);
    sendJson(response, 200, await executeControlCenterCommand(identity, {
      command: 'release',
      requestId: decodeURIComponent(controlTaskReleaseMatch[1]),
      operator: body.operator,
      payload: body
    }));
    return true;
  }
  const controlTaskAssignMatch = url.pathname.match(/^\/issuer\/api\/control-center\/tasks\/([^/]+)\/assign$/);
  if (request.method === 'PATCH' && controlTaskAssignMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    const body = await readJson(request);
    sendJson(response, 200, await executeControlCenterCommand(identity, {
      command: 'assign',
      requestId: decodeURIComponent(controlTaskAssignMatch[1]),
      operator: body.operator,
      payload: body
    }));
    return true;
  }
  const controlTaskPriorityMatch = url.pathname.match(/^\/issuer\/api\/control-center\/tasks\/([^/]+)\/priority$/);
  if (request.method === 'PATCH' && controlTaskPriorityMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    const body = await readJson(request);
    sendJson(response, 200, await executeControlCenterCommand(identity, {
      command: 'set_priority',
      requestId: decodeURIComponent(controlTaskPriorityMatch[1]),
      operator: body.operator,
      payload: body
    }));
    return true;
  }
  if (request.method === 'POST' && url.pathname === '/issuer/api/provider-reconcile') {
    const identity = await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await reconcileIssuerProviderRequests(identity, await readJson(request)));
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
    const identity = await requireIssuer(request, url, 'invoice.request.manual_intervene');
    const body = await readJson(request);
    sendJson(response, 200, await executeControlCenterCommand(identity, {
      command: 'resolve_exception_task',
      exceptionTaskId: decodeURIComponent(exceptionTaskMatch[1]),
      operator: body.operator,
      reason: body.reason || body.message,
      payload: body
    }));
    return true;
  }
  const issuerAttachmentMatch = url.pathname.match(/^\/issuer\/api\/attachments\/([^/]+)\/download$/);
  if (request.method === 'GET' && issuerAttachmentMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.export');
    await sendAttachment(
      response,
      await getIssuerAttachment(identity, decodeURIComponent(issuerAttachmentMatch[1]))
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
    const identity = await requireIssuer(request, url, 'invoice.request.reject');
    const body = await readJson(request);
    const message = await createIssuerMessage(
      identity,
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
    const identity = await requireIssuer(request, url, 'invoice.request.issue');
    sendJson(response, 200, await createIssueJob(
      identity,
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
  const redConfirmationMatch = url.pathname.match(/^\/issuer\/api\/lifecycle-actions\/([^/]+)\/confirmation$/);
  const redConfirmationSheetMatch = url.pathname.match(/^\/issuer\/api\/lifecycle-actions\/([^/]+)\/confirmation-sheet$/);
  if (request.method === 'POST' && redConfirmationSheetMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.manual_intervene');
    sendJson(response, 201, {
      action: await createRedConfirmationSheet(identity, decodeURIComponent(redConfirmationSheetMatch[1]), await readJson(request))
    });
    return true;
  }
  if (request.method === 'PATCH' && redConfirmationMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.manual_intervene');
    sendJson(response, 200, {
      action: await confirmRedLetterAction(identity, decodeURIComponent(redConfirmationMatch[1]), await readJson(request))
    });
    return true;
  }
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
    const identity = await requireIssuer(request, url, 'invoice.request.retry');
    sendJson(response, 200, await syncIssuerProviderRequest(
      identity,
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
    const identity = await requireIssuer(request, url, 'invoice.request.manual_intervene');
    const body = await readJson(request);
    sendJson(response, 200, await executeControlCenterCommand(identity, {
      command: 'manual_complete_issue_job',
      jobId: decodeURIComponent(issueJobManualMatch[1]),
      operator: body.operator,
      reason: body.reason || body.message || body.manualReason,
      payload: body
    }));
    return true;
  }
  const issuerRequestMatch = url.pathname.match(/^\/issuer\/api\/requests\/([^/]+)$/);
  const issuerSampleMatch = url.pathname.match(/^\/issuer\/api\/requests\/([^/]+)\/sample$/);
  if (request.method === 'PATCH' && issuerSampleMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.review');
    sendJson(response, 200, {
      request: await updateIssuerSample(
        decodeURIComponent(issuerSampleMatch[1]),
        await readJson(request),
        identity
      )
    });
    return true;
  }
  const issuerRollbackMatch = url.pathname.match(/^\/issuer\/api\/requests\/([^/]+)\/rollback$/);
  if (request.method === 'POST' && issuerRollbackMatch) {
    const identity = await requireIssuer(request, url, 'invoice.request.reject');
    sendJson(response, 200, {
      request: await rollbackIssuerRequest(
        decodeURIComponent(issuerRollbackMatch[1]),
        await readJson(request),
        identity
      )
    });
    return true;
  }
  if (request.method === 'GET' && issuerRequestMatch) {
    const identity = await requireIssuer(request, url);
    sendJson(response, 200, {
      request: await getIssuerRequest(decodeURIComponent(issuerRequestMatch[1]), identity)
    });
    return true;
  }
  if (request.method === 'PATCH' && issuerRequestMatch) {
    const body = await readJson(request);
    const status = String(body.status || '');
    if (isSampleOnly() && (
      ['ready_to_issue', 'issuing', 'issued', 'issue_failed'].includes(status)
      || body.formalInvoiceNumber
      || body.formalInvoiceUrl
      || body.formalInvoiceFileId
    )) {
      assertRealIssuanceAllowed();
    }
    const highRiskStatus = ['issued', 'issue_failed', 'rejected'].includes(status);
    const identity = await requireIssuer(request, url, highRiskStatus ? 'invoice.request.manual_intervene' : 'invoice.request.review');
    if (highRiskStatus) {
      const fallbackIssuedReason = status === 'issued'
        && body.formalInvoiceNumber
        && (body.formalInvoiceUrl || body.formalInvoiceFileId)
        ? '人工回传正式发票'
        : '';
      sendJson(response, 200, await executeControlCenterCommand(identity, {
        command: 'request_status_transition',
        requestId: decodeURIComponent(issuerRequestMatch[1]),
        operator: body.operator,
        reason: body.reason || body.manualReason || body.issueFailureReason || body.rejectionReason || fallbackIssuedReason,
        payload: body
      }));
    } else {
      sendJson(response, 200, {
        request: await updateIssuerRequest(
          decodeURIComponent(issuerRequestMatch[1]),
          body,
          identity
        )
      });
    }
    return true;
  }
  return false;
}

module.exports = {
  handleIssuerRequestRoute
};
