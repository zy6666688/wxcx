'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `sample-coordinate-draft-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';
process.env.PRODUCT_MODE = 'sample_only';

const {
  deleteSampleCoordinateDraft,
  exportSampleCoordinateDrafts,
  listSampleCoordinateDrafts,
  saveSampleCoordinateDraft
} = require('../src/sample-coordinate-draft-service');
const { readStore } = require('../src/store');

const identity = {
  tenantId: 'platform',
  accountId: 'release_manager_1',
  roles: ['platform_release_manager']
};

function payload(variant, overrides = {}) {
  return {
    templateKey: variant.templateKey,
    variantKey: variant.variantKey,
    baseContractSha256: variant.baseContractSha256,
    expectedRevision: variant.draft?.revision || 0,
    fields: variant.fields.map(({ fieldPath, x, y, w, h }) => ({ fieldPath, x, y, w, h })),
    ...overrides
  };
}

async function expectCode(operation, code) {
  await assert.rejects(operation, (error) => {
    assert.equal(error.code, code);
    return true;
  });
}

async function run() {
  await fs.mkdir(temporaryDirectory, { recursive: true });
  try {
    const initial = await listSampleCoordinateDrafts();
    assert.equal(initial.artifactKind, 'sample_coordinate_draft_workspace');
    assert.equal(initial.summary.variantCount, 36);
    assert.equal(initial.summary.coordinateCount, 742);
    assert.equal(new Set(initial.variants.map((variant) => variant.imagePath)).size, 33);
    assert.equal(initial.summary.savedVariantCount, 0);

    const first = initial.variants[0];
    const saved = await saveSampleCoordinateDraft(identity, payload(first));
    assert.equal(saved.draft.status, 'human_manual_draft');
    assert.equal(saved.draft.revision, 1);
    assert.equal(saved.draft.validation.issueCount, 0);

    await expectCode(
      () => saveSampleCoordinateDraft(identity, payload(first)),
      'SAMPLE_COORDINATE_REVISION_CONFLICT'
    );
    await expectCode(
      () => saveSampleCoordinateDraft(identity, payload(first, { baseContractSha256: '0'.repeat(64) })),
      'SAMPLE_COORDINATE_BASE_CHANGED'
    );
    await expectCode(
      () => saveSampleCoordinateDraft(identity, payload(first, { expectedRevision: 1, fields: first.fields.slice(1) })),
      'SAMPLE_COORDINATE_FIELDS_INCOMPLETE'
    );
    const outside = payload(first, { expectedRevision: 1 });
    outside.fields[0].x = Number(first.page.width) + 1;
    await expectCode(
      () => saveSampleCoordinateDraft(identity, outside),
      'SAMPLE_COORDINATE_OUT_OF_BOUNDS'
    );

    const overlapping = payload(first, { expectedRevision: 1 });
    overlapping.fields[1] = {
      ...overlapping.fields[1],
      x: overlapping.fields[0].x,
      y: overlapping.fields[0].y,
      w: overlapping.fields[0].w,
      h: overlapping.fields[0].h
    };
    const intermediate = await saveSampleCoordinateDraft(identity, overlapping);
    assert.equal(intermediate.draft.revision, 2);
    assert.equal(intermediate.draft.validation.issueCount > 0, true);
    assert.equal(intermediate.draft.validation.readyForTechnicalReview, false);

    const exported = await exportSampleCoordinateDrafts(identity);
    assert.equal(exported.document.status, 'human_manual_draft');
    assert.equal(exported.document.officialEvidence, false);
    assert.equal(exported.document.runtimePromotion, false);
    assert.equal(Object.hasOwn(exported.document, 'evidenceBundleSha256'), false);
    assert.equal(exported.document.summary.savedVariantCount, 1);
    assert.equal(exported.document.summary.readyForTechnicalReview, false);
    assert.match(exported.documentSha256, /^[a-f0-9]{64}$/);

    const storeWithDraft = await readStore();
    assert.equal(storeWithDraft.sampleCoordinateDrafts.length, 1);
    assert.equal(storeWithDraft.auditEvents.some((event) => event.action === 'sample_coordinate_draft.saved'), true);
    assert.equal(storeWithDraft.auditEvents.some((event) => event.action === 'sample_coordinate_draft.exported'), true);
    assert.equal((storeWithDraft.invoiceJobs || []).length, 0);
    assert.equal((storeWithDraft.executionPermits || []).length, 0);
    assert.equal((storeWithDraft.invoiceFiles || []).length, 0);

    await expectCode(
      () => deleteSampleCoordinateDraft(identity, {
        templateKey: first.templateKey,
        variantKey: first.variantKey,
        expectedRevision: 1
      }),
      'SAMPLE_COORDINATE_REVISION_CONFLICT'
    );
    await deleteSampleCoordinateDraft(identity, {
      templateKey: first.templateKey,
      variantKey: first.variantKey,
      expectedRevision: 2
    });
    const finalStore = await readStore();
    assert.equal(finalStore.sampleCoordinateDrafts.length, 0);
    assert.equal(finalStore.auditEvents.some((event) => event.action === 'sample_coordinate_draft.deleted'), true);
    console.log('sample coordinate draft tests passed');
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
