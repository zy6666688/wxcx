const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  collectSampleTemplateStatus,
  expectedTemplateVariants,
  templateContractSha256
} = require('../src/sample-template-service');

const status = collectSampleTemplateStatus();
assert.equal(status.ok, status.internalOk && status.officialCompare.ok);
assert.equal(status.templates.length, 9);
assert.equal(status.templates.every((template) => (
  template.backgroundOk === !status.localBackgroundIssues.some((issue) => issue.templateKey === template.key)
)), true);
assert.ok(status.templates.every((template) => template.imagePath.includes('/generated/')));
assert.ok(status.templates.every((template) => template.runtimeBackgroundOk === true));
assert.ok(status.templates.every((template) => template.officialBackgroundOk === false));
assert.equal(status.internalOk, true);
assert.equal(status.ok, false, '生成底图可运行，但不得让正式 official_signed 门禁通过');
assert.ok(status.types.some((type) => type.invoiceType === '火车票' && type.templateKey === 'rail'));
assert.ok(status.types.every((type) => type.unalignedFields.length === 0));
assert.equal(status.localCoordinateCoverage.length, 36);
assert.equal(status.missingLocalCoordinateCoverage.length, 0);
assert.equal(status.geometryComplete, true);
assert.equal(status.variantBackgroundIssues.length, status.variantBackgroundAssets.issueCount);
assert.equal(new Set(status.variantBackgroundIssues.map((item) => item.imagePath)).size,
  status.variantBackgroundAssets.issueCount);
assert.equal(status.variantBackgroundAssets.expectedCount,
  new Set(expectedTemplateVariants().map((variant) => variant.template.imagePath)).size);
assert.equal(status.variantBackgroundAssets.approvedCount + status.variantBackgroundAssets.issueCount,
  status.variantBackgroundAssets.expectedCount);
assert.equal(status.variantRuntimeAssets.expectedCount, 33);
assert.equal(status.variantRuntimeAssets.availableCount, 33);
assert.equal(status.variantRuntimeAssets.missingCount, 0);
assert.equal(status.legacyUnverifiedCoordinateCount
  + status.candidateCoordinateCount
  + status.generatedVisualApprovedCoordinateCount
  + status.agentApprovedCoordinateCount, status.expectedVisibleCoordinateCount);
if (status.officialCompare.ok) {
  assert.equal(status.variantBackgroundAssets.issueCount, 0);
  assert.equal(status.agentApprovedCoordinateCount, status.expectedVisibleCoordinateCount);
  assert.equal(status.officialAttestationPassed, true);
}
const candidateFields = expectedTemplateVariants().flatMap((variant) => variant.template.fields)
  .filter((field) => ['agent_candidate', 'agent_reviewed_candidate'].includes(field.coordinateReviewStatus));
const generatedVisualFields = expectedTemplateVariants().flatMap((variant) => variant.template.fields)
  .filter((field) => field.coordinateReviewStatus === 'generated_visual_agent_approved');
assert.ok(candidateFields.every((field) => (
  field.coordinateUnit === 'mm' && field.coordinateSource === field.coordinateReviewStatus
)));
const overlappingFields = [];
expectedTemplateVariants().forEach((variant) => {
  const fields = variant.template.fields || [];
  for (let leftIndex = 0; leftIndex < fields.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < fields.length; rightIndex += 1) {
      const left = fields[leftIndex];
      const right = fields[rightIndex];
      const overlapWidth = Math.max(0, Math.min(left.x + left.w, right.x + right.w) - Math.max(left.x, right.x));
      const overlapHeight = Math.max(0, Math.min(left.y + left.h, right.y + right.h) - Math.max(left.y, right.y));
      if (overlapWidth * overlapHeight > 0.000001) {
        overlappingFields.push(`${variant.variantKey}:${left.fieldPath}|${right.fieldPath}`);
      }
    }
  }
});
assert.deepEqual(overlappingFields, [], '运行模板字段框不得互相遮挡');
assert.equal(candidateFields.length, 0);
assert.equal(status.legacyUnverifiedCoordinateCount, 0);
assert.equal(status.candidateCoordinateCount, 0);
assert.equal(generatedVisualFields.length, status.expectedVisibleCoordinateCount);
assert.equal(status.generatedVisualApprovedCoordinateCount, generatedVisualFields.length);
assert.ok(status.candidateCoordinateCount + status.generatedVisualApprovedCoordinateCount
  + status.agentApprovedCoordinateCount >= candidateFields.length,
  '运行模板手写候选或批准状态不得绕过外部正式证据');
assert.equal(status.missingLocalCoordinateCoverage.some((item) => (
  item.coverage.businessScenario === 'tax_service'
)), false, '涉税服务字段应确定性嵌入备注坐标');
assert.equal(status.missingLocalCoordinateCoverage.some((item) => item.templateKey === 'special'), false);
assert.ok(status.officialCompare);
assert.ok(['not_configured', 'manifest_version_invalid', 'passed', 'different'].includes(status.officialCompare.status));

const contractRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sample-contract-image-'));
try {
  fs.mkdirSync(path.join(contractRoot, 'assets'));
  const imagePath = path.join(contractRoot, 'assets', 'template.png');
  const template = {
    key: 'test',
    coordinateUnit: 'mm',
    page: { width: 210, height: 105, unit: 'mm' },
    imagePath: '/assets/template.png',
    fields: []
  };
  fs.writeFileSync(imagePath, Buffer.from('first image content'));
  const firstHash = templateContractSha256(template, { assetRoot: contractRoot });
  fs.writeFileSync(imagePath, Buffer.from('second image content'));
  const secondHash = templateContractSha256(template, { assetRoot: contractRoot });
  assert.notEqual(firstHash, secondHash, '同路径底图内容变化必须使样票合同哈希失效');
  fs.rmSync(imagePath);
  const missingHash = templateContractSha256(template, { assetRoot: contractRoot });
  assert.equal(missingHash, templateContractSha256(template, { assetRoot: contractRoot }));
  assert.notEqual(secondHash, missingHash);
} finally {
  fs.rmSync(contractRoot, { recursive: true, force: true });
}

console.log('sample template service test passed');
