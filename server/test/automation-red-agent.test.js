'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `automation-red-agent-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');

const { updateBusinessState, readBusinessState } = require('../src/repositories/business-repository');
const { recordRedConfirmationCheck, recordRedConfirmationResult } = require('../src/automation-agent-service');

async function seed(buyerConfirmationStatus) {
  await updateBusinessState((store) => {
    store.invoiceRequests = [{
      id: 'red-request', tenantId: 'tenant-a', productMode: 'full', sourceChannel: 'red_letter', redLetterStatus: 'confirmation_required',
      special: { buyerConfirmationStatus }, updatedAt: new Date().toISOString()
    }];
    store.invoiceLifecycleActions = [{
      id: 'red-action', tenantId: 'tenant-a', invoiceRequestId: 'red-request', actionType: 'red_letter',
      status: 'confirmation_required', redConfirmationNo: ''
    }];
    store.automationJobs = [{
      id: 'red-job', tenantId: 'tenant-a', invoiceRequestId: 'red-request', agentId: 'agent-a', vmId: 'vm-a',
      terminalId: 'terminal-a', status: 'creating_confirmation', steps: [], leaseExpiresAt: new Date(Date.now() + 60000).toISOString()
    }];
    store.vmAgents = [{ id: 'agent-a', tenantId: 'tenant-a', currentJobId: 'red-job', status: 'busy' }];
    store.vmPool = [{ id: 'vm-a', status: 'busy' }];
    store.taxTerminals = [{ id: 'terminal-a', tenantId: 'tenant-a', currentJobId: 'red-job', status: 'busy' }];
    store.invoiceFiles = [{
      id: 'red-evidence', tenantId: 'tenant-a', invoiceRequestId: 'red-request', role: 'automation_red_confirmation_evidence'
    }];
    return true;
  });
}

async function run() {
  await fs.mkdir(temporaryDirectory, { recursive: true });
  try {
    await seed('usage_confirmed');
    const waiting = await recordRedConfirmationResult('red-job', {
      agentId: 'agent-a', agentTenantId: 'tenant-a', redConfirmationNo: 'RC-001', evidenceFileId: 'red-evidence'
    });
    assert.equal(waiting.canContinue, false);
    assert.equal(waiting.job.status, 'waiting_counterparty');
    assert.ok(waiting.job.nextCheckAt);
    const released = await readBusinessState();
    assert.equal(released.vmAgents[0].currentJobId, '');
    assert.equal(released.taxTerminals[0].currentJobId, '');

    await assert.rejects(() => recordRedConfirmationResult('red-job', {
      agentId: 'agent-a', agentTenantId: 'tenant-a', redConfirmationNo: 'RC-OTHER', evidenceFileId: 'red-evidence'
    }), (error) => error.code === 'RED_CONFIRMATION_IDEMPOTENCY_CONFLICT');

    const confirmed = await recordRedConfirmationCheck('red-job', {
      agentId: 'agent-a', agentTenantId: 'tenant-a', confirmed: true, evidenceFileId: 'red-evidence'
    });
    assert.equal(confirmed.canContinue, true);
    assert.equal(confirmed.lifecycleAction.status, 'confirmed');

    await seed('not_confirmed');
    const direct = await recordRedConfirmationResult('red-job', {
      agentId: 'agent-a', agentTenantId: 'tenant-a', redConfirmationNo: 'RC-002', evidenceFileId: 'red-evidence'
    });
    assert.equal(direct.canContinue, true);
    assert.equal(direct.job.status, 'confirmed');
    console.log('automation-red-agent.test.js passed');
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
