const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const {
  attestationContentSha256,
  comparePngEvidence,
  collectAcceptanceFixtureStatus,
  collectCoordinateCompareStatus,
  collectOfficialCompareStatus,
  coordinatesIndexSha256,
  evidenceBundleSha256,
  expectedCapabilities,
  expectedTemplateVariants,
  resolveSampleTemplateRef
} = require('../src/sample-template-service');
const { listSampleTemplateReport } = require('../../utils/invoice-sample-template-config');
const { buildInvoiceSchema } = require('../../utils/invoice-schema');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

let crcTable;

function crc32(buffer) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let value = 0; value < 256; value += 1) {
      let crc = value;
      for (let bit = 0; bit < 8; bit += 1) {
        crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
      }
      crcTable[value] = crc >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const output = Buffer.alloc(data.length + 12);
  output.writeUInt32BE(data.length, 0);
  typeBuffer.copy(output, 4);
  data.copy(output, 8);
  output.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), data.length + 8);
  return output;
}

function writeRgbaPng(filePath, width, height, pixels, options = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = options.bitDepth || 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = options.interlace || 0;
  const scanlines = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    scanlines[row] = 0;
    pixels.copy(scanlines, row + 1, y * width * 4, (y + 1) * width * 4);
  }
  fs.writeFileSync(filePath, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(scanlines)),
    pngChunk('IEND', Buffer.alloc(0))
  ]));
}

function pixelDeclaration(localImage, renderedImage, diffRatio) {
  return {
    diffRatio,
    localImageSha256: sha256File(localImage),
    renderedImageSha256: sha256File(renderedImage)
  };
}

function invalidVariantEvidence(expected, overrides = {}) {
  const discriminator = {
    allOf: [
      { fieldPath: 'invoiceType', equals: expected.coverage.invoiceType },
      { fieldPath: 'businessScenario', equals: expected.coverage.businessScenario }
    ]
  };
  if (expected.variantKey === 'digital-toll-taxed') {
    discriminator.allOf.push({ fieldPath: 'businessData.tollTaxTreatment', equals: 'taxed' });
  } else if (expected.variantKey === 'digital-toll-non-taxed') {
    discriminator.allOf.push({ fieldPath: 'businessData.tollTaxTreatment', equals: 'non_taxed' });
  } else if (expected.variantKey === 'taxi-cn-32') {
    discriminator.allOf.push({ fieldPath: 'seller.regionKey', equals: 'CN-32' });
  }
  return {
    templateKey: expected.templateKey,
    variantKey: expected.variantKey,
    coverage: expected.coverage,
    regionKey: expected.template?.regionKey || '',
    selectionCondition: 'server-derived test condition',
    variantDiscriminator: discriminator,
    sourceAuthority: '国家税务总局',
    sourceUrl: 'https://www.chinatax.gov.cn/example',
    downloadedAt: '2026-07-15T00:00:00.000Z',
    officialFile: `official/invalid/${expected.templateKey}.pdf`,
    officialSha256: 'a'.repeat(64),
    renderedImage: `official/invalid/${expected.templateKey}.png`,
    renderedSha256: 'b'.repeat(64),
    coordinatesFile: `official/invalid/${expected.templateKey}.coordinates.json`,
    coordinatesSha256: 'c'.repeat(64),
    renderVerificationFile: `official/invalid/${expected.templateKey}.render-verification.json`,
    renderVerificationSha256: '9'.repeat(64),
    contractSha256: 'd'.repeat(64),
    renderProfile: {
      page: 1,
      dpi: 300,
      cropBox: { x: 0, y: 0, width: 100, height: 100 },
      outputSize: { width: 1, height: 1 },
      toolchain: { libreOfficeVersion: 'test', popplerVersion: 'test' }
    },
    pixelComparison: {
      diffRatio: 0.02,
      localImageSha256: 'e'.repeat(64),
      renderedImageSha256: 'f'.repeat(64)
    },
    ...overrides
  };
}

function writeManifestContractEvidence(root) {
  const contractRoot = path.join(root, 'official', 'contracts');
  fs.mkdirSync(contractRoot, { recursive: true });
  const fieldCrosswalkFile = path.join(contractRoot, 'field-crosswalk.json');
  const signedApprovalFile = path.join(contractRoot, 'signed-approval.pdf');
  const variants = expectedTemplateVariants();
  const capabilities = expectedCapabilities().map(({ coverageKey, coverage, templateVariants }) => {
    const runtimeVariants = variants.filter((variant) => variant.coverage.invoiceType === coverage.invoiceType
      && variant.coverage.businessScenario === coverage.businessScenario);
    const page = runtimeVariants[0].template.page;
    const schemaFields = buildInvoiceSchema(coverage).fields || [];
    const schemaByPath = new Map(schemaFields.map((field) => [field.fieldPath, field]));
    const visibleFields = new Map(runtimeVariants.flatMap((variant) => variant.template.fields || [])
      .map((field) => [field.fieldPath, field]));
    const fields = new Map();
    visibleFields.forEach((field, fieldPath) => {
      const schemaField = schemaByPath.get(fieldPath);
      fields.set(fieldPath, {
        fieldPath,
        officialTarget: field.label || schemaField?.label || fieldPath,
        requirement: schemaField?.requiredLevel === 'blocking' ? 'required' : 'conditional',
        disposition: fieldPath === 'form.remark' ? 'remark' : 'printed',
        coordinateFieldPath: fieldPath
      });
    });
    schemaFields.filter((field) => (
      field.requiredLevel === 'blocking'
      || ['workflow_only', 'variant_selector'].includes(field.sampleVisibility)
    )).forEach((field) => {
      const disposition = ['workflow_only', 'variant_selector'].includes(field.sampleVisibility)
        ? field.sampleVisibility
        : 'printed';
      const targets = runtimeVariants.map((variant) => (
        (variant.template.fieldAliases || {})[field.fieldPath] || field.fieldPath
      ));
      const coordinateFieldPath = targets.find((target) => visibleFields.has(target)) || '';
      fields.set(field.fieldPath, {
        fieldPath: field.fieldPath,
        officialTarget: field.label,
        requirement: field.sampleVisibility === 'variant_selector'
          ? 'required_for_variant'
          : (field.sampleVisibility === 'workflow_only' ? 'hidden' : 'required'),
        disposition,
        ...(['printed', 'remark'].includes(disposition) && coordinateFieldPath
          ? { coordinateFieldPath }
          : {})
      });
    });
    return {
      coverageKey,
      coverage,
      templateVariants,
      officialInvoiceType: coverage.invoiceType,
      sourcePage: 1,
      pageSizeMm: { width: page.width, height: page.height },
      applicableRegions: coverage.invoiceType === '出租车发票' ? ['CN-32'] : ['CN'],
      selectionCondition: templateVariants.length > 1
        ? 'businessData.tollTaxTreatment in [taxed,non_taxed]'
        : (coverage.invoiceType === '出租车发票' ? 'seller.regionKey == CN-32' : ''),
      forbiddenFieldPaths: [],
      scenarioFieldConclusion: 'ordinary_layout',
      fields: [...fields.values()]
    };
  });
  fs.writeFileSync(signedApprovalFile, '%PDF-1.4\n% signed test evidence\n');
  const signedApprovalSha256 = sha256File(signedApprovalFile);
  fs.writeFileSync(fieldCrosswalkFile, JSON.stringify({
    schemaVersion: 1,
    signedBy: '测试税务负责人',
    signedAt: '2026-07-15T00:00:00.000Z',
    capabilities
  }));
  return {
    capabilities: capabilities.map(({ coverageKey, coverage, templateVariants }) => ({
      coverageKey, coverage, templateVariants
    })),
    fieldCrosswalkFile: path.relative(root, fieldCrosswalkFile).replace(/\\/g, '/'),
    fieldCrosswalkSha256: sha256File(fieldCrosswalkFile),
    signedApprovalFile: path.relative(root, signedApprovalFile).replace(/\\/g, '/'),
    signedApprovalSha256
  };
}

function withBundleSha256(manifest) {
  const formal = { evidenceClass: 'official_signed', ...manifest };
  const attested = {
    ...formal,
    humanAttestation: {
      kind: 'tax_owner_hash_attestation',
      signedBy: '测试税务负责人',
      signedAt: '2026-07-15T00:00:00.000Z',
      attestedContentSha256: attestationContentSha256(formal),
      fieldCrosswalkSha256: formal.fieldCrosswalkSha256,
      coordinatesIndexSha256: coordinatesIndexSha256(formal),
      signedApprovalSha256: formal.signedApprovalSha256
    }
  };
  return { ...attested, evidenceBundleSha256: evidenceBundleSha256(attested) };
}

function assertActualPngComparison() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sample-pixel-compare-'));
  try {
    const localImage = path.join(root, 'local.png');
    const sameImage = path.join(root, 'same.png');
    const changedImage = path.join(root, 'changed.png');
    const subtleImage = path.join(root, 'subtle.png');
    const unsupportedImage = path.join(root, 'unsupported.png');
    const pixels = Buffer.alloc(10 * 10 * 4, 255);
    writeRgbaPng(localImage, 10, 10, pixels);
    writeRgbaPng(sameImage, 10, 10, pixels);

    const same = comparePngEvidence(
      localImage,
      sameImage,
      pixelDeclaration(localImage, sameImage, 0.99)
    );
    assert.equal(same.ok, true, JSON.stringify(same));
    assert.equal(same.diffRatio, 0);
    assert.equal(same.declaredDiffRatio, 0.99);

    const hashMismatch = comparePngEvidence(localImage, sameImage, {
      ...pixelDeclaration(localImage, sameImage, 0),
      localImageSha256: '0'.repeat(64)
    });
    assert.equal(hashMismatch.hashesMatch, false);
    assert.equal(hashMismatch.ok, false);

    const changedPixels = Buffer.from(pixels);
    changedPixels[0] = 0;
    changedPixels[4] = 0;
    writeRgbaPng(changedImage, 10, 10, changedPixels);
    const changed = comparePngEvidence(
      localImage,
      changedImage,
      pixelDeclaration(localImage, changedImage, 0)
    );
    assert.equal(changed.sameSize, true);
    assert.equal(changed.diffPixels, 2);
    assert.equal(changed.diffRatio, 0.02);
    assert.equal(changed.declaredDiffRatio, 0);
    assert.equal(changed.ok, false, '清单声明 diffRatio=0 不得绕过实际像素差');

    const subtlePixels = Buffer.from(pixels);
    subtlePixels[0] = 254;
    subtlePixels[4] = 254;
    writeRgbaPng(subtleImage, 10, 10, subtlePixels);
    const subtle = comparePngEvidence(
      localImage,
      subtleImage,
      pixelDeclaration(localImage, subtleImage, 0)
    );
    assert.equal(subtle.diffPixels, 2, '任一通道变化都必须计入像素差');
    assert.equal(subtle.diffRatio, 0.02);
    assert.equal(subtle.ok, false);

    writeRgbaPng(unsupportedImage, 10, 10, pixels, { bitDepth: 16 });
    const unsupported = comparePngEvidence(
      localImage,
      unsupportedImage,
      pixelDeclaration(localImage, unsupportedImage, 0)
    );
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.errorCode, 'PNG_BIT_DEPTH_UNSUPPORTED');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function comparePixels(leftPath, rightPath) {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    return await page.evaluate(async ({ leftUrl, rightUrl }) => {
      function loadImage(src) {
        return new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = reject;
          image.src = src;
        });
      }
      const [left, right] = await Promise.all([loadImage(leftUrl), loadImage(rightUrl)]);
      if (left.width !== right.width || left.height !== right.height) {
        return { sameSize: false, diffRatio: 1, width: left.width, height: left.height, otherWidth: right.width, otherHeight: right.height };
      }
      const canvas = document.createElement('canvas');
      canvas.width = left.width;
      canvas.height = left.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(left, 0, 0);
      const leftData = ctx.getImageData(0, 0, left.width, left.height).data;
      ctx.clearRect(0, 0, left.width, left.height);
      ctx.drawImage(right, 0, 0);
      const rightData = ctx.getImageData(0, 0, right.width, right.height).data;
      let diff = 0;
      let maxDelta = 0;
      for (let index = 0; index < leftData.length; index += 4) {
        const delta = Math.max(
          Math.abs(leftData[index] - rightData[index]),
          Math.abs(leftData[index + 1] - rightData[index + 1]),
          Math.abs(leftData[index + 2] - rightData[index + 2]),
          Math.abs(leftData[index + 3] - rightData[index + 3])
        );
        if (delta > 0) diff += 1;
        if (delta > maxDelta) maxDelta = delta;
      }
      return { sameSize: true, diffPixels: diff, totalPixels: left.width * left.height, diffRatio: diff / (left.width * left.height), maxDelta };
    }, {
      leftUrl: pathToFileURL(leftPath).href,
      rightUrl: pathToFileURL(rightPath).href
    });
  } finally {
    await browser.close();
  }
}

(async function run() {
  assertActualPngComparison();
  const capabilityContract = expectedCapabilities();
  assert.equal(capabilityContract.length, 35);
  assert.equal(expectedTemplateVariants().length, 36);
  assert.deepEqual(
    capabilityContract.find((item) => item.coverageKey === '数电票（通行费）::normal').templateVariants
      .map((item) => item.variantKey),
    ['digital-toll-taxed', 'digital-toll-non-taxed']
  );
  const status = collectOfficialCompareStatus();
  if (process.env.STRICT_OFFICIAL_TEMPLATE_CHECK === '1') {
    assert.equal(status.ok, true, JSON.stringify(status));
    const diff = await comparePixels(status.localImage, status.renderedImage);
    assert.equal(diff.sameSize, true, JSON.stringify(diff));
    assert.ok(diff.diffRatio <= 0.01, JSON.stringify(diff));
  } else {
    assert.ok(['not_configured', 'manifest_version_invalid', 'passed', 'different'].includes(status.status), status.status);
    assert.equal(status.localCoordinateCoverage.length, 36);
    assert.equal(status.geometryComplete, status.missingLocalCoordinateCoverage.length === 0);
    assert.equal(status.legacyUnverifiedCoordinateCount
      + status.candidateCoordinateCount
      + status.generatedVisualApprovedCoordinateCount
      + status.agentApprovedCoordinateCount, status.expectedVisibleCoordinateCount);
    assert.equal(status.variantBackgroundIssues.length, status.variantBackgroundAssets.issueCount);
    assert.equal(status.variantBackgroundAssets.approvedCount + status.variantBackgroundAssets.issueCount,
      status.variantBackgroundAssets.expectedCount);
    if (status.ok) {
      assert.equal(status.agentApprovedCoordinateCount, status.expectedVisibleCoordinateCount);
      assert.equal(status.variantBackgroundAssets.issueCount, 0);
      assert.equal(status.officialAttestationPassed, true);
    }
    assert.equal(status.missingLocalCoordinateCoverage.some((item) => (
      item.coverage.businessScenario === 'tax_service'
    )), false);
    const evidenceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'official-sample-manifest-'));
    const externalManifest = path.join(evidenceRoot, 'manifest.json');
    const contractEvidence = writeManifestContractEvidence(evidenceRoot);
    fs.writeFileSync(externalManifest, JSON.stringify({
      schemaVersion: 2,
      evidenceClass: 'official_signed',
      sourceId: 'external-production-evidence',
      capabilities: [],
      templates: []
    }));
    process.env.OFFICIAL_SAMPLE_MANIFEST_FILE = externalManifest;
    const external = collectOfficialCompareStatus();
    assert.equal(external.sourceId, 'external-production-evidence');
    assert.equal(external.ok, false);
    assert.equal(external.missingTemplateKeys.length, 9);
    assert.equal(external.expectedVariants.length, 36);
    assert.equal(external.missingVariantKeys.length, 36);
    assert.equal(external.missingCoverageKeys.length, 35);
    assert.deepEqual(external.missingLocalCoordinateCoverage, status.missingLocalCoordinateCoverage);
    assert.equal(external.missingLocalCoordinateCoverage.some((item) => (
      item.coverage.businessScenario === 'tax_service'
    )), false);
    assert.ok(external.localBackgroundIssues.length > 0);
    const expectedVariantAssetCount = new Set(expectedTemplateVariants().map((variant) => (
      variant.template.imagePath
    ))).size;
    assert.equal(external.variantBackgroundIssues.length, expectedVariantAssetCount);
    assert.equal(external.variantBackgroundAssets.expectedCount, expectedVariantAssetCount);
    assert.equal(external.variantBackgroundAssets.approvedCount, 0);
    assert.equal(external.officialAttestationPassed, false);

    const acceptanceFile = path.join(evidenceRoot, 'acceptance.json');
    const emptyFixtureVariant = external.expectedVariants[0];
    fs.writeFileSync(acceptanceFile, JSON.stringify({
      fixtures: [{
        templateKey: emptyFixtureVariant.templateKey,
        variantKey: emptyFixtureVariant.variantKey,
        invoiceType: emptyFixtureVariant.coverage.invoiceType,
        businessScenario: emptyFixtureVariant.coverage.businessScenario,
        values: {}
      }]
    }));
    fs.writeFileSync(externalManifest, JSON.stringify(withBundleSha256({
      schemaVersion: 2,
      sourceId: 'invalid-evidence-cases',
      ...contractEvidence,
      acceptanceFixtures: JSON.parse(fs.readFileSync(acceptanceFile, 'utf8')).fixtures,
      templates: external.expectedVariants.map((item) => invalidVariantEvidence(item))
    })));
    const invalidEvidence = collectOfficialCompareStatus();
    assert.equal(invalidEvidence.ok, false);
    assert.equal(invalidEvidence.templates.length, 36);
    assert.equal(invalidEvidence.missingVariantKeys.length, 0);
    assert.equal(invalidEvidence.missingCoverageKeys.length, 0);
    assert.ok(invalidEvidence.acceptanceFixtures.emptyFields.length > 0);
    assert.ok(invalidEvidence.templates.every((item) => item.errors.includes('OFFICIAL_FILE_HASH_INVALID')));
    assert.ok(invalidEvidence.templates.every((item) => item.source.downloadMetadataOk === false));
    assert.ok(invalidEvidence.templates.some((item) => item.errors.includes('OFFICIAL_SOURCE_CONTRACT_MISMATCH')));
    assert.ok(invalidEvidence.templates.every((item) => item.errors.includes('RENDER_VERIFICATION_INVALID')));
    assert.ok(invalidEvidence.templates.every((item) => item.errors.includes('COORDINATES_COMPARE_FAILED')));
    assert.ok(invalidEvidence.templates.every((item) => item.errors.includes('COORDINATE_PROVENANCE_INVALID')));
    assert.ok(invalidEvidence.templates.every((item) => item.errors.includes('PIXEL_COMPARE_FAILED')));
    assert.ok(invalidEvidence.templates.every((item) => item.errors.includes('LOCAL_TEMPLATE_HASH_INVALID')));
    assert.ok(invalidEvidence.templates.every((item) => item.errors.includes('LOCAL_TEMPLATE_GENERATED_VISUAL')),
      '生成底图即使被写入 official_signed 清单，也不能成为正式官方证据');
    assert.equal(invalidEvidence.agentApprovedCoordinateCount, 0);
    assert.equal(invalidEvidence.officialAttestationPassed, true);
    assert.equal(
      invalidEvidence.templates.find((item) => item.variantKey === 'digital-toll-taxed').requiredSourcePath,
      '/c5194922/content.html'
    );
    assert.equal(
      invalidEvidence.templates.find((item) => item.variantKey === 'used-vehicle-uniform').requiredSourcePath,
      '/n810341/n810765/n812188/n812920/c1199919/content.html'
    );
    assert.equal(invalidEvidence.manifestEvidence.capabilities.ok, true);
    assert.equal(invalidEvidence.manifestEvidence.fieldCrosswalk.ok, true);
    assert.equal(invalidEvidence.manifestEvidence.bundleSha256Matches, true);
    assert.equal(invalidEvidence.manifestEvidence.humanAttestation.ok, true);
    const attestedManifest = JSON.parse(fs.readFileSync(externalManifest, 'utf8'));
    assert.equal(
      attestationContentSha256(attestedManifest),
      attestationContentSha256({
        ...attestedManifest,
        signedApprovalFile: 'official/contracts/replaced.pdf',
        signedApprovalSha256: '0'.repeat(64)
      }),
      '签字 PDF 后置生成不得形成内容哈希循环'
    );
    const tamperedAttestation = {
      ...attestedManifest,
      humanAttestation: {
        ...attestedManifest.humanAttestation,
        attestedContentSha256: '0'.repeat(64)
      }
    };
    delete tamperedAttestation.evidenceBundleSha256;
    tamperedAttestation.evidenceBundleSha256 = evidenceBundleSha256(tamperedAttestation);
    fs.writeFileSync(externalManifest, JSON.stringify(tamperedAttestation));
    assert.equal(collectOfficialCompareStatus().manifestEvidence.humanAttestation.ok, false);
    fs.writeFileSync(externalManifest, JSON.stringify(attestedManifest));
    assert.equal(
      resolveSampleTemplateRef({ invoiceType: '数电票（普通）', businessScenario: 'normal' }).evidenceBundleSha256,
      '',
      '仅自洽哈希但未通过官方对照的 manifest 不得绑定到样票快照'
    );

    const signedApprovalPath = path.join(evidenceRoot, contractEvidence.signedApprovalFile);
    const originalApproval = fs.readFileSync(signedApprovalPath);
    const originalCrosswalk = JSON.parse(fs.readFileSync(path.join(evidenceRoot, contractEvidence.fieldCrosswalkFile), 'utf8'));
    fs.writeFileSync(signedApprovalPath, 'not a pdf');
    const nonPdfApprovalSha256 = sha256File(signedApprovalPath);
    fs.writeFileSync(path.join(evidenceRoot, contractEvidence.fieldCrosswalkFile), JSON.stringify({
      ...originalCrosswalk,
      signedApprovalSha256: nonPdfApprovalSha256
    }));
    fs.writeFileSync(externalManifest, JSON.stringify(withBundleSha256({
      schemaVersion: 2,
      sourceId: 'non-pdf-approval',
      ...contractEvidence,
      signedApprovalSha256: nonPdfApprovalSha256,
      fieldCrosswalkSha256: sha256File(path.join(evidenceRoot, contractEvidence.fieldCrosswalkFile)),
      acceptanceFixtures: JSON.parse(fs.readFileSync(acceptanceFile, 'utf8')).fixtures,
      templates: external.expectedVariants.map((item) => invalidVariantEvidence(item))
    })));
    assert.equal(collectOfficialCompareStatus().manifestEvidence.signedApprovalIsPdf, false);
    fs.writeFileSync(signedApprovalPath, originalApproval);
    fs.writeFileSync(path.join(evidenceRoot, contractEvidence.fieldCrosswalkFile), JSON.stringify(originalCrosswalk));

    const { evidenceBundleSha256: ignoredBundle, humanAttestation: ignoredAttestation, ...manifestContract } = attestedManifest;
    const writeCrosswalkCase = (crosswalk) => {
      fs.writeFileSync(path.join(evidenceRoot, contractEvidence.fieldCrosswalkFile), JSON.stringify(crosswalk));
      fs.writeFileSync(externalManifest, JSON.stringify(withBundleSha256({
        ...manifestContract,
        fieldCrosswalkSha256: sha256File(path.join(evidenceRoot, contractEvidence.fieldCrosswalkFile))
      })));
      return collectOfficialCompareStatus().manifestEvidence.fieldCrosswalk;
    };
    const missingVisibleCrosswalk = JSON.parse(JSON.stringify(originalCrosswalk));
    const visibleCapability = missingVisibleCrosswalk.capabilities.find((capability) => (
      capability.coverageKey === '数电票（普通）::normal'
    ));
    visibleCapability.fields = visibleCapability.fields.filter((field) => field.fieldPath !== 'form.invoiceName');
    assert.ok(writeCrosswalkCase(missingVisibleCrosswalk).fieldErrors.some((error) => (
      error.code === 'VISIBLE_FIELD_MAPPING_MISSING' && error.fieldPath === 'form.invoiceName'
    )));

    const invalidWorkflowCrosswalk = JSON.parse(JSON.stringify(originalCrosswalk));
    const tollCapability = invalidWorkflowCrosswalk.capabilities.find((capability) => (
      capability.coverageKey === '数电票（通行费）::normal'
    ));
    tollCapability.fields.find((field) => field.fieldPath === 'form.special.tollEntry').requirement = 'required';
    assert.ok(writeCrosswalkCase(invalidWorkflowCrosswalk).fieldErrors.some((error) => (
      error.code === 'WORKFLOW_ONLY_CONCLUSION_INVALID' && error.fieldPath === 'form.special.tollEntry'
    )));
    fs.writeFileSync(path.join(evidenceRoot, contractEvidence.fieldCrosswalkFile), JSON.stringify(originalCrosswalk));
    fs.writeFileSync(externalManifest, JSON.stringify(attestedManifest));

    const validCrosswalk = fs.readFileSync(path.join(evidenceRoot, contractEvidence.fieldCrosswalkFile));
    fs.writeFileSync(path.join(evidenceRoot, contractEvidence.fieldCrosswalkFile), '{}');
    const emptyCrosswalkManifest = withBundleSha256({
      ...JSON.parse(fs.readFileSync(externalManifest, 'utf8')),
      evidenceBundleSha256: undefined,
      fieldCrosswalkSha256: sha256File(path.join(evidenceRoot, contractEvidence.fieldCrosswalkFile))
    });
    fs.writeFileSync(externalManifest, JSON.stringify(emptyCrosswalkManifest));
    assert.equal(collectOfficialCompareStatus().manifestEvidence.fieldCrosswalk.ok, false);
    fs.writeFileSync(path.join(evidenceRoot, contractEvidence.fieldCrosswalkFile), validCrosswalk);

    const firstFixture = external.expectedVariants[0];
    fs.writeFileSync(acceptanceFile, JSON.stringify({
      fixtures: [
        { ...firstFixture, invoiceType: firstFixture.coverage.invoiceType, businessScenario: firstFixture.coverage.businessScenario, values: {} },
        { ...firstFixture, invoiceType: firstFixture.coverage.invoiceType, businessScenario: firstFixture.coverage.businessScenario, values: {} },
        { templateKey: 'missing', variantKey: 'missing', invoiceType: '不存在票种', businessScenario: 'normal', values: {} },
        { templateKey: 'missing-key', invoiceType: '数电票（普通）', businessScenario: 'normal', values: {} }
      ]
    }));
    const duplicateFixtures = collectAcceptanceFixtureStatus({
      acceptanceFixtures: JSON.parse(fs.readFileSync(acceptanceFile, 'utf8')).fixtures
    }, evidenceRoot);
    assert.equal(duplicateFixtures.expectedCount, 36);
    assert.deepEqual(duplicateFixtures.duplicateKeys, [`${firstFixture.templateKey}::${firstFixture.variantKey}`]);
    assert.deepEqual(duplicateFixtures.unexpected, ['missing::missing']);
    assert.equal(duplicateFixtures.invalidKeyCount, 1);
    assert.equal(duplicateFixtures.ok, false);
    const runtimeCoverageMismatch = collectAcceptanceFixtureStatus({
      acceptanceFixtures: [{
        ...firstFixture,
        coverage: firstFixture.coverage,
        invoiceType: '错误票种',
        businessScenario: firstFixture.coverage.businessScenario,
        values: {}
      }]
    }, evidenceRoot);
    assert.deepEqual(runtimeCoverageMismatch.coverageMismatches, [
      `${firstFixture.templateKey}::${firstFixture.variantKey}`
    ]);

    const expectedWithTemplates = expectedTemplateVariants();
    const firstExpected = expectedWithTemplates[0];
    const coordinateItems = firstExpected.template.fields.map((field) => ({
      fieldPath: field.fieldPath,
      x: field.x,
      y: field.y,
      w: field.w,
      h: field.h
    }));
    coordinateItems[1].x = null;
    coordinateItems[2].x = firstExpected.template.page.width;
    coordinateItems.push({ ...coordinateItems[0] });
    const duplicateCoordinateFile = path.join(evidenceRoot, 'official', 'coordinates', 'duplicate-coordinates.json');
    fs.mkdirSync(path.dirname(duplicateCoordinateFile), { recursive: true });
    fs.writeFileSync(duplicateCoordinateFile, JSON.stringify({
      schemaVersion: 1,
      coordinateUnit: 'mm',
      status: 'agent_approved',
      measurementMethod: 'agent_visual_annotation',
      generatedBy: {
        kind: 'human',
        candidateSha256: '1'.repeat(64),
        reviewSha256: '2'.repeat(64),
        fieldCrosswalkSha256: contractEvidence.fieldCrosswalkSha256
      },
      annotator: 'same-agent',
      reviewedBy: 'same-agent',
      annotatorAgentTaskId: 'agent-task-same',
      reviewerAgentTaskId: 'agent-task-same',
      annotatedAt: '2026-07-15T00:00:00.000Z',
      reviewedAt: '2026-07-15T01:00:00.000Z',
      normalizedPngSha256: '3'.repeat(64),
      pageSizeMm: firstExpected.template.page,
      coordinates: coordinateItems
    }));
    const duplicateCoordinateTemplates = external.expectedVariants.map((item) => invalidVariantEvidence(item));
    duplicateCoordinateTemplates[0].coordinatesFile = 'official/coordinates/duplicate-coordinates.json';
    duplicateCoordinateTemplates[0].coordinatesSha256 = sha256File(duplicateCoordinateFile);
    fs.writeFileSync(externalManifest, JSON.stringify({
      schemaVersion: 2,
      evidenceClass: 'official_signed',
      sourceId: 'duplicate-coordinate',
      ...contractEvidence,
      templates: duplicateCoordinateTemplates
    }));
    const duplicateCoordinate = collectOfficialCompareStatus();
    assert.deepEqual(duplicateCoordinate.templates[0].coordinateCompare.duplicateKeys, [coordinateItems[0].fieldPath]);
    assert.ok(duplicateCoordinate.templates[0].coordinateCompare.errors.some((item) => (
      item.code === 'COORDINATE_FIELD_DUPLICATE'
    )));
    assert.ok(duplicateCoordinate.templates[0].coordinateCompare.errors.some((item) => (
      item.code === 'COORDINATE_BENCHMARK_INVALID'
    )));
    assert.ok(duplicateCoordinate.templates[0].coordinateCompare.errors.some((item) => (
      item.code === 'COORDINATE_BENCHMARK_OUT_OF_BOUNDS'
    )));
    assert.ok(duplicateCoordinate.templates[0].coordinateProvenance.errors.includes(
      'COORDINATE_GENERATOR_KIND_INVALID'
    ));
    assert.ok(duplicateCoordinate.templates[0].coordinateProvenance.errors.includes(
      'COORDINATE_INDEPENDENT_REVIEW_REQUIRED'
    ));
    assert.ok(duplicateCoordinate.templates[0].coordinateProvenance.errors.includes(
      'COORDINATE_INDEPENDENT_REVIEWER_IDENTITY_REQUIRED'
    ));
    assert.equal(duplicateCoordinate.templates[0].ok, false);

    const missingVariantTemplates = external.expectedVariants
      .slice(0, -1)
      .map((item) => invalidVariantEvidence(item));
    fs.writeFileSync(externalManifest, JSON.stringify({
      schemaVersion: 2,
      evidenceClass: 'official_signed',
      sourceId: 'missing-variant',
      ...contractEvidence,
      templates: missingVariantTemplates
    }));
    const missingVariant = collectOfficialCompareStatus();
    assert.equal(missingVariant.missingVariantKeys.length, 1);
    assert.equal(missingVariant.missingCoverageKeys.length, 0);

    const badCoverageTemplates = external.expectedVariants.map((item) => invalidVariantEvidence(item));
    badCoverageTemplates[0].coverage = { invoiceType: '不存在票种', businessScenario: 'normal' };
    fs.writeFileSync(externalManifest, JSON.stringify({
      schemaVersion: 2,
      evidenceClass: 'official_signed',
      sourceId: 'bad-coverage',
      ...contractEvidence,
      templates: badCoverageTemplates
    }));
    const badCoverage = collectOfficialCompareStatus();
    assert.deepEqual(badCoverage.templateCoverageMismatches, [
      `${badCoverage.expectedVariants[0].templateKey}::${badCoverage.expectedVariants[0].variantKey}`
    ]);

    const badRenderTemplates = external.expectedVariants.map((item) => invalidVariantEvidence(item));
    badRenderTemplates[0].renderProfile = {
      page: 0,
      dpi: 0,
      cropBox: { x: -1, y: 0, width: 0, height: 100 },
      outputSize: { width: 0, height: 0 }
    };
    fs.writeFileSync(externalManifest, JSON.stringify({
      schemaVersion: 2,
      evidenceClass: 'official_signed',
      sourceId: 'bad-render-profile',
      ...contractEvidence,
      templates: badRenderTemplates
    }));
    const badRender = collectOfficialCompareStatus();
    assert.ok(badRender.templates[0].errors.includes('RENDER_PROFILE_INVALID'));
    assert.deepEqual(badRender.templates[0].renderProfile.errors, [
      'RENDER_PAGE_INVALID',
      'RENDER_DPI_INVALID',
      'RENDER_CROP_BOX_INVALID',
      'RENDER_OUTPUT_SIZE_INVALID',
      'LIBREOFFICE_VERSION_REQUIRED',
      'POPPLER_VERSION_REQUIRED'
    ]);

    const digital = listSampleTemplateReport().find((item) => item.key === 'digital');
    const benchmarks = digital.fields.map((field) => ({
      templateKey: 'digital',
      fieldPath: field.fieldPath,
      x: field.x,
      y: field.y,
      w: field.w,
      h: field.h
    }));
    const exactCoordinates = collectCoordinateCompareStatus({
      invoiceTypes: ['digital'],
      coordinateBenchmarks: benchmarks
    });
    assert.equal(exactCoordinates.ok, true, JSON.stringify(exactCoordinates));
    benchmarks[0].x += 0.51;
    const overTolerance = collectCoordinateCompareStatus({
      invoiceTypes: ['digital'],
      coordinateBenchmarks: benchmarks
    });
    assert.equal(overTolerance.ok, false);
    assert.ok(overTolerance.errors.some((item) => item.code === 'COORDINATE_TOLERANCE_EXCEEDED'));

    const packedManifest = path.join(evidenceRoot, 'packed-manifest.json');
    const packResult = spawnSync(process.execPath, [
      path.join(__dirname, '..', 'scripts', 'pack-sample-evidence.js'),
      `--manifest=${externalManifest}`,
      `--output=${packedManifest}`
    ], { encoding: 'utf8' });
    assert.notEqual(packResult.status, 0);
    assert.equal(fs.existsSync(packedManifest), false);

    delete process.env.OFFICIAL_SAMPLE_MANIFEST_FILE;
    const previousNodeEnv = process.env.NODE_ENV;
    const previousProductMode = process.env.PRODUCT_MODE;
    const previousBundleAnchor = process.env.OFFICIAL_SAMPLE_BUNDLE_SHA256;
    process.env.NODE_ENV = 'production';
    process.env.PRODUCT_MODE = 'sample_only';
    const productionWithoutManifest = collectOfficialCompareStatus();
    assert.equal(productionWithoutManifest.status, 'not_configured');
    assert.match(productionWithoutManifest.message, /禁止回退测试清单/);
    const trustAnchorManifest = withBundleSha256(JSON.parse(fs.readFileSync(externalManifest, 'utf8')));
    fs.writeFileSync(externalManifest, JSON.stringify(trustAnchorManifest));
    process.env.OFFICIAL_SAMPLE_MANIFEST_FILE = externalManifest;
    delete process.env.OFFICIAL_SAMPLE_BUNDLE_SHA256;
    assert.equal(collectOfficialCompareStatus().manifestEvidence.externalTrustAnchorMatches, false);
    const packagingValidation = collectOfficialCompareStatus({
      manifestPath: externalManifest,
      skipExternalTrustAnchorForPackaging: true
    });
    assert.equal(packagingValidation.manifestEvidence.externalTrustAnchorRequired, false);
    assert.equal(packagingValidation.manifestEvidence.externalTrustAnchorMatches, true);
    process.env.OFFICIAL_SAMPLE_BUNDLE_SHA256 = 'f'.repeat(64);
    assert.equal(collectOfficialCompareStatus().manifestEvidence.externalTrustAnchorMatches, false);
    process.env.OFFICIAL_SAMPLE_BUNDLE_SHA256 = trustAnchorManifest.evidenceBundleSha256;
    assert.equal(collectOfficialCompareStatus().manifestEvidence.externalTrustAnchorMatches, true);
    fs.writeFileSync(externalManifest, JSON.stringify({ schemaVersion: 1, templates: [] }));
    assert.equal(collectOfficialCompareStatus().status, 'manifest_version_invalid');
    delete process.env.OFFICIAL_SAMPLE_MANIFEST_FILE;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousProductMode === undefined) delete process.env.PRODUCT_MODE;
    else process.env.PRODUCT_MODE = previousProductMode;
    if (previousBundleAnchor === undefined) delete process.env.OFFICIAL_SAMPLE_BUNDLE_SHA256;
    else process.env.OFFICIAL_SAMPLE_BUNDLE_SHA256 = previousBundleAnchor;
    fs.rmSync(evidenceRoot, { recursive: true, force: true });
  }

  console.log('sample template official compare test passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
