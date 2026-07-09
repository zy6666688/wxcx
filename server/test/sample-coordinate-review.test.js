'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  createCandidate,
  finalizeCandidate
} = require('../scripts/prepare-sample-coordinate-review');
const { collectCoordinateProvenanceStatus } = require('../src/sample-template-service');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sample-coordinate-review-'));
  try {
    const pngFile = path.join(root, 'official.png');
    const contractFile = path.join(root, 'field-contract.json');
    const annotationsFile = path.join(root, 'annotations.json');
    const outputDir = path.join(root, 'candidate-output');
    const evidenceRoot = path.join(root, 'evidence');
    const officialCoordinateRoot = path.join(evidenceRoot, 'official', 'coordinates', 'test');
    fs.mkdirSync(officialCoordinateRoot, { recursive: true });
    const finalFile = path.join(officialCoordinateRoot, 'official-coordinates.json');
    fs.writeFileSync(pngFile, Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XvZ9AAAAAElFTkSuQmCC',
      'base64'
    ));
    writeJson(contractFile, {
      schemaVersion: 1,
      capabilities: [{
        coverageKey: '数电票（普通）::normal',
        templateVariants: [{ templateKey: 'digital', variantKey: 'normal' }],
        pageSizeMm: { width: 20, height: 10 },
        fields: [
          { fieldPath: 'form.buyer.name', disposition: 'printed' },
          { fieldPath: 'businessData.memo', disposition: 'remark' },
          { fieldPath: 'businessData.workflowFlag', disposition: 'workflow_only' },
          { fieldPath: 'businessData.selector', disposition: 'variant_selector' }
        ]
      }]
    });
    writeJson(annotationsFile, {
      schemaVersion: 1,
      coverageKey: '数电票（普通）::normal',
      templateKey: 'digital',
      variantKey: 'normal',
      normalizedPngSha256: sha256File(pngFile),
      fieldCrosswalkSha256: sha256File(contractFile),
      pageSizeMm: { width: 20, height: 10 },
      annotator: 'Agent A',
      annotatorAgentTaskId: 'agent-task-a',
      annotatedAt: '2026-07-17T01:00:00.000Z',
      coordinates: [
        { fieldPath: 'form.buyer.name', pixelRect: { x: 0, y: 0, w: 1, h: 1 } },
        { fieldPath: 'form.remark', pixelRect: { x: 0, y: 0, w: 1, h: 1 } }
      ]
    });

    const candidateResult = await createCandidate({
      png: pngFile,
      contract: contractFile,
      annotations: annotationsFile,
      outputDir
    });
    assert.equal(candidateResult.ok, true);
    assert.equal(fs.existsSync(candidateResult.overlayFile), true);
    assert.equal(fs.readFileSync(candidateResult.overlayFile).subarray(1, 4).toString('ascii'), 'PNG');
    const candidate = JSON.parse(fs.readFileSync(candidateResult.candidateFile, 'utf8'));
    assert.equal(candidate.artifactKind, 'sample_evidence_candidate');
    assert.equal(candidate.status, 'unsigned');
    assert.equal(candidate.annotatorAgentTaskId, 'agent-task-a');
    assert.equal(candidate.annotatorRecordSha256, sha256File(annotationsFile));
    assert.equal(candidate.fieldCrosswalkSha256, sha256File(contractFile));
    assert.equal(Object.hasOwn(candidate, 'schemaVersion'), false);
    assert.equal(Object.hasOwn(candidate, 'evidenceBundleSha256'), false);
    assert.deepEqual(candidate.coordinates[0], {
      fieldPath: 'form.buyer.name',
      pixelRect: { x: 0, y: 0, w: 1, h: 1 },
      x: 0,
      y: 0,
      w: 20,
      h: 10
    });

    const missingTaskAnnotationsFile = path.join(root, 'missing-agent-task.json');
    const missingTaskAnnotations = JSON.parse(fs.readFileSync(annotationsFile, 'utf8'));
    delete missingTaskAnnotations.annotatorAgentTaskId;
    writeJson(missingTaskAnnotationsFile, missingTaskAnnotations);
    await assert.rejects(createCandidate({
      png: pngFile,
      contract: contractFile,
      annotations: missingTaskAnnotationsFile,
      outputDir: path.join(root, 'missing-agent-task-output')
    }), /annotatorAgentTaskId/);

    const officialAnnotationsFile = path.join(officialCoordinateRoot, 'agent-a-annotations.json');
    const officialOverlayFile = path.join(officialCoordinateRoot, 'agent-a-overlay.png');
    fs.copyFileSync(annotationsFile, officialAnnotationsFile);
    fs.copyFileSync(candidateResult.overlayFile, officialOverlayFile);
    const reviewFile = path.join(officialCoordinateRoot, 'agent-b-review.json');
    writeJson(reviewFile, {
      schemaVersion: 1,
      candidateSha256: sha256File(candidateResult.candidateFile),
      fieldCrosswalkSha256: sha256File(contractFile),
      reviewedBy: 'Agent B',
      reviewerAgentTaskId: 'agent-task-b',
      reviewedAt: '2026-07-17T02:00:00.000Z',
      decision: 'approved'
    });
    const finalized = finalizeCandidate({
      candidate: candidateResult.candidateFile,
      review: reviewFile,
      annotations: officialAnnotationsFile,
      overlay: officialOverlayFile,
      evidenceRoot,
      output: finalFile
    });
    assert.equal(finalized.ok, true);
    const official = JSON.parse(fs.readFileSync(finalFile, 'utf8'));
    assert.equal(official.status, 'agent_approved');
    assert.equal(official.measurementMethod, 'agent_visual_annotation');
    assert.equal(official.annotator, 'Agent A');
    assert.equal(official.annotatorAgentTaskId, 'agent-task-a');
    assert.equal(official.reviewedBy, 'Agent B');
    assert.equal(official.reviewerAgentTaskId, 'agent-task-b');
    assert.equal(official.generatedBy.kind, 'agent');
    assert.equal(official.generatedBy.candidateSha256, sha256File(candidateResult.candidateFile));
    assert.equal(official.generatedBy.annotatorRecordSha256, sha256File(officialAnnotationsFile));
    assert.equal(official.generatedBy.reviewSha256, sha256File(reviewFile));
    assert.equal(official.generatedBy.overlaySha256, sha256File(officialOverlayFile));
    assert.equal(official.generatedBy.fieldCrosswalkSha256, sha256File(contractFile));
    assert.equal(official.sourceRecords.annotator.file, 'official/coordinates/test/agent-a-annotations.json');
    assert.equal(official.sourceRecords.reviewer.file, 'official/coordinates/test/agent-b-review.json');
    assert.equal(official.sourceRecords.overlay.file, 'official/coordinates/test/agent-a-overlay.png');
    assert.equal(Object.hasOwn(official.generatedBy, 'signedApprovalSha256'), false);

    const provenance = collectCoordinateProvenanceStatus(official, {
      exists: true,
      sha256Matches: true,
      filePath: pngFile,
      actualSha256: sha256File(pngFile)
    }, {
      page: { width: 20, height: 10 }
    }, {
      fieldCrosswalkSha256: sha256File(contractFile)
    }, evidenceRoot);
    assert.equal(provenance.ok, true, JSON.stringify(provenance));
    const originalAnnotations = fs.readFileSync(officialAnnotationsFile);
    fs.appendFileSync(officialAnnotationsFile, Buffer.from(' '));
    const tamperedProvenance = collectCoordinateProvenanceStatus(official, {
      exists: true,
      sha256Matches: true,
      filePath: pngFile,
      actualSha256: sha256File(pngFile)
    }, {
      page: { width: 20, height: 10 }
    }, {
      fieldCrosswalkSha256: sha256File(contractFile)
    }, evidenceRoot);
    assert.equal(tamperedProvenance.ok, false);
    assert.ok(tamperedProvenance.errors.includes('COORDINATE_ANNOTATOR_SOURCE_RECORD_INVALID'));
    fs.writeFileSync(officialAnnotationsFile, originalAnnotations);

    const sameReviewerFile = path.join(officialCoordinateRoot, 'same-reviewer.json');
    writeJson(sameReviewerFile, {
      schemaVersion: 1,
      candidateSha256: sha256File(candidateResult.candidateFile),
      fieldCrosswalkSha256: sha256File(contractFile),
      reviewedBy: 'Agent A',
      reviewerAgentTaskId: 'agent-task-b',
      reviewedAt: '2026-07-17T02:00:00.000Z',
      decision: 'approved'
    });
    assert.throws(() => finalizeCandidate({
      candidate: candidateResult.candidateFile,
      review: sameReviewerFile,
      annotations: officialAnnotationsFile,
      overlay: officialOverlayFile,
      evidenceRoot,
      output: path.join(officialCoordinateRoot, 'same-reviewer-output.json')
    }), /标注人与复核人必须不同/);

    const sameAgentTaskFile = path.join(officialCoordinateRoot, 'same-agent-task.json');
    writeJson(sameAgentTaskFile, {
      ...JSON.parse(fs.readFileSync(reviewFile, 'utf8')),
      reviewerAgentTaskId: 'agent-task-a'
    });
    assert.throws(() => finalizeCandidate({
      candidate: candidateResult.candidateFile,
      review: sameAgentTaskFile,
      annotations: officialAnnotationsFile,
      overlay: officialOverlayFile,
      evidenceRoot,
      output: path.join(officialCoordinateRoot, 'same-agent-task-output.json')
    }), /标注与复核 Agent 任务必须不同/);

    const spoofedHumanFile = path.join(officialCoordinateRoot, 'spoofed-human-review.json');
    writeJson(spoofedHumanFile, {
      ...JSON.parse(fs.readFileSync(reviewFile, 'utf8')),
      generatedBy: { kind: 'human' }
    });
    assert.throws(() => finalizeCandidate({
      candidate: candidateResult.candidateFile,
      review: spoofedHumanFile,
      annotations: officialAnnotationsFile,
      overlay: officialOverlayFile,
      evidenceRoot,
      output: path.join(officialCoordinateRoot, 'spoofed-human-output.json')
    }), /不得覆盖 Agent 证据来源声明/);

    const changedCrosswalkFile = path.join(officialCoordinateRoot, 'changed-crosswalk-review.json');
    writeJson(changedCrosswalkFile, {
      ...JSON.parse(fs.readFileSync(reviewFile, 'utf8')),
      fieldCrosswalkSha256: 'c'.repeat(64)
    });
    assert.throws(() => finalizeCandidate({
      candidate: candidateResult.candidateFile,
      review: changedCrosswalkFile,
      annotations: officialAnnotationsFile,
      overlay: officialOverlayFile,
      evidenceRoot,
      output: path.join(officialCoordinateRoot, 'changed-crosswalk-output.json')
    }), /fieldCrosswalkSha256 与候选字段交叉表不一致/);

    const changedReviewFile = path.join(officialCoordinateRoot, 'changed-review.json');
    writeJson(changedReviewFile, {
      schemaVersion: 1,
      candidateSha256: 'b'.repeat(64),
      reviewedBy: '审核员 B',
      reviewedAt: '2026-07-17T02:00:00.000Z',
      decision: 'approved'
    });
    assert.throws(() => finalizeCandidate({
      candidate: candidateResult.candidateFile,
      review: changedReviewFile,
      annotations: officialAnnotationsFile,
      overlay: officialOverlayFile,
      evidenceRoot,
      output: path.join(officialCoordinateRoot, 'changed-output.json')
    }), /candidateSha256 与候选文件不一致/);

    const tamperedCandidateFile = path.join(root, 'tampered-candidate.json');
    const tamperedCandidate = JSON.parse(fs.readFileSync(candidateResult.candidateFile, 'utf8'));
    tamperedCandidate.coordinates[0].x = 1;
    writeJson(tamperedCandidateFile, tamperedCandidate);
    const tamperedReviewFile = path.join(officialCoordinateRoot, 'tampered-review.json');
    writeJson(tamperedReviewFile, {
      schemaVersion: 1,
      candidateSha256: sha256File(tamperedCandidateFile),
      fieldCrosswalkSha256: sha256File(contractFile),
      reviewedBy: 'Agent B',
      reviewerAgentTaskId: 'agent-task-b',
      reviewedAt: '2026-07-17T02:00:00.000Z',
      decision: 'approved'
    });
    assert.throws(() => finalizeCandidate({
      candidate: tamperedCandidateFile,
      review: tamperedReviewFile,
      annotations: officialAnnotationsFile,
      overlay: officialOverlayFile,
      evidenceRoot,
      output: path.join(officialCoordinateRoot, 'tampered-output.json')
    }), /候选坐标毫米换算不一致/);

    await assert.rejects(createCandidate({
      png: path.join(__dirname, 'sample-coordinate-review.test.js'),
      contract: contractFile,
      annotations: annotationsFile,
      outputDir: path.join(root, 'repo-path-output')
    }), /必须位于代码仓库外/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log('sample coordinate review test passed');
})().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
