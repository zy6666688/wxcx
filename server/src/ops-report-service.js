const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { assertRealIssuanceAllowed } = require('./product-mode');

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
  const permissions = identity && identity.permissions || [];
  if (!permissions.includes('*') && !permissions.includes('platform.release.view')) {
    throw Object.assign(new Error('只有平台发布负责人可以查看全国运行证据'), {
      statusCode: 403,
      code: 'PLATFORM_RELEASE_FORBIDDEN'
    });
  }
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

async function recordIssuanceEvidence(identity, input = {}) {
  assertRealIssuanceAllowed();
  const kind = cleanText(input.kind, 20);
  const required = ['authorizationReference', 'taxpayerId', 'invoiceNumber', 'formalInvoiceFileId', 'finalConfirmedBy'];
  const missing = required.filter((field) => !cleanText(input[field], 500));
  if (!['blue', 'red'].includes(kind) || missing.length || !Array.isArray(input.screenshots) || input.screenshots.length < 2) {
    throw Object.assign(new Error(`真实签发证据不完整：${missing.join(', ') || 'kind/screenshots'}`), {
      statusCode: 400,
      code: 'ISSUANCE_EVIDENCE_INCOMPLETE'
    });
  }
  if (kind === 'red' && (!cleanText(input.blueInvoiceNumber, 120) || !cleanText(input.redConfirmationNo, 120))) {
    throw Object.assign(new Error('红字证据必须包含蓝字票号和确认单编号'), { statusCode: 400, code: 'RED_EVIDENCE_INCOMPLETE' });
  }
  const store = await readBusinessState();
  const formalFile = (store.invoiceFiles || []).find((file) => file.id === cleanText(input.formalInvoiceFileId, 120)
    && (identity.allTenants || file.tenantId === identity.tenantId)
    && String(file.role || '').startsWith('formal_invoice_')
    && file.sha256
    && !['infected', 'failed'].includes(file.scanStatus));
  const request = formalFile && (store.invoiceRequests || []).find((item) => item.id === formalFile.invoiceRequestId);
  const job = request && (store.automationJobs || []).find((item) => item.invoiceRequestId === request.id
    && item.status === 'issued'
    && item.finalSubmitConfirmedAt
    && item.result && (item.result.formalInvoiceFileIds || []).includes(formalFile.id));
  const screenshotFiles = (input.screenshots || []).map((fileId) => (store.invoiceFiles || []).find((file) => file.id === cleanText(fileId, 120)
    && formalFile && file.tenantId === formalFile.tenantId
    && file.invoiceRequestId === formalFile.invoiceRequestId
    && String(file.role || '').startsWith('automation_')
    && file.sha256
    && file.scanStatus === 'clean'));
  const kindMatches = request && (kind === 'red' ? request.sourceChannel === 'red_letter' : request.sourceChannel !== 'red_letter');
  const expectedInvoiceNumber = cleanText(job?.result?.formalInvoiceNumber || request?.formalInvoiceNumber, 120);
  const expectedTaxpayerId = cleanText(request?.seller?.taxNumber, 120);
  const expectedConfirmedBy = cleanText(job?.finalSubmitConfirmedBy, 120);
  const expectedAuthorization = cleanText(job?.standingAuthorizationId
    || expectedConfirmedBy.replace(/^standing-authorization:/, ''), 300);
  const expectedBlueInvoiceNumber = cleanText(request?.special?.originalInvoiceNumber, 120);
  const expectedRedConfirmationNo = cleanText(job?.redConfirmationNo, 120);
  const contextMatches = expectedInvoiceNumber === cleanText(input.invoiceNumber, 120)
    && expectedTaxpayerId === cleanText(input.taxpayerId, 120)
    && expectedConfirmedBy === cleanText(input.finalConfirmedBy, 120)
    && expectedAuthorization === cleanText(input.authorizationReference, 300)
    && (kind !== 'red' || (expectedBlueInvoiceNumber === cleanText(input.blueInvoiceNumber, 120)
      && expectedRedConfirmationNo === cleanText(input.redConfirmationNo, 120)));
  if (!formalFile || formalFile.scanStatus !== 'clean' || !request || !job || !kindMatches
    || screenshotFiles.some((file) => !file) || !contextMatches) {
    throw Object.assign(new Error('真实签发证据文件、任务状态或蓝红类型校验失败'), { statusCode: 409, code: 'ISSUANCE_EVIDENCE_NOT_VERIFIED' });
  }
  return recordOpsReport(identity, {
    type: kind === 'blue' ? 'real_blue_evidence' : 'real_red_evidence',
    status: 'pass',
    summary: `授权真实${kind === 'blue' ? '蓝' : '红'}票证据已登记`,
    detail: {
      authorizationReference: cleanText(input.authorizationReference, 300),
      taxpayerId: cleanText(input.taxpayerId, 120),
      invoiceNumber: cleanText(input.invoiceNumber, 120),
      formalInvoiceFileId: cleanText(input.formalInvoiceFileId, 120),
      formalInvoiceFileSha256: formalFile.sha256,
      invoiceRequestId: request.id,
      automationJobId: job.id,
      finalConfirmedBy: cleanText(input.finalConfirmedBy, 120),
      blueInvoiceNumber: cleanText(input.blueInvoiceNumber, 120),
      redConfirmationNo: cleanText(input.redConfirmationNo, 120),
      screenshots: screenshotFiles.map((file) => ({ fileId: file.id, sha256: file.sha256 }))
    }
  });
}

async function recordStageAClosure(identity, input = {}) {
  assertRealIssuanceAllowed();
  const store = await readBusinessState();
  const job = (store.automationJobs || []).find((item) => item.id === cleanText(input.jobId, 120)
    && (identity.allTenants || item.tenantId === identity.tenantId));
  if (!job || job.status !== 'precheck_completed' || !job.precheckEvidenceFileId) {
    throw Object.assign(new Error('阶段 A 任务尚未取得中央预检证据并完成释放'), { statusCode: 409, code: 'STAGE_A_CLOSURE_INCOMPLETE' });
  }
  const file = (store.invoiceFiles || []).find((item) => item.id === job.precheckEvidenceFileId
    && item.invoiceRequestId === job.invoiceRequestId
    && item.role === 'automation_precheck_evidence');
  const agent = (store.vmAgents || []).find((item) => item.id === job.agentId);
  if (!file || (agent && agent.currentJobId)) {
    throw Object.assign(new Error('阶段 A 中央证据缺失或 Agent 尚未释放'), { statusCode: 409, code: 'STAGE_A_CLOSURE_INCOMPLETE' });
  }
  const runKind = cleanText(input.runKind || 'fixture', 40);
  let portalOrigin = '';
  try { portalOrigin = new URL(job.portalPageUrl || '').origin; } catch {}
  if (runKind === 'real_tax_portal' && (!agent?.ecsInstanceId || !agent?.agentBuildVersion || !agent?.browserVersion
    || !job.adapterVersion || !/^https:\/\//i.test(portalOrigin) || /localhost|127\.0\.0\.1/i.test(portalOrigin))) {
    throw Object.assign(new Error('真实税局闭环缺少 ECS、Agent、浏览器、适配器或 HTTPS 税局来源证明'), { statusCode: 409, code: 'REAL_STAGE_A_ATTESTATION_INCOMPLETE' });
  }
  return recordOpsReport(identity, {
    type: 'automation_stage_a',
    status: 'pass',
    summary: 'VM—中控台—小程序阶段 A 提交前闭环已验证',
    detail: {
      runKind,
      jobId: job.id,
      requestId: job.invoiceRequestId,
      agentId: job.agentId,
      ecsInstanceId: agent && agent.ecsInstanceId || '',
      agentBuildVersion: agent && agent.agentBuildVersion || '',
      browserVersion: agent && agent.browserVersion || '',
      adapterVersion: job.adapterVersion || agent && agent.adapterVersion || '',
      portalOrigin,
      evidenceFileId: file.id,
      evidenceSha256: file.sha256
    }
  });
}

module.exports = {
  createBackupRun,
  createRestoreDrill,
  listOpsReports,
  recordStageAClosure,
  recordIssuanceEvidence,
  recordOpsReport
};
