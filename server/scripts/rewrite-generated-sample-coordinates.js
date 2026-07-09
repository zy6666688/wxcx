'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { chromium } = require('playwright');
const { expectedTemplateVariants, expectedCapabilities } = require('../src/sample-template-service');
const {
  CONTRACT_VERSION,
  REVIEW_STATUS
} = require('../../utils/generated-sample-coordinate-contract');

const repositoryRoot = path.resolve(__dirname, '..', '..');
const researchRoot = path.join(repositoryRoot, 'server', 'research');
const outputRoot = path.join(researchRoot, 'generated-coordinate-review', '2026-07-21-v4');
const runtimeAssetRoot = path.join(repositoryRoot, 'server', 'public');
const contractFile = path.join(repositoryRoot, 'utils', 'generated-sample-coordinate-contract.js');

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function sha256(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function sha256File(filePath) {
  return sha256(fs.readFileSync(filePath));
}

function pngSize(filePath) {
  const input = fs.readFileSync(filePath);
  if (input.length < 24 || input.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error(`not a PNG: ${filePath}`);
  }
  return { width: input.readUInt32BE(16), height: input.readUInt32BE(20) };
}

function round(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function safeSlug(input = '') {
  return String(input).replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-');
}

function coverageKey(input = {}) {
  return `${String(input.invoiceType || '').trim()}::${String(input.businessScenario || 'normal').trim() || 'normal'}`;
}

function dataUrl(filePath) {
  return `data:image/png;base64,${fs.readFileSync(filePath).toString('base64')}`;
}

function runtimeImageFile(imagePath = '') {
  const target = path.resolve(runtimeAssetRoot, String(imagePath).replace(/^[/\\]+/, ''));
  if (!inside(runtimeAssetRoot, target) || !fs.existsSync(target)) {
    throw new Error(`runtime image missing or outside public root: ${imagePath}`);
  }
  return target;
}

function coordinateRecord(variant, field, index, imageFile, size) {
  const page = variant.template.page;
  if (field.coordinateSource !== REVIEW_STATUS || field.coordinateReviewStatus !== REVIEW_STATUS) {
    throw new Error(`old coordinate survived: ${variant.variantKey}:${field.fieldPath}:${field.coordinateSource}`);
  }
  return {
    id: `F${String(index + 1).padStart(3, '0')}`,
    fieldPath: field.fieldPath,
    label: field.label || field.fieldPath,
    coordinateUnit: 'mm',
    millimeterRect: { x: field.x, y: field.y, w: field.w, h: field.h },
    pixelRect: {
      x: round(field.x / page.width * size.width),
      y: round(field.y / page.height * size.height),
      w: round(field.w / page.width * size.width),
      h: round(field.h / page.height * size.height)
    },
    coordinateProfile: field.coordinateProfile,
    coordinateContractVersion: field.coordinateContractVersion,
    source: REVIEW_STATUS,
    runtimeImageSha256: sha256File(imageFile)
  };
}

async function renderOverlay(page, record, imageFile, outputFile, size) {
  const boxes = record.coordinates.map((item) => {
    const box = item.pixelRect;
    return `<i style="left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px"><b>${item.id}</b></i>`;
  }).join('');
  await page.setViewportSize(size);
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    *{box-sizing:border-box}html,body{margin:0;background:#fff}.sheet{position:relative;width:${size.width}px;height:${size.height}px;overflow:hidden}
    img{position:absolute;inset:0;width:100%;height:100%;display:block}i{position:absolute;border:2px solid #ef4444;background:#ef444422}
    b{position:absolute;left:0;top:0;background:#991b1b;color:#fff;font:700 11px/15px sans-serif;padding:0 2px}
  </style><div class="sheet"><img src="${dataUrl(imageFile)}">${boxes}</div>`, { waitUntil: 'load' });
  await page.screenshot({ path: outputFile, type: 'png' });
}

function fieldCrosswalk(variants) {
  const byCapability = new Map();
  expectedCapabilities().forEach((capability) => byCapability.set(capability.coverageKey, {
    coverageKey: capability.coverageKey,
    coverage: capability.coverage,
    templateVariants: []
  }));
  variants.forEach((variant) => {
    const variantCoverageKey = coverageKey(variant.coverage);
    const item = byCapability.get(variantCoverageKey);
    if (!item) throw new Error(`coverage missing: ${variantCoverageKey}`);
    item.templateVariants.push({
      templateKey: variant.templateKey,
      variantKey: variant.variantKey,
      runtimeImage: variant.template.imagePath,
      fieldPaths: variant.template.fields.map((field) => field.fieldPath)
    });
  });
  return {
    schemaVersion: 1,
    artifactKind: 'generated_visual_field_crosswalk',
    evidenceClass: 'visual_only',
    officialEvidence: false,
    coordinateContractVersion: CONTRACT_VERSION,
    capabilityCount: byCapability.size,
    templateVariantCount: variants.length,
    capabilities: [...byCapability.values()]
  };
}

async function main() {
  if (!inside(researchRoot, outputRoot)) throw new Error('review output must stay inside server/research');
  if (fs.existsSync(outputRoot)) fs.rmSync(outputRoot, { recursive: true, force: true });
  fs.mkdirSync(path.join(outputRoot, 'coordinates'), { recursive: true });
  fs.mkdirSync(path.join(outputRoot, 'overlays'), { recursive: true });

  const variants = expectedTemplateVariants();
  if (variants.length !== 36) throw new Error(`expected 36 variants, got ${variants.length}`);
  const total = variants.reduce((sum, variant) => sum + variant.template.fields.length, 0);
  if (total !== 742) throw new Error(`expected 742 current runtime fields, got ${total}`);

  const crosswalk = fieldCrosswalk(variants);
  const crosswalkFile = path.join(outputRoot, 'field-crosswalk.visual.json');
  fs.writeFileSync(crosswalkFile, `${JSON.stringify(crosswalk, null, 2)}\n`);
  const fieldCrosswalkSha256 = sha256File(crosswalkFile);
  const browser = await chromium.launch({ headless: true });
  const records = [];
  try {
    const page = await browser.newPage();
    for (const [variantIndex, variant] of variants.entries()) {
      const imageFile = runtimeImageFile(variant.template.imagePath);
      const size = pngSize(imageFile);
      const coordinates = variant.template.fields.map((field, index) => (
        coordinateRecord(variant, field, index, imageFile, size)
      ));
      const slug = `${String(variantIndex + 1).padStart(2, '0')}-${safeSlug(variant.templateKey)}--${safeSlug(variant.variantKey)}`;
      const coordinateFile = path.join(outputRoot, 'coordinates', `${slug}.json`);
      const overlayFile = path.join(outputRoot, 'overlays', `${slug}.png`);
      const record = {
        schemaVersion: 1,
        artifactKind: 'generated_sample_coordinate_annotation',
        evidenceClass: 'visual_only',
        officialEvidence: false,
        status: 'agent_a_annotated',
        measurementMethod: 'agent_visual_annotation_against_generated_background',
        generatedBy: { kind: 'agent' },
        annotator: 'Codex Root Agent',
        annotatorAgentTaskId: '/root:generated-coordinate-v4',
        coordinateContractVersion: CONTRACT_VERSION,
        fieldCrosswalkSha256,
        coverageKey: coverageKey(variant.coverage),
        coverage: variant.coverage,
        templateKey: variant.templateKey,
        variantKey: variant.variantKey,
        pageSizeMm: variant.template.page,
        runtimeImage: variant.template.imagePath,
        runtimeImageSha256: sha256File(imageFile),
        pixelSize: size,
        coordinateCount: coordinates.length,
        coordinates
      };
      fs.writeFileSync(coordinateFile, `${JSON.stringify(record, null, 2)}\n`);
      await renderOverlay(page, record, imageFile, overlayFile, size);
      records.push({
        coverageKey: coverageKey(variant.coverage),
        templateKey: variant.templateKey,
        variantKey: variant.variantKey,
        runtimeImage: variant.template.imagePath,
        runtimeImageSha256: record.runtimeImageSha256,
        coordinateFile: path.relative(outputRoot, coordinateFile).replace(/\\/g, '/'),
        coordinateSha256: sha256File(coordinateFile),
        overlayFile: path.relative(outputRoot, overlayFile).replace(/\\/g, '/'),
        overlaySha256: sha256File(overlayFile),
        coordinateCount: coordinates.length
      });
    }
  } finally {
    await browser.close();
  }

  const coordinateCount = records.reduce((sum, item) => sum + item.coordinateCount, 0);
  const index = {
    schemaVersion: 1,
    artifactKind: 'generated_sample_coordinate_review_index',
    evidenceClass: 'visual_only',
    officialEvidence: false,
    status: 'agent_a_annotated_pending_independent_review',
    warning: 'Generated UAT visual coordinates only; not tax authority 1:1 evidence.',
    coordinateContractVersion: CONTRACT_VERSION,
    coordinateContractFile: 'utils/generated-sample-coordinate-contract.js',
    coordinateContractSha256: sha256File(contractFile),
    fieldCrosswalkFile: 'field-crosswalk.visual.json',
    fieldCrosswalkSha256,
    capabilityCount: 35,
    templateVariantCount: records.length,
    coordinateCount,
    legacyCoordinateReferenceCount: 0,
    oldCandidateReferenceCount: 0,
    failedOverlayReferenceCount: 0,
    annotator: 'Codex Root Agent',
    annotatorAgentTaskId: '/root:generated-coordinate-v4',
    reviewer: '',
    reviewerAgentTaskId: '',
    records
  };
  if (records.length !== 36 || coordinateCount !== 742) throw new Error('review index is incomplete');
  fs.writeFileSync(path.join(outputRoot, 'coordinate-index.json'), `${JSON.stringify(index, null, 2)}\n`);
  console.log(JSON.stringify({
    ok: true,
    outputRoot,
    capabilityCount: 35,
    templateVariantCount: records.length,
    coordinateCount,
    coordinateContractVersion: CONTRACT_VERSION,
    coordinateIndexSha256: sha256File(path.join(outputRoot, 'coordinate-index.json'))
  }, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}

module.exports = { fieldCrosswalk, pngSize, runtimeImageFile };
