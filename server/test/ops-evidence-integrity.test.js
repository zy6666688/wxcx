const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-evidence-integrity-'));
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';
process.env.S3_ENDPOINT = 'https://cos.ap-shanghai.myqcloud.com';
process.env.S3_BUCKET = 'invoice-production';
process.env.S3_REGION = 'ap-shanghai';

const { readBusinessState, updateBusinessState } = require('../src/repositories/business-repository');
const { activateRequiredTaxPolicyBaseline } = require('../src/compliance-service');
const {
  approvalAttestedContentSha256,
  launchApprovalsTrustAnchor,
  requiredTaxPolicyRuleContractSha256,
  validateDispositionManifest,
  validatePdfVerificationReport
} = require('../src/launch-approval-service');
const { recordIssuanceEvidence } = require('../src/ops-report-service');
const { getProductionReadiness } = require('../src/production-readiness-service');
const { TAX_POLICY_VERSION } = require('../../utils/tax-policy-rules');

const sha = (letter) => letter.repeat(64);
const emptySha = crypto.createHash('sha256').update('').digest('hex');
const now = new Date().toISOString();
const platform = { accountId: 'platform-release', allTenants: true };

function file(id, requestId, role, hash) {
  return { id, tenantId: 'tenant-a', invoiceRequestId: requestId, role, sha256: hash, scanStatus: 'clean' };
}

async function run() {
  try {
    const anchoredManifest = Buffer.from('{"version":"test"}');
    const anchoredSha = crypto.createHash('sha256').update(anchoredManifest).digest('hex');
    assert.equal(launchApprovalsTrustAnchor(anchoredManifest, {
      NODE_ENV: 'production', PRODUCT_MODE: 'sample_only', LAUNCH_APPROVALS_SHA256: anchoredSha
    }).ok, true);
    assert.equal(launchApprovalsTrustAnchor(anchoredManifest, {
      NODE_ENV: 'production', PRODUCT_MODE: 'sample_only', LAUNCH_APPROVALS_SHA256: sha('f')
    }).ok, false);
    const pdfReportFile = path.join(temporaryDirectory, 'pdf-verification-report.json');
    const pdfApprovals = [{
      id: 'sample_only_scope',
      valid: true,
      actualDocumentSha256: sha('a'),
      signedStatement: { signedApprovalSha256: sha('b') }
    }];
    const pdfReport = {
      schemaVersion: 1,
      artifactKind: 'launch_approval_pdf_text_verification',
      launchApprovalsSha256: crypto.createHash('sha256').update(anchoredManifest).digest('hex'),
      approvals: [{
        id: 'sample_only_scope',
        documentSha256: sha('a'),
        signedApprovalSha256: sha('b'),
        searchableTextSha256: sha('c'),
        bindingPassed: true
      }]
    };
    const pdfReportBuffer = Buffer.from(JSON.stringify(pdfReport));
    fs.writeFileSync(pdfReportFile, pdfReportBuffer);
    const pdfReportEnvironment = {
      NODE_ENV: 'production',
      PRODUCT_MODE: 'sample_only',
      LAUNCH_APPROVAL_PDF_REPORT_FILE: pdfReportFile,
      LAUNCH_APPROVAL_PDF_REPORT_SHA256: crypto.createHash('sha256').update(pdfReportBuffer).digest('hex')
    };
    assert.equal(validatePdfVerificationReport(anchoredManifest, pdfApprovals, pdfReportEnvironment).ok, true);
    assert.equal(validatePdfVerificationReport(anchoredManifest, pdfApprovals, {
      ...pdfReportEnvironment,
      LAUNCH_APPROVAL_PDF_REPORT_SHA256: sha('f')
    }).ok, false);
    assert.equal(validatePdfVerificationReport(anchoredManifest, [{
      ...pdfApprovals[0], actualDocumentSha256: sha('d')
    }], pdfReportEnvironment).ok, false);
    await updateBusinessState((store) => {
      store.opsRunReports = [
        { id: 'manual-backup', type: 'backup', status: 'pass', createdBy: 'platform-release', createdAt: now, detail: { ok: true } },
        { id: 'manual-restore', type: 'restore_drill', status: 'pass', createdBy: 'platform-release', createdAt: now, detail: { ok: true } }
      ];
      store.invoiceRequests = [
        { id: 'blue-request', tenantId: 'tenant-a', sourceChannel: 'manual', formalInvoiceNumber: 'BLUE-001', seller: { taxNumber: '91320594BLUE000001' } },
        { id: 'red-request', tenantId: 'tenant-a', sourceChannel: 'red_letter', formalInvoiceNumber: 'RED-001', seller: { taxNumber: '91320594RED0000001' }, special: { originalInvoiceNumber: 'BLUE-ORIGINAL-001' } }
      ];
      store.invoiceFiles = [
        file('blue-formal', 'blue-request', 'formal_invoice_pdf', sha('a')),
        file('blue-shot-1', 'blue-request', 'automation_result_evidence', sha('b')),
        file('blue-shot-2', 'blue-request', 'automation_precheck_evidence', sha('c')),
        file('red-formal', 'red-request', 'formal_invoice_pdf', sha('d')),
        file('red-shot-1', 'red-request', 'automation_result_evidence', sha('e')),
        file('red-shot-2', 'red-request', 'automation_red_confirmation_evidence', sha('f'))
      ];
      store.automationJobs = [
        {
          id: 'blue-job', tenantId: 'tenant-a', invoiceRequestId: 'blue-request', status: 'issued',
          standingAuthorizationId: 'AUTH-BLUE', finalSubmitConfirmedBy: 'standing-authorization:AUTH-BLUE', finalSubmitConfirmedAt: now,
          result: { formalInvoiceNumber: 'BLUE-001', formalInvoiceFileIds: ['blue-formal'] }
        },
        {
          id: 'red-job', tenantId: 'tenant-a', invoiceRequestId: 'red-request', status: 'issued', redConfirmationNo: 'RC-001',
          standingAuthorizationId: 'AUTH-RED', finalSubmitConfirmedBy: 'standing-authorization:AUTH-RED', finalSubmitConfirmedAt: now,
          result: { formalInvoiceNumber: 'RED-001', formalInvoiceFileIds: ['red-formal'] }
        }
      ];
      return true;
    });

    const approvalsFile = path.join(temporaryDirectory, 'launch-approvals.json');
    const policyPdf = Buffer.from('%PDF-1.7\npolicy signed by test fixture', 'utf8');
    const dataPdf = Buffer.from('%PDF-1.7\ndata isolation signed by test fixture', 'utf8');
    fs.writeFileSync(path.join(temporaryDirectory, 'tax-policy-signed.pdf'), policyPdf);
    fs.writeFileSync(path.join(temporaryDirectory, 'data-isolation-signed.pdf'), dataPdf);
    const dispositionManifest = {
      manifestVersion: 1,
      sourceDbSha256: sha('a'),
      migrationPolicy: 'none',
      summary: { recordCount: 1, byRecordType: { 'sqlite:invoice_requests': 1 } },
      records: [{
        sourceDbSha256: sha('a'),
        recordType: 'sqlite:invoice_requests',
        recordId: 'dev-request-1',
        disposition: 'exclude_test',
        reason: 'development test data excluded from production',
        reviewedBy: 'data-owner',
        reviewedAt: now
      }]
    };
    const bootstrapReport = {
      reportVersion: 1,
      generatedBy: 'db:assert-empty-production',
      generatedAt: now,
      database: {
        backend: 'postgres',
        fingerprint: sha('b'),
        tls: { enabled: true, protocol: 'TLSv1.3', cipher: 'TLS_AES_256_GCM_SHA384' },
        migrations: ['001_postgres_runtime_store'],
        appStateCount: 0,
        tableCounts: {
          schema_migrations: 3,
          app_state: 0,
          invoice_requests: 0,
          invoice_files: 0,
          automation_jobs: 0,
          execution_permits: 0,
          vm_agents: 0,
          tax_terminals: 0,
          vm_pool: 0
        }
      },
      objects: {
        objectCount: 0,
        inventorySha256: emptySha,
        capturedAt: now,
        bucketFingerprint: sha('c'),
        prefixFingerprint: sha('d')
      }
    };
    assert.equal(validateDispositionManifest(dispositionManifest).valid, true);
    assert.equal(validateDispositionManifest({
      ...dispositionManifest,
      records: dispositionManifest.records.map(({ reason: ignored, ...record }) => record)
    }).valid, false);
    assert.equal(validateDispositionManifest({
      ...dispositionManifest,
      summary: { ...dispositionManifest.summary, byRecordType: { wrong: 1 } }
    }).valid, false);
    fs.writeFileSync(path.join(temporaryDirectory, 'dev-data-disposition.json'), JSON.stringify(dispositionManifest));
    fs.writeFileSync(path.join(temporaryDirectory, 'production-bootstrap-empty.json'), JSON.stringify(bootstrapReport));
    const approvalIds = ['tax_and_rpa', 'privacy_and_data_processing', 'retention_and_security', 'tax_policy_baseline', 'production_data_isolation'];
    const approvalEvidence = Object.fromEntries(approvalIds.map((id) => {
      const documentFile = `approval-${id}.json`;
      const statement = id === 'tax_policy_baseline' ? {
        approvalId: id,
        policyVersion: TAX_POLICY_VERSION,
        ruleIds: ['small-scale-real-estate-lease-2026'],
        ruleContractSha256: requiredTaxPolicyRuleContractSha256(),
        applicableEntity: '企业小规模纳税人（不含自然人）',
        sourceUrls: ['https://jiangsu.chinatax.gov.cn/art/2026/3/16/art_8353_1717901.html'],
        conclusion: '企业小规模纳税人出租不动产仅允许3%征收率，保留开票方确认。',
        approvedBy: 'test-owner',
        approvedAt: now,
        signedApprovalFile: 'tax-policy-signed.pdf',
        signedApprovalSha256: crypto.createHash('sha256').update(policyPdf).digest('hex')
      } : id === 'production_data_isolation' ? {
        approvalId: id,
        dispositionManifestFile: 'dev-data-disposition.json',
        dispositionManifestSha256: crypto.createHash('sha256').update(JSON.stringify(dispositionManifest)).digest('hex'),
        bootstrapReportFile: 'production-bootstrap-empty.json',
        bootstrapReportSha256: crypto.createHash('sha256').update(JSON.stringify(bootstrapReport)).digest('hex'),
        sourceDbSha256: dispositionManifest.sourceDbSha256,
        recordCount: 1,
        migrationPolicy: 'none',
        allowedMigrationCount: 0,
        approvedBy: 'test-owner',
        approvedAt: now,
        signedApprovalFile: 'data-isolation-signed.pdf',
        signedApprovalSha256: crypto.createHash('sha256').update(dataPdf).digest('hex')
      } : {};
      const genericPdf = Buffer.from(`%PDF-1.7\n${id} signed by test fixture`, 'utf8');
      if (!statement.signedApprovalFile) {
        statement.signedApprovalFile = `${id}-signed.pdf`;
        statement.signedApprovalSha256 = crypto.createHash('sha256').update(genericPdf).digest('hex');
        fs.writeFileSync(path.join(temporaryDirectory, statement.signedApprovalFile), genericPdf);
      }
      Object.assign(statement, {
        statementVersion: 1,
        approvalId: id,
        reference: `REF-${id}`,
        scope: `production approval scope: ${id}`,
        conclusion: String(statement.conclusion || `approved for test: ${id}`),
        approvedBy: 'test-owner',
        approvedAt: now
      });
      statement.attestedContentSha256 = approvalAttestedContentSha256(statement);
      const content = Buffer.from(JSON.stringify(statement), 'utf8');
      fs.writeFileSync(path.join(temporaryDirectory, documentFile), content);
      return [id, {
        documentFile,
        documentSha256: crypto.createHash('sha256').update(content).digest('hex')
      }];
    }));
    const approvalManifest = {
      version: 'test-approved',
      approvals: approvalIds.map((id) => ({
        id,
        reference: `REF-${id}`,
        approvedBy: 'test-owner',
        approvedAt: now,
        ...(id === 'tax_policy_baseline' ? {
          policyVersion: TAX_POLICY_VERSION,
          ruleIds: ['small-scale-real-estate-lease-2026']
        } : {}),
        ...approvalEvidence[id]
      }))
    };
    const writeApprovalManifest = () => fs.writeFileSync(approvalsFile, JSON.stringify(approvalManifest));
    writeApprovalManifest();
    process.env.LAUNCH_APPROVALS_FILE = approvalsFile;

    let readiness = await getProductionReadiness({ strict: true, profile: 'infrastructure' });
    assert.equal(readiness.checks.find((item) => item.name === 'launch_approvals').status, 'pass');
    assert.equal(readiness.checks.find((item) => item.name === 'backup_recency').status, 'fail');
    assert.equal(readiness.checks.find((item) => item.name === 'restore_drill_recency').status, 'fail');

    fs.writeFileSync(path.join(temporaryDirectory, 'dev-data-disposition.json'), JSON.stringify({
      ...dispositionManifest,
      records: dispositionManifest.records.map((item) => ({ ...item, disposition: 'migrate' }))
    }));
    readiness = await getProductionReadiness({ strict: true, profile: 'infrastructure' });
    assert.equal(readiness.checks.find((item) => item.name === 'production_data_isolation').status, 'fail');
    fs.writeFileSync(path.join(temporaryDirectory, 'dev-data-disposition.json'), JSON.stringify(dispositionManifest));

    const taxAndRpaStatementFile = path.join(temporaryDirectory, approvalEvidence.tax_and_rpa.documentFile);
    const originalTaxAndRpaStatement = fs.readFileSync(taxAndRpaStatementFile);
    fs.writeFileSync(taxAndRpaStatementFile, 'tampered');
    readiness = await getProductionReadiness({ strict: true, profile: 'infrastructure' });
    assert.equal(readiness.checks.find((item) => item.name === 'launch_approvals').status, 'fail');
    fs.writeFileSync(taxAndRpaStatementFile, originalTaxAndRpaStatement);

    const policyApproval = approvalManifest.approvals.find((item) => item.id === 'tax_policy_baseline');
    policyApproval.policyVersion = 'cn-vat-2026-01';
    writeApprovalManifest();
    readiness = await getProductionReadiness({ strict: true, profile: 'infrastructure' });
    assert.equal(readiness.checks.find((item) => item.name === 'launch_approvals').status, 'fail');
    policyApproval.policyVersion = TAX_POLICY_VERSION;
    policyApproval.ruleIds = [];
    writeApprovalManifest();
    readiness = await getProductionReadiness({ strict: true, profile: 'infrastructure' });
    assert.equal(readiness.checks.find((item) => item.name === 'launch_approvals').status, 'fail');
    policyApproval.ruleIds = ['small-scale-real-estate-lease-2026'];
    writeApprovalManifest();
    approvalManifest.approvals.splice(approvalManifest.approvals.indexOf(policyApproval), 1);
    writeApprovalManifest();
    readiness = await getProductionReadiness({ strict: true, profile: 'infrastructure' });
    assert.equal(readiness.checks.find((item) => item.name === 'launch_approvals').status, 'fail');
    approvalManifest.approvals.push(policyApproval);
    writeApprovalManifest();

    fs.writeFileSync(path.join(temporaryDirectory, 'tax-policy-signed.pdf'), 'tampered');
    readiness = await getProductionReadiness({ strict: true, profile: 'infrastructure' });
    assert.equal(readiness.checks.find((item) => item.name === 'launch_approvals').status, 'fail');
    fs.writeFileSync(path.join(temporaryDirectory, 'tax-policy-signed.pdf'), policyPdf);

    await assert.rejects(
      activateRequiredTaxPolicyBaseline({ tenantId: 'platform', accountId: 'test-owner', roles: ['platform_release_manager'] }),
      (error) => error.code === 'TAX_POLICY_BASELINE_SELF_ACTIVATION_FORBIDDEN'
    );
    const activationIdentity = { tenantId: 'platform', accountId: 'platform-release', roles: ['platform_release_manager'] };
    const activated = await activateRequiredTaxPolicyBaseline(activationIdentity);
    assert.equal(activated.idempotent, false);
    const activatedStore = await readBusinessState();
    assert.equal(activatedStore.complianceRules.default.taxPolicyRules
      .find((rule) => rule.id === 'small-scale-real-estate-lease-2026').verificationStatus, 'verified');
    assert.equal(activatedStore.taxPolicyRules.default.rules
      .find((rule) => rule.id === 'small-scale-real-estate-lease-2026').verificationStatus, 'verified');
    const activationEvents = activatedStore.auditEvents.filter((event) => event.action === 'tax_policy_baseline.activate');
    assert.equal(activationEvents.length, 1);
    assert.equal(activationEvents[0].metadata.policyVersion, TAX_POLICY_VERSION);
    assert.equal(activationEvents[0].metadata.ruleId, 'small-scale-real-estate-lease-2026');
    assert.equal(activationEvents[0].metadata.attestedContentSha256,
      JSON.parse(fs.readFileSync(path.join(temporaryDirectory, approvalEvidence.tax_policy_baseline.documentFile), 'utf8')).attestedContentSha256);
    assert.equal((await activateRequiredTaxPolicyBaseline(activationIdentity)).idempotent, true);

    const policyStatementFile = path.join(temporaryDirectory, approvalEvidence.tax_policy_baseline.documentFile);
    const originalPolicyStatement = fs.readFileSync(policyStatementFile);
    const changedPolicyStatement = Buffer.from(JSON.stringify({
      ...JSON.parse(originalPolicyStatement.toString('utf8')),
      conclusion: '同一签字文件的另一份机器声明'
    }));
    const changedPolicyValue = JSON.parse(changedPolicyStatement.toString('utf8'));
    changedPolicyValue.attestedContentSha256 = approvalAttestedContentSha256(changedPolicyValue);
    const changedPolicyStatementWithHash = Buffer.from(JSON.stringify(changedPolicyValue));
    fs.writeFileSync(policyStatementFile, changedPolicyStatementWithHash);
    policyApproval.documentSha256 = crypto.createHash('sha256').update(changedPolicyStatementWithHash).digest('hex');
    writeApprovalManifest();
    await assert.rejects(
      activateRequiredTaxPolicyBaseline(activationIdentity),
      (error) => error.code === 'TAX_POLICY_BASELINE_APPROVAL_CHANGED'
    );
    fs.writeFileSync(policyStatementFile, originalPolicyStatement);
    policyApproval.documentSha256 = crypto.createHash('sha256').update(originalPolicyStatement).digest('hex');
    writeApprovalManifest();

    await updateBusinessState((store) => {
      store.opsRunReports.unshift(
        {
          id: 'script-backup', type: 'backup', status: 'pass', createdBy: 'backup-script', createdAt: now,
          detail: { ok: true, backupUri: 's3://invoice-backup/run', backupStorage: {
            bucket: 'invoice-backup', endpoint: 'https://cos.ap-guangzhou.myqcloud.com'
          }, finishedAt: now, rpo: {
            ok: true,
            targetMinutes: 15,
            observedLagMinutes: 5,
            recoveryPointAt: new Date(Date.parse(now) - 5 * 60 * 1000).toISOString(),
            evidenceRef: 'cos://invoice-evidence/pitr-test.json'
          }, steps: [
            { name: 'postgres_dump', ok: true, sha256: sha('1') },
            { name: 'object_mirror', ok: true, inventorySha256: sha('2') }
          ] }
        },
        {
          id: 'script-restore', type: 'restore_drill', status: 'pass', createdBy: 'restore-script', createdAt: now,
          detail: {
            ok: true,
            sourceBackupUri: 's3://invoice-backup/run',
            sourceBackupBucket: 'invoice-backup',
            sourceBackupEndpoint: 'https://cos.ap-guangzhou.myqcloud.com',
            sourceRpo: {
              ok: true,
              targetMinutes: 15,
              observedLagMinutes: 5,
              recoveryPointAt: new Date(Date.parse(now) - 5 * 60 * 1000).toISOString(),
              evidenceRef: 'cos://invoice-evidence/pitr-test.json'
            },
            durationMs: 30 * 60 * 1000,
            rto: { ok: true, targetMinutes: 120, observedMinutes: 30 },
            dumpSha256: sha('3'),
            restoredDatabase: 'restore_db',
            restoredObjectBucket: 'invoice-restore-drill',
            restoredObjectEndpoint: 'https://cos.ap-guangzhou.myqcloud.com',
            restoredObjectPrefix: 'restore-drill/1',
            databaseReconciliation: { ok: true },
            objectReconciliation: { ok: true }
          }
        }
      );
      return true;
    });
    readiness = await getProductionReadiness({ strict: true, profile: 'infrastructure' });
    // 本地 JSON 测试库无法提供当前生产 PostgreSQL/COS 指纹、COS VersionId 和外部 manifest 锚；
    // 即便报告声称由脚本生成，也必须继续阻断。完整正向绑定由 production-readiness-evidence-bindings.test.js 覆盖。
    assert.equal(readiness.checks.find((item) => item.name === 'backup_recency').status, 'fail');
    assert.equal(readiness.checks.find((item) => item.name === 'restore_drill_recency').status, 'fail');

    const blue = {
      kind: 'blue', authorizationReference: 'AUTH-BLUE', taxpayerId: '91320594BLUE000001', invoiceNumber: 'BLUE-001',
      formalInvoiceFileId: 'blue-formal', finalConfirmedBy: 'standing-authorization:AUTH-BLUE', screenshots: ['blue-shot-1', 'blue-shot-2']
    };
    await assert.rejects(recordIssuanceEvidence(platform, { ...blue, invoiceNumber: 'FAKE-001' }), (error) => error.code === 'ISSUANCE_EVIDENCE_NOT_VERIFIED');
    assert.equal((await recordIssuanceEvidence(platform, blue)).report.type, 'real_blue_evidence');

    const red = {
      kind: 'red', authorizationReference: 'AUTH-RED', taxpayerId: '91320594RED0000001', invoiceNumber: 'RED-001',
      formalInvoiceFileId: 'red-formal', finalConfirmedBy: 'standing-authorization:AUTH-RED', screenshots: ['red-shot-1', 'red-shot-2'],
      blueInvoiceNumber: 'BLUE-ORIGINAL-001', redConfirmationNo: 'RC-001'
    };
    await assert.rejects(recordIssuanceEvidence(platform, { ...red, redConfirmationNo: 'FAKE-RC' }), (error) => error.code === 'ISSUANCE_EVIDENCE_NOT_VERIFIED');
    assert.equal((await recordIssuanceEvidence(platform, red)).report.type, 'real_red_evidence');

    console.log('运行证据完整性测试通过：手工空报告不放行，蓝红票与真实任务强绑定。');
  } finally {
    delete process.env.LAUNCH_APPROVALS_FILE;
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
