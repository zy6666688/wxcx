const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { isDeepStrictEqual } = require('node:util');
const { getAllTypes } = require('../../utils/invoice-types-config');
const { BUSINESS_SCENARIOS } = require('../../utils/business-scenario-config');
const {
  buildInvoiceSchema,
  isInvoiceSchemaFieldPath,
  isTemplateOnlyFieldPath,
  readInvoiceSchemaValue
} = require('../../utils/invoice-schema');
const {
  getSampleTemplate,
  listSampleTemplateReport,
  listSampleTemplateIssues
} = require('../../utils/invoice-sample-template-config');

const projectRoot = path.resolve(__dirname, '..', '..');
const assetRoot = path.join(projectRoot, 'server', 'public');
const officialRoot = path.join(projectRoot, 'server', 'test', 'fixtures', 'official-templates');
const defaultManifestPath = path.join(officialRoot, 'manifest.json');
const localDigitalTemplatePath = path.join(assetRoot, 'assets', 'invoice-samples', 'generated', 'digital-normal.png');
const OFFICIAL_MANIFEST_VERSION = 2;
const OFFICIAL_EVIDENCE_CLASS = 'official_signed';
const EXPECTED_CAPABILITY_COUNT = 35;
const EXPECTED_TEMPLATE_VARIANT_COUNT = 36;
const PIXEL_DIFF_THRESHOLD = 0.01;
const PIXEL_CHANNEL_DELTA_THRESHOLD = 0;
const MAX_PNG_PIXELS = 100_000_000;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_CHANNELS = new Map([[0, 1], [2, 3], [3, 1], [4, 2], [6, 4]]);

let crc32Table;
let evidenceBundleValidationCache;

function pngError(code, message) {
  return Object.assign(new Error(message), { code });
}

function getCrc32Table() {
  if (crc32Table) return crc32Table;
  crc32Table = new Uint32Array(256);
  for (let value = 0; value < 256; value += 1) {
    let crc = value;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
    }
    crc32Table[value] = crc >>> 0;
  }
  return crc32Table;
}

function crc32(buffer) {
  const table = getCrc32Table();
  let crc = 0xffffffff;
  for (const byte of buffer) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function paethPredictor(left, up, upperLeft) {
  const prediction = left + up - upperLeft;
  const leftDistance = Math.abs(prediction - left);
  const upDistance = Math.abs(prediction - up);
  const upperLeftDistance = Math.abs(prediction - upperLeft);
  if (leftDistance <= upDistance && leftDistance <= upperLeftDistance) return left;
  return upDistance <= upperLeftDistance ? up : upperLeft;
}

function decodePng(filePath) {
  const input = fs.readFileSync(filePath);
  if (input.length < 33 || !input.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw pngError('PNG_SIGNATURE_INVALID', '文件不是有效 PNG');
  }

  let offset = PNG_SIGNATURE.length;
  let chunkIndex = 0;
  let header = null;
  let palette = null;
  let transparency = null;
  let sawEnd = false;
  const imageData = [];
  while (offset + 12 <= input.length) {
    const length = input.readUInt32BE(offset);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const chunkEnd = dataEnd + 4;
    if (dataEnd < dataStart || chunkEnd > input.length) {
      throw pngError('PNG_CHUNK_TRUNCATED', 'PNG 数据块不完整');
    }
    const type = input.toString('ascii', offset + 4, offset + 8);
    const expectedCrc = input.readUInt32BE(dataEnd);
    const actualCrc = crc32(input.subarray(offset + 4, dataEnd));
    if (actualCrc !== expectedCrc) throw pngError('PNG_CRC_INVALID', `PNG ${type} 数据块校验失败`);
    const data = input.subarray(dataStart, dataEnd);

    if (chunkIndex === 0 && type !== 'IHDR') throw pngError('PNG_IHDR_MISSING', 'PNG 首个数据块不是 IHDR');
    if (type === 'IHDR') {
      if (chunkIndex !== 0 || length !== 13 || header) throw pngError('PNG_IHDR_INVALID', 'PNG IHDR 数据块无效');
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12]
      };
    } else if (type === 'PLTE') {
      palette = Buffer.from(data);
    } else if (type === 'tRNS') {
      transparency = Buffer.from(data);
    } else if (type === 'IDAT') {
      imageData.push(Buffer.from(data));
    } else if (type === 'IEND') {
      if (length !== 0) throw pngError('PNG_IEND_INVALID', 'PNG IEND 数据块无效');
      sawEnd = true;
      offset = chunkEnd;
      break;
    } else if (/^[A-Z]/.test(type)) {
      throw pngError('PNG_CRITICAL_CHUNK_UNSUPPORTED', `不支持 PNG 关键数据块 ${type}`);
    }

    offset = chunkEnd;
    chunkIndex += 1;
  }

  if (!header || !sawEnd || offset !== input.length || imageData.length === 0) {
    throw pngError('PNG_STRUCTURE_INVALID', 'PNG 结构不完整或包含尾随数据');
  }
  if (!header.width || !header.height || header.width * header.height > MAX_PNG_PIXELS) {
    throw pngError('PNG_DIMENSIONS_UNSUPPORTED', 'PNG 尺寸无效或超过校验上限');
  }
  if (header.bitDepth !== 8) throw pngError('PNG_BIT_DEPTH_UNSUPPORTED', '仅支持 8-bit PNG');
  if (!PNG_CHANNELS.has(header.colorType)) {
    throw pngError('PNG_COLOR_TYPE_UNSUPPORTED', `不支持 PNG 颜色类型 ${header.colorType}`);
  }
  if (header.compression !== 0 || header.filter !== 0 || header.interlace !== 0) {
    throw pngError('PNG_ENCODING_UNSUPPORTED', '仅支持标准压缩、标准过滤且非交错 PNG');
  }
  if (header.colorType === 3 && (!palette || palette.length === 0 || palette.length % 3 !== 0 || palette.length > 768)) {
    throw pngError('PNG_PALETTE_INVALID', '索引 PNG 缺少有效调色板');
  }

  const bytesPerPixel = PNG_CHANNELS.get(header.colorType);
  const stride = header.width * bytesPerPixel;
  const expectedInflatedLength = header.height * (stride + 1);
  let inflated;
  try {
    inflated = zlib.inflateSync(Buffer.concat(imageData), { maxOutputLength: expectedInflatedLength });
  } catch (error) {
    throw pngError('PNG_DEFLATE_INVALID', `PNG 像素数据解压失败：${error.message}`);
  }
  if (inflated.length !== expectedInflatedLength) {
    throw pngError('PNG_SCANLINE_LENGTH_INVALID', 'PNG 解压后的扫描线长度不匹配');
  }

  const decoded = Buffer.alloc(stride * header.height);
  let sourceOffset = 0;
  for (let y = 0; y < header.height; y += 1) {
    const filterType = inflated[sourceOffset];
    sourceOffset += 1;
    if (filterType > 4) throw pngError('PNG_FILTER_UNSUPPORTED', `不支持 PNG 过滤器 ${filterType}`);
    const rowOffset = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const raw = inflated[sourceOffset];
      sourceOffset += 1;
      const left = x >= bytesPerPixel ? decoded[rowOffset + x - bytesPerPixel] : 0;
      const up = y > 0 ? decoded[rowOffset - stride + x] : 0;
      const upperLeft = y > 0 && x >= bytesPerPixel
        ? decoded[rowOffset - stride + x - bytesPerPixel]
        : 0;
      let predictor = 0;
      if (filterType === 1) predictor = left;
      if (filterType === 2) predictor = up;
      if (filterType === 3) predictor = Math.floor((left + up) / 2);
      if (filterType === 4) predictor = paethPredictor(left, up, upperLeft);
      decoded[rowOffset + x] = (raw + predictor) & 0xff;
    }
  }

  const rgba = Buffer.alloc(header.width * header.height * 4);
  for (let pixel = 0; pixel < header.width * header.height; pixel += 1) {
    const source = pixel * bytesPerPixel;
    const target = pixel * 4;
    if (header.colorType === 0) {
      const gray = decoded[source];
      rgba[target] = gray;
      rgba[target + 1] = gray;
      rgba[target + 2] = gray;
      rgba[target + 3] = transparency && transparency.length === 2 && transparency.readUInt16BE(0) === gray ? 0 : 255;
    } else if (header.colorType === 2) {
      rgba[target] = decoded[source];
      rgba[target + 1] = decoded[source + 1];
      rgba[target + 2] = decoded[source + 2];
      const transparent = transparency && transparency.length === 6
        && transparency.readUInt16BE(0) === rgba[target]
        && transparency.readUInt16BE(2) === rgba[target + 1]
        && transparency.readUInt16BE(4) === rgba[target + 2];
      rgba[target + 3] = transparent ? 0 : 255;
    } else if (header.colorType === 3) {
      const paletteIndex = decoded[source];
      const paletteOffset = paletteIndex * 3;
      if (paletteOffset + 2 >= palette.length) throw pngError('PNG_PALETTE_INDEX_INVALID', 'PNG 像素引用了不存在的调色板颜色');
      rgba[target] = palette[paletteOffset];
      rgba[target + 1] = palette[paletteOffset + 1];
      rgba[target + 2] = palette[paletteOffset + 2];
      rgba[target + 3] = transparency && paletteIndex < transparency.length ? transparency[paletteIndex] : 255;
    } else if (header.colorType === 4) {
      rgba[target] = decoded[source];
      rgba[target + 1] = decoded[source];
      rgba[target + 2] = decoded[source];
      rgba[target + 3] = decoded[source + 1];
    } else {
      rgba[target] = decoded[source];
      rgba[target + 1] = decoded[source + 1];
      rgba[target + 2] = decoded[source + 2];
      rgba[target + 3] = decoded[source + 3];
    }
  }

  return { ...header, rgba };
}

function comparePngPixels(leftPath, rightPath) {
  const left = decodePng(leftPath);
  const right = decodePng(rightPath);
  if (left.width !== right.width || left.height !== right.height) {
    return {
      sameSize: false,
      width: left.width,
      height: left.height,
      otherWidth: right.width,
      otherHeight: right.height,
      diffPixels: null,
      totalPixels: null,
      diffRatio: 1,
      maxDelta: null
    };
  }
  let diffPixels = 0;
  let maxDelta = 0;
  for (let offset = 0; offset < left.rgba.length; offset += 4) {
    const delta = Math.max(
      Math.abs(left.rgba[offset] - right.rgba[offset]),
      Math.abs(left.rgba[offset + 1] - right.rgba[offset + 1]),
      Math.abs(left.rgba[offset + 2] - right.rgba[offset + 2]),
      Math.abs(left.rgba[offset + 3] - right.rgba[offset + 3])
    );
    if (delta > PIXEL_CHANNEL_DELTA_THRESHOLD) diffPixels += 1;
    if (delta > maxDelta) maxDelta = delta;
  }
  const totalPixels = left.width * left.height;
  return {
    sameSize: true,
    width: left.width,
    height: left.height,
    otherWidth: right.width,
    otherHeight: right.height,
    diffPixels,
    totalPixels,
    diffRatio: diffPixels / totalPixels,
    maxDelta
  };
}

function comparePngEvidence(localImage, renderedImage, declaration = {}) {
  const declaredDiffRatio = Number(declaration.diffRatio);
  const result = {
    threshold: PIXEL_DIFF_THRESHOLD,
    channelDeltaThreshold: PIXEL_CHANNEL_DELTA_THRESHOLD,
    declaredDiffRatio: Number.isFinite(declaredDiffRatio) ? declaredDiffRatio : null,
    diffRatio: null,
    diffPixels: null,
    totalPixels: null,
    maxDelta: null,
    sameSize: false,
    hashesMatch: false,
    errorCode: '',
    errorMessage: '',
    ok: false
  };
  try {
    const localImageSha256 = sha256File(localImage);
    const renderedImageSha256 = sha256File(renderedImage);
    result.hashesMatch = validSha256(declaration.localImageSha256)
      && validSha256(declaration.renderedImageSha256)
      && declaration.localImageSha256 === localImageSha256
      && declaration.renderedImageSha256 === renderedImageSha256;
    const comparison = comparePngPixels(localImage, renderedImage);
    Object.assign(result, comparison);
    result.ok = result.hashesMatch
      && comparison.sameSize
      && comparison.diffRatio <= PIXEL_DIFF_THRESHOLD;
  } catch (error) {
    result.errorCode = error.code || 'PNG_COMPARE_FAILED';
    result.errorMessage = error.message;
  }
  return result;
}

function assetExists(imagePath) {
  const relative = String(imagePath || '').replace(/^\//, '');
  return fs.existsSync(path.join(assetRoot, relative));
}

function readJsonIfExists(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    return null;
  }
}

function resolveFixturePath(input, root = officialRoot) {
  if (!input) return '';
  return path.isAbsolute(input) ? input : path.join(root, input);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function sha256Value(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function evidenceBundleSha256(manifest = {}) {
  const value = { ...manifest };
  delete value.evidenceBundleSha256;
  return sha256Value(value);
}

function coordinatesIndexSha256(manifest = {}) {
  return sha256Value((Array.isArray(manifest.templates) ? manifest.templates : [])
    .map((entry) => ({
      templateKey: String(entry.templateKey || ''),
      variantKey: String(entry.variantKey || ''),
      coordinatesFile: String(entry.coordinatesFile || ''),
      coordinatesSha256: String(entry.coordinatesSha256 || '')
    }))
    .sort((left, right) => `${left.templateKey}::${left.variantKey}`
      .localeCompare(`${right.templateKey}::${right.variantKey}`)));
}

function attestationContentSha256(manifest = {}) {
  const value = { ...manifest };
  delete value.evidenceBundleSha256;
  delete value.humanAttestation;
  delete value.signedApprovalFile;
  delete value.signedApprovalSha256;
  return sha256Value(value);
}

function isProductionSampleOnly() {
  return ['production', 'staging'].includes(String(process.env.NODE_ENV || '').trim())
    && String(process.env.PRODUCT_MODE || '').trim() === 'sample_only';
}

function isCandidateEvidenceManifest(manifest = {}) {
  return String(manifest.artifactKind || '') === 'sample_evidence_candidate'
    || Object.hasOwn(manifest, 'candidateVersion')
    || String(manifest.status || '') === 'unsigned';
}

function officialEvidenceReference(input) {
  const value = String(input || '').trim();
  if (!value
    || value.includes('\\')
    || path.isAbsolute(value)
    || path.win32.isAbsolute(value)
    || path.posix.isAbsolute(value)) return '';
  const normalized = path.posix.normalize(value);
  const segments = value.split('/');
  if (normalized !== value
    || !value.startsWith('official/')
    || segments.length < 2
    || segments.some((segment) => !segment || segment === '.' || segment === '..')
    || segments.some((segment) => segment.toLowerCase().includes('candidate'))) return '';
  return value;
}

function resolveOfficialEvidenceFile(root, input) {
  const reference = officialEvidenceReference(input);
  if (!reference) return '';
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, ...reference.split('/'));
  if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${path.sep}`)) return '';
  if (!fs.existsSync(resolved)) return resolved;
  try {
    const realRoot = fs.realpathSync.native(resolvedRoot);
    const realFile = fs.realpathSync.native(resolved);
    if (realFile !== realRoot && !realFile.startsWith(`${realRoot}${path.sep}`)) return '';
    return realFile;
  } catch (error) {
    return '';
  }
}

function safeEvidencePath(root, input) {
  if (!input || path.isAbsolute(input)) return '';
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, input);
  return resolved === resolvedRoot || resolved.startsWith(`${resolvedRoot}${path.sep}`) ? resolved : '';
}

function validSha256(value) {
  return /^[a-f0-9]{64}$/i.test(String(value || ''));
}

function fileEvidence(root, relativePath, expectedSha256) {
  const filePath = resolveOfficialEvidenceFile(root, relativePath);
  const exists = Boolean(filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile());
  const actualSha256 = exists ? sha256File(filePath) : '';
  return {
    filePath,
    referenceAccepted: Boolean(filePath),
    exists,
    expectedSha256: String(expectedSha256 || ''),
    actualSha256,
    sha256Matches: exists && validSha256(expectedSha256) && actualSha256 === expectedSha256
  };
}

function localTemplateImageContract(template = {}, root = assetRoot) {
  const relativePath = String(template.imagePath || '').replace(/^[\\/]+/, '');
  const filePath = safeEvidencePath(root, relativePath);
  const exists = Boolean(filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile());
  return {
    exists,
    sha256: exists ? sha256File(filePath) : '',
    missingKey: exists ? '' : `missing:${String(template.imagePath || '')}`
  };
}

function templateContract(template = {}, options = {}) {
  return {
    key: template.key,
    coordinateUnit: template.coordinateUnit,
    page: template.page,
    imagePath: template.imagePath,
    partyRoleMode: template.partyRoleMode || 'standard_sale',
    usedVehicleTradeMode: template.usedVehicleTradeMode || '',
    imageFile: localTemplateImageContract(template, options.assetRoot || assetRoot),
    fieldAliases: Object.fromEntries(Object.entries(template.fieldAliases || {}).sort(([left], [right]) => (
      left.localeCompare(right)
    ))),
    fixedValues: Object.fromEntries(Object.entries(template.fixedValues || {}).sort(([left], [right]) => (
      left.localeCompare(right)
    ))),
    valueSources: Object.fromEntries(Object.entries(template.valueSources || {}).sort(([left], [right]) => (
      left.localeCompare(right)
    ))),
    projectionRules: (template.projectionRules || []).map((rule) => ({
      ...rule,
      acceptedCurrentValues: [...(rule.acceptedCurrentValues || [])]
    })),
    remarkMetadata: template.remarkMetadata || null,
    fields: (template.fields || []).map(({ fieldPath, label, coordinateSource, coordinateReviewStatus, x, y, w, h, align, inputType, editable }) => ({
      fieldPath,
      label,
      coordinateSource: coordinateSource || '',
      coordinateReviewStatus: coordinateReviewStatus || '',
      x,
      y,
      w,
      h,
      align: align || '',
      inputType: inputType || 'text',
      editable: editable === true
    }))
  };
}

function templateContractSha256(template, options = {}) {
  return sha256Value(templateContract(template, options));
}

function currentEvidenceBundleSha256() {
  const configuredManifestPath = String(process.env.OFFICIAL_SAMPLE_MANIFEST_FILE || '').trim();
  const productionSampleOnly = isProductionSampleOnly();
  if (productionSampleOnly && !configuredManifestPath) return '';
  const manifestPath = path.resolve(configuredManifestPath || defaultManifestPath);
  const manifest = readJsonIfExists(manifestPath);
  if (!manifest
    || Number(manifest.schemaVersion) !== OFFICIAL_MANIFEST_VERSION
    || manifest.evidenceClass !== OFFICIAL_EVIDENCE_CLASS
    || isCandidateEvidenceManifest(manifest)) return '';
  const declared = String(manifest.evidenceBundleSha256 || '');
  const computed = evidenceBundleSha256(manifest);
  if (!validSha256(declared) || declared !== computed) return '';
  const externalTrustAnchor = String(process.env.OFFICIAL_SAMPLE_BUNDLE_SHA256 || '').trim();
  if (productionSampleOnly && (!validSha256(externalTrustAnchor) || externalTrustAnchor !== computed)) return '';

  // 生产证据挂载为镜像内只读文件。缓存仅按清单内容寻址，避免每张样票重复解码
  // 36 张 PNG；开发/测试环境不缓存，便于负向测试即时发现文件变更。
  const cacheKey = `${manifestPath}:${sha256File(manifestPath)}:${externalTrustAnchor}`;
  let officialCompare;
  if (productionSampleOnly && evidenceBundleValidationCache?.key === cacheKey) {
    officialCompare = evidenceBundleValidationCache.status;
  } else {
    officialCompare = collectOfficialCompareStatus({ manifestPath });
    if (productionSampleOnly) evidenceBundleValidationCache = { key: cacheKey, status: officialCompare };
  }
  return officialCompare.ok ? declared : '';
}

function resolveSampleTemplateRef(input = {}) {
  const template = getSampleTemplate(input);
  return {
    templateKey: template.key,
    variantKey: template.variantKey,
    regionKey: template.regionKey || '',
    contractSha256: templateContractSha256(template),
    evidenceBundleSha256: currentEvidenceBundleSha256()
  };
}

function expectedTemplateReports() {
  const expectedKeys = new Set(getAllTypes().map((type) => type.group));
  return listSampleTemplateReport().filter((template) => expectedKeys.has(template.key));
}

function readPngSize(filePath) {
  const buffer = fs.readFileSync(filePath);
  if (buffer.length < 24 || buffer.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function coordinateBenchmarks(manifest = {}) {
  const external = process.env.OFFICIAL_SAMPLE_COORDINATES_FILE;
  if (!external) return Array.isArray(manifest.coordinateBenchmarks) ? manifest.coordinateBenchmarks : [];
  const value = readJsonIfExists(path.resolve(external));
  return Array.isArray(value) ? value : (value && value.coordinateBenchmarks) || [];
}

function collectCoordinateCompareStatus(manifest = {}) {
  const benchmarks = coordinateBenchmarks(manifest);
  const templateKeys = Array.from(new Set((manifest.invoiceTypes || ['digital'])
    .map((invoiceType) => getSampleTemplate({ layoutTemplate: invoiceType, invoiceType }).key)));
  const templates = new Map(listSampleTemplateReport()
    .filter((template) => templateKeys.includes(template.key))
    .map((template) => [template.key, template]));
  const expected = [];
  templates.forEach((template) => {
    (template.fields || []).forEach((field) => expected.push(`${template.key}:${field.fieldPath}`));
  });
  const supplied = new Map(benchmarks.map((item) => [`${item.templateKey}:${item.fieldPath}`, item]));
  const missing = expected.filter((key) => !supplied.has(key));
  const errors = [];
  let maxErrorMm = 0;
  benchmarks.forEach((benchmark) => {
    const template = templates.get(benchmark.templateKey);
    const actual = template && (template.fields || []).find((field) => field.fieldPath === benchmark.fieldPath);
    if (!actual) {
      errors.push({ key: `${benchmark.templateKey}:${benchmark.fieldPath}`, code: 'COORDINATE_TARGET_MISSING' });
      return;
    }
    for (const key of ['x', 'y', 'w', 'h']) {
      const expectedValue = Number(benchmark[key]);
      if (!Number.isFinite(expectedValue)) {
        errors.push({ key: `${benchmark.templateKey}:${benchmark.fieldPath}.${key}`, code: 'COORDINATE_BENCHMARK_INVALID' });
        continue;
      }
      const errorMm = Math.abs(Number(actual[key]) - expectedValue);
      maxErrorMm = Math.max(maxErrorMm, errorMm);
      if (errorMm > 0.5) errors.push({
        key: `${benchmark.templateKey}:${benchmark.fieldPath}.${key}`,
        code: 'COORDINATE_TOLERANCE_EXCEEDED',
        actual: actual[key],
        expected: expectedValue,
        errorMm
      });
    }
  });
  return {
    ok: expected.length > 0 && missing.length === 0 && errors.length === 0 && maxErrorMm <= 0.5,
    coordinateUnit: 'mm',
    toleranceMm: 0.5,
    expectedCount: expected.length,
    benchmarkCount: benchmarks.length,
    maxErrorMm,
    missing,
    errors
  };
}

function compareTemplateCoordinates(template, input) {
  const benchmarks = Array.isArray(input) ? input.filter((item) => (
    !item.templateKey || item.templateKey === template.key
  )) : [];
  const expected = (template.fields || []).map((field) => field.fieldPath);
  const suppliedKeys = benchmarks.map((item) => String(item.fieldPath || '').trim());
  const duplicateKeys = Array.from(new Set(suppliedKeys.filter((key, index) => (
    key && suppliedKeys.indexOf(key) !== index
  ))));
  const supplied = new Map(benchmarks.map((item) => [item.fieldPath, item]));
  const missing = expected.filter((fieldPath) => !supplied.has(fieldPath));
  const errors = [];
  suppliedKeys.filter((key) => !key).forEach(() => errors.push({
    fieldPath: '',
    code: 'COORDINATE_FIELD_PATH_INVALID'
  }));
  duplicateKeys.forEach((fieldPath) => errors.push({
    fieldPath,
    code: 'COORDINATE_FIELD_DUPLICATE'
  }));
  let maxErrorMm = 0;
  benchmarks.forEach((benchmark) => {
    const actual = (template.fields || []).find((field) => field.fieldPath === benchmark.fieldPath);
    if (!actual) {
      errors.push({ fieldPath: benchmark.fieldPath, code: 'COORDINATE_TARGET_MISSING' });
      return;
    }
    if (!validLocalCoordinate(actual, template.page)) {
      errors.push({ fieldPath: benchmark.fieldPath, code: 'RUNTIME_COORDINATE_OUT_OF_BOUNDS' });
    }
    if (!validLocalCoordinate(benchmark, template.page)) {
      errors.push({ fieldPath: benchmark.fieldPath, code: 'COORDINATE_BENCHMARK_OUT_OF_BOUNDS' });
    }
    for (const key of ['x', 'y', 'w', 'h']) {
      const rawValue = benchmark[key];
      const expectedValue = Number(rawValue);
      if (rawValue == null || rawValue === '' || typeof rawValue === 'boolean' || !Number.isFinite(expectedValue)) {
        errors.push({ fieldPath: benchmark.fieldPath, coordinate: key, code: 'COORDINATE_BENCHMARK_INVALID' });
        continue;
      }
      const errorMm = Math.abs(Number(actual[key]) - expectedValue);
      maxErrorMm = Math.max(maxErrorMm, errorMm);
      if (errorMm > 0.5) errors.push({
        fieldPath: benchmark.fieldPath,
        coordinate: key,
        code: 'COORDINATE_TOLERANCE_EXCEEDED',
        actual: actual[key],
        expected: expectedValue,
        errorMm
      });
    }
  });
  return {
    ok: expected.length > 0 && missing.length === 0 && errors.length === 0 && maxErrorMm <= 0.5,
    coordinateUnit: 'mm',
    toleranceMm: 0.5,
    expectedCount: expected.length,
    benchmarkCount: benchmarks.length,
    maxErrorMm,
    missing,
    duplicateKeys,
    errors
  };
}

function officialSourceUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && [
      /(^|\.)chinatax\.gov\.cn$/i,
      /(^|\.)gov\.cn$/i,
      /(^|\.)12306\.cn$/i,
      /(^|\.)caac\.gov\.cn$/i
    ].some((pattern) => pattern.test(url.hostname));
  } catch (_) {
    return false;
  }
}

function sourceEvidence(entry = {}, evidenceRoot, humanSigner = '') {
  const sourceUrl = String(entry.sourceUrl || '');
  const officialTaxSource = /^https:\/\/([a-z0-9-]+\.)*chinatax\.gov\.cn(?:\/|$)/i.test(sourceUrl);
  const httpsSource = /^https:\/\//i.test(sourceUrl);
  const approval = officialTaxSource ? { ok: true } : fileEvidence(
    evidenceRoot,
    entry.approvalDocument,
    entry.approvalDocumentSha256
  );
  const downloadEvidence = fileEvidence(
    evidenceRoot,
    entry.downloadEvidenceFile,
    entry.downloadEvidenceSha256
  );
  const downloadRecord = downloadEvidence.exists ? readJsonIfExists(downloadEvidence.filePath) : null;
  const officialFile = fileEvidence(evidenceRoot, entry.officialFile, entry.officialSha256);
  const acquiredBy = String(downloadRecord?.acquiredBy || '').trim();
  const verifiedBy = String(downloadRecord?.verifiedBy || '').trim();
  const independentDuties = Boolean(acquiredBy && verifiedBy && acquiredBy !== verifiedBy
    && (!humanSigner || (humanSigner !== acquiredBy && humanSigner !== verifiedBy)));
  const downloadMetadataOk = downloadEvidence.sha256Matches
    && Number(downloadRecord?.schemaVersion) === 1
    && String(downloadRecord?.status || '') === 'verified'
    && String(downloadRecord?.sourceUrl || '') === sourceUrl
    && String(downloadRecord?.requestedUrl || '') === String(entry.attachmentUrl || '')
    && officialSourceUrl(downloadRecord?.sourceUrl)
    && officialSourceUrl(downloadRecord?.requestedUrl)
    && officialSourceUrl(downloadRecord?.finalUrl)
    && Number(downloadRecord?.httpStatus) === 200
    && /^(application\/(?:pdf|msword|vnd\.openxmlformats-officedocument\.wordprocessingml\.document)|image\/(?:png|jpeg))$/i
      .test(String(downloadRecord?.contentType || '').split(';')[0].trim())
    && Number(downloadRecord?.contentLength) === Number(officialFile.exists ? fs.statSync(officialFile.filePath).size : -1)
    && String(downloadRecord?.responseSha256 || '').toLowerCase() === officialFile.actualSha256
    && String(downloadRecord?.downloadedAt || '') === String(entry.downloadedAt || '')
    && Number.isFinite(Date.parse(downloadRecord?.downloadedAt || ''))
    && Number.isFinite(Date.parse(downloadRecord?.verifiedAt || ''))
    && independentDuties;
  return {
    ok: Boolean(
      httpsSource
      && String(entry.sourceAuthority || '').trim()
      && Number.isFinite(Date.parse(entry.downloadedAt || ''))
      && (officialTaxSource || (String(entry.approvalReference || '').trim() && approval.sha256Matches))
      && downloadMetadataOk
    ),
    sourceUrl,
    sourceAuthority: String(entry.sourceAuthority || ''),
    downloadedAt: String(entry.downloadedAt || ''),
    officialTaxSource,
    approvalReference: String(entry.approvalReference || ''),
    approval,
    downloadEvidence,
    downloadMetadataOk,
    independentDuties,
    acquiredBy,
    verifiedBy
  };
}

function requiredOfficialSourcePath(expected = {}) {
  if (expected.variantKey === 'rail::normal' || expected.templateKey === 'rail') return '/c5235333/content.html';
  if (expected.variantKey === 'air::normal' || expected.templateKey === 'air') return '/c5235729/content.html';
  if (expected.variantKey === 'taxi-cn-32') return '/art/2021/8/4/art_8349_356924.html';
  if (expected.templateKey === 'roll') return '/c5194701/content.html';
  if (expected.variantKey === '增值税电子普通发票::normal') return '/c5194907/content.html';
  if (expected.variantKey === '增值税电子专用发票::normal') return '/c5194955/content.html';
  if (expected.variantKey === 'motor-vehicle-uniform') return '/202012/c5205086/content.html';
  if (expected.variantKey === 'used-vehicle-uniform') return '/n810341/n810765/n812188/n812920/c1199919/content.html';
  if (expected.templateKey === 'toll') return '/c5194922/content.html';
  if (expected.templateKey === 'digital'
    || expected.variantKey === 'digital-vehicle') return '/c5236067/content.html';
  return '';
}

function collectRenderProfileStatus(entry = {}, renderedImage = {}) {
  const input = entry.renderProfile && typeof entry.renderProfile === 'object'
    ? entry.renderProfile
    : {};
  const page = Number(input.page);
  const dpi = Number(input.dpi);
  const crop = input.cropBox && typeof input.cropBox === 'object' ? input.cropBox : {};
  const output = input.outputSize && typeof input.outputSize === 'object' ? input.outputSize : {};
  const toolchain = input.toolchain && typeof input.toolchain === 'object' ? input.toolchain : {};
  const cropBox = {
    x: Number(crop.x),
    y: Number(crop.y),
    width: Number(crop.width),
    height: Number(crop.height)
  };
  const outputSize = { width: Number(output.width), height: Number(output.height) };
  const errors = [];
  if (!Number.isInteger(page) || page < 1) errors.push('RENDER_PAGE_INVALID');
  if (!Number.isInteger(dpi) || dpi < 1) errors.push('RENDER_DPI_INVALID');
  if (!Number.isFinite(cropBox.x) || cropBox.x < 0
    || !Number.isFinite(cropBox.y) || cropBox.y < 0
    || !Number.isFinite(cropBox.width) || cropBox.width <= 0
    || !Number.isFinite(cropBox.height) || cropBox.height <= 0) {
    errors.push('RENDER_CROP_BOX_INVALID');
  }
  if (!Number.isInteger(outputSize.width) || outputSize.width < 1
    || !Number.isInteger(outputSize.height) || outputSize.height < 1
    || outputSize.width * outputSize.height > MAX_PNG_PIXELS) {
    errors.push('RENDER_OUTPUT_SIZE_INVALID');
  }
  const imageSize = renderedImage.exists ? readPngSize(renderedImage.filePath) : null;
  if (imageSize && (imageSize.width !== outputSize.width || imageSize.height !== outputSize.height)) {
    errors.push('RENDER_OUTPUT_SIZE_MISMATCH');
  }
  if (entry.officialPage != null && Number(entry.officialPage) !== page) {
    errors.push('RENDER_PAGE_MISMATCH');
  }
  if (!String(toolchain.libreOfficeVersion || '').trim()) errors.push('LIBREOFFICE_VERSION_REQUIRED');
  if (!String(toolchain.popplerVersion || '').trim()) errors.push('POPPLER_VERSION_REQUIRED');
  return {
    ok: errors.length === 0,
    errors,
    page,
    dpi,
    cropBox,
    outputSize,
    toolchain: {
      libreOfficeVersion: String(toolchain.libreOfficeVersion || ''),
      popplerVersion: String(toolchain.popplerVersion || '')
    }
  };
}

function collectRenderVerificationStatus(entry, evidence, officialFile, renderedImage, renderProfile) {
  const record = evidence.exists ? readJsonIfExists(evidence.filePath) : null;
  const errors = [];
  if (!record || Number(record.schemaVersion) !== 1) errors.push('RENDER_VERIFICATION_SCHEMA_INVALID');
  if (String(record?.status || '') !== 'passed') errors.push('RENDER_VERIFICATION_STATUS_INVALID');
  if (!Number.isFinite(Date.parse(record?.recordedAt || ''))) errors.push('RENDER_VERIFICATION_TIME_INVALID');
  if (!String(record?.runner || '').trim()) errors.push('RENDER_VERIFICATION_RUNNER_REQUIRED');
  if (String(record?.officialFile || '') !== String(entry.officialFile || '')) {
    errors.push('RENDER_VERIFICATION_INPUT_PATH_MISMATCH');
  }
  if (String(record?.renderedImage || '') !== String(entry.renderedImage || '')) {
    errors.push('RENDER_VERIFICATION_OUTPUT_PATH_MISMATCH');
  }
  if (!officialFile.sha256Matches
    || String(record?.officialFileSha256 || '') !== officialFile.actualSha256) {
    errors.push('RENDER_VERIFICATION_INPUT_HASH_MISMATCH');
  }
  if (!renderedImage.sha256Matches
    || String(record?.renderedImageSha256 || '') !== renderedImage.actualSha256) {
    errors.push('RENDER_VERIFICATION_OUTPUT_HASH_MISMATCH');
  }
  const profileContract = {
    page: renderProfile.page,
    dpi: renderProfile.dpi,
    cropBox: renderProfile.cropBox,
    outputSize: renderProfile.outputSize,
    toolchain: renderProfile.toolchain
  };
  if (String(record?.renderProfileSha256 || '') !== sha256Value(profileContract)) {
    errors.push('RENDER_VERIFICATION_PROFILE_HASH_MISMATCH');
  }
  if (String(record?.toolchain?.libreOfficeVersion || '') !== renderProfile.toolchain.libreOfficeVersion
    || String(record?.toolchain?.popplerVersion || '') !== renderProfile.toolchain.popplerVersion) {
    errors.push('RENDER_VERIFICATION_TOOLCHAIN_MISMATCH');
  }
  const commands = Array.isArray(record?.commands) ? record.commands : [];
  if (commands.some((command) => (command?.argv || []).some((value) => (
    path.posix.isAbsolute(String(value || '')) || path.win32.isAbsolute(String(value || ''))
  )))) {
    errors.push('RENDER_VERIFICATION_ABSOLUTE_PATH_FORBIDDEN');
  }
  const commandTools = new Set(commands.filter((command) => (
    command && Array.isArray(command.argv) && command.argv.every((value) => typeof value === 'string')
  )).map((command) => String(command.tool || '').toLowerCase()));
  if (![...commandTools].some((tool) => /^(pdftoppm|pdftocairo|poppler)$/.test(tool))) {
    errors.push('RENDER_VERIFICATION_POPPLER_COMMAND_REQUIRED');
  }
  if (path.extname(String(entry.officialFile || '')).toLowerCase() !== '.pdf'
    && ![...commandTools].some((tool) => /^(soffice|libreoffice)$/.test(tool))) {
    errors.push('RENDER_VERIFICATION_LIBREOFFICE_COMMAND_REQUIRED');
  }
  return { ok: errors.length === 0, errors, record, profileContractSha256: sha256Value(profileContract) };
}

function collectCoordinateProvenanceStatus(input, renderedImage, template, manifest = {}, evidenceRoot = officialRoot) {
  const errors = [];
  if (!input || Array.isArray(input) || Number(input.schemaVersion) !== 1) {
    errors.push('COORDINATE_PROVENANCE_SCHEMA_INVALID');
  }
  if (String(input?.coordinateUnit || '') !== 'mm') errors.push('COORDINATE_UNIT_INVALID');
  if (String(input?.status || '') !== 'agent_approved') {
    errors.push('COORDINATE_REVIEW_STATUS_INVALID');
  }
  if (String(input?.measurementMethod || '') !== 'agent_visual_annotation') {
    errors.push('COORDINATE_MEASUREMENT_METHOD_INVALID');
  }
  if (String(input?.generatedBy?.kind || '') !== 'agent') {
    errors.push('COORDINATE_GENERATOR_KIND_INVALID');
  }
  const annotatorTaskId = String(input?.annotatorAgentTaskId || '').trim();
  const reviewerTaskId = String(input?.reviewerAgentTaskId || '').trim();
  const annotator = String(input?.annotator || '').trim();
  const reviewedBy = String(input?.reviewedBy || '').trim();
  if (!annotator) errors.push('COORDINATE_ANNOTATOR_IDENTITY_REQUIRED');
  if (!reviewedBy) errors.push('COORDINATE_REVIEWER_IDENTITY_REQUIRED');
  if (annotator && reviewedBy && annotator === reviewedBy) {
    errors.push('COORDINATE_INDEPENDENT_REVIEWER_IDENTITY_REQUIRED');
  }
  if (!annotatorTaskId) errors.push('COORDINATE_ANNOTATOR_AGENT_TASK_REQUIRED');
  if (!reviewerTaskId) errors.push('COORDINATE_REVIEWER_AGENT_TASK_REQUIRED');
  if (annotatorTaskId && annotatorTaskId === reviewerTaskId) {
    errors.push('COORDINATE_INDEPENDENT_REVIEW_REQUIRED');
  }
  if (!Number.isFinite(Date.parse(input?.annotatedAt || ''))) errors.push('COORDINATE_ANNOTATED_AT_INVALID');
  if (!Number.isFinite(Date.parse(input?.reviewedAt || ''))) errors.push('COORDINATE_REVIEWED_AT_INVALID');
  if (!validSha256(input?.generatedBy?.candidateSha256)) errors.push('COORDINATE_CANDIDATE_HASH_INVALID');
  if (!validSha256(input?.generatedBy?.reviewSha256)) errors.push('COORDINATE_REVIEW_HASH_INVALID');
  if (!validSha256(input?.generatedBy?.annotatorRecordSha256)) {
    errors.push('COORDINATE_ANNOTATOR_RECORD_HASH_INVALID');
  }
  if (!validSha256(input?.generatedBy?.overlaySha256)) errors.push('COORDINATE_OVERLAY_HASH_INVALID');
  if (!validSha256(input?.generatedBy?.fieldCrosswalkSha256)
    || String(input.generatedBy.fieldCrosswalkSha256) !== String(manifest.fieldCrosswalkSha256 || '')) {
    errors.push('COORDINATE_FIELD_CROSSWALK_HASH_MISMATCH');
  }
  if (!renderedImage.sha256Matches
    || String(input?.normalizedPngSha256 || '') !== renderedImage.actualSha256) {
    errors.push('COORDINATE_PNG_HASH_MISMATCH');
  }
  const pageSize = input?.pageSizeMm || {};
  if (!Number.isFinite(Number(pageSize.width)) || !Number.isFinite(Number(pageSize.height))
    || Math.abs(Number(pageSize.width) - Number(template.page.width)) > 0.001
    || Math.abs(Number(pageSize.height) - Number(template.page.height)) > 0.001) {
    errors.push('COORDINATE_PAGE_SIZE_MISMATCH');
  }
  const imageSize = renderedImage.exists ? readPngSize(renderedImage.filePath) : null;
  const sourceRecordInput = input?.sourceRecords && typeof input.sourceRecords === 'object'
    ? input.sourceRecords
    : {};
  const sourceRecords = {};
  for (const key of ['annotator', 'reviewer', 'overlay']) {
    const record = sourceRecordInput[key] && typeof sourceRecordInput[key] === 'object'
      ? sourceRecordInput[key]
      : {};
    sourceRecords[key] = fileEvidence(evidenceRoot, record.file, record.sha256);
    if (!sourceRecords[key].sha256Matches) {
      errors.push(`COORDINATE_${key.toUpperCase()}_SOURCE_RECORD_INVALID`);
    }
  }
  if (sourceRecords.annotator.actualSha256
    && sourceRecords.annotator.actualSha256 !== String(input?.generatedBy?.annotatorRecordSha256 || '')) {
    errors.push('COORDINATE_ANNOTATOR_RECORD_HASH_MISMATCH');
  }
  if (sourceRecords.reviewer.actualSha256
    && sourceRecords.reviewer.actualSha256 !== String(input?.generatedBy?.reviewSha256 || '')) {
    errors.push('COORDINATE_REVIEW_RECORD_HASH_MISMATCH');
  }
  if (sourceRecords.overlay.actualSha256
    && sourceRecords.overlay.actualSha256 !== String(input?.generatedBy?.overlaySha256 || '')) {
    errors.push('COORDINATE_OVERLAY_HASH_MISMATCH');
  }
  const coordinates = Array.isArray(input?.coordinates) ? input.coordinates : [];
  coordinates.forEach((coordinate) => {
    const pixel = coordinate.pixelRect && typeof coordinate.pixelRect === 'object' ? coordinate.pixelRect : {};
    for (const dimension of ['x', 'y', 'w', 'h']) {
      if (!Number.isFinite(Number(pixel[dimension]))
        || Number(pixel[dimension]) < 0
        || (['w', 'h'].includes(dimension) && Number(pixel[dimension]) <= 0)) {
        errors.push({ fieldPath: coordinate.fieldPath, dimension, code: 'COORDINATE_PIXEL_RECT_INVALID' });
        continue;
      }
      if (!imageSize) continue;
      const pageDimension = ['x', 'w'].includes(dimension) ? Number(template.page.width) : Number(template.page.height);
      const pixelDimension = ['x', 'w'].includes(dimension) ? imageSize.width : imageSize.height;
      const measuredMm = Math.round((Number(pixel[dimension]) / pixelDimension) * pageDimension * 1000) / 1000;
      if (Math.abs(measuredMm - Number(coordinate[dimension])) > 0.001) {
        errors.push({
          fieldPath: coordinate.fieldPath,
          dimension,
          code: 'COORDINATE_PIXEL_MM_CONVERSION_MISMATCH',
          measuredMm,
          suppliedMm: coordinate[dimension]
        });
      }
    }
    if (imageSize && (
      Number(pixel.x) + Number(pixel.w) > imageSize.width
      || Number(pixel.y) + Number(pixel.h) > imageSize.height
    )) {
      errors.push({ fieldPath: coordinate.fieldPath, code: 'COORDINATE_PIXEL_RECT_OUT_OF_BOUNDS' });
    }
  });
  const annotatorRecord = sourceRecords.annotator.exists
    ? readJsonIfExists(sourceRecords.annotator.filePath)
    : null;
  const reviewerRecord = sourceRecords.reviewer.exists
    ? readJsonIfExists(sourceRecords.reviewer.filePath)
    : null;
  const annotatorCoordinates = Array.isArray(annotatorRecord?.coordinates) ? annotatorRecord.coordinates : [];
  const pixelRectContract = (items) => items.map((coordinate) => ({
    fieldPath: String(coordinate?.fieldPath || ''),
    pixelRect: coordinate?.pixelRect || null
  }));
  if (!annotatorRecord
    || String(annotatorRecord.coverageKey || '') !== String(input?.coverageKey || '')
    || String(annotatorRecord.templateKey || '') !== String(input?.templateKey || '')
    || String(annotatorRecord.variantKey || '') !== String(input?.variantKey || '')
    || String(annotatorRecord.annotatorAgentTaskId || '') !== annotatorTaskId
    || String(annotatorRecord.annotator || '') !== annotator
    || String(annotatorRecord.normalizedPngSha256 || '') !== String(input?.normalizedPngSha256 || '')
    || String(annotatorRecord.fieldCrosswalkSha256 || '') !== String(manifest.fieldCrosswalkSha256 || '')
    || !isDeepStrictEqual(pixelRectContract(annotatorCoordinates), pixelRectContract(coordinates))) {
    errors.push('COORDINATE_ANNOTATOR_RECORD_CONTRACT_MISMATCH');
  }
  if (!reviewerRecord
    || reviewerRecord.decision !== 'approved'
    || String(reviewerRecord.reviewerAgentTaskId || '') !== reviewerTaskId
    || String(reviewerRecord.reviewedBy || '') !== reviewedBy
    || String(reviewerRecord.candidateSha256 || '') !== String(input?.generatedBy?.candidateSha256 || '')
    || String(reviewerRecord.fieldCrosswalkSha256 || '') !== String(manifest.fieldCrosswalkSha256 || '')) {
    errors.push('COORDINATE_REVIEW_RECORD_CONTRACT_MISMATCH');
  }
  if (sourceRecords.overlay.exists) {
    try {
      const overlaySize = readPngSize(sourceRecords.overlay.filePath);
      if (!imageSize || overlaySize.width !== imageSize.width || overlaySize.height !== imageSize.height) {
        errors.push('COORDINATE_OVERLAY_SIZE_MISMATCH');
      }
    } catch (_) {
      errors.push('COORDINATE_OVERLAY_PNG_INVALID');
    }
  }
  return {
    ok: errors.length === 0 && coordinates.length > 0,
    errors,
    coordinateCount: coordinates.length,
    annotator,
    reviewedBy,
    annotatorAgentTaskId: annotatorTaskId,
    reviewerAgentTaskId: reviewerTaskId,
    sourceRecords
  };
}

function collectTemplateEvidenceStatus(entry, expected, evidenceRoot, manifest = {}) {
  const template = expected.template;
  const officialFile = fileEvidence(evidenceRoot, entry.officialFile, entry.officialSha256);
  const renderedImage = fileEvidence(evidenceRoot, entry.renderedImage, entry.renderedSha256);
  const coordinatesFile = fileEvidence(evidenceRoot, entry.coordinatesFile, entry.coordinatesSha256);
  const renderVerificationFile = fileEvidence(
    evidenceRoot,
    entry.renderVerificationFile,
    entry.renderVerificationSha256
  );
  const coordinates = coordinatesFile.exists ? readJsonIfExists(coordinatesFile.filePath) : null;
  const coordinateItems = Array.isArray(coordinates)
    ? coordinates
    : (coordinates && Array.isArray(coordinates.coordinates) ? coordinates.coordinates : []);
  const coordinateCompare = compareTemplateCoordinates(template, coordinateItems);
  const coordinateProvenance = collectCoordinateProvenanceStatus(
    coordinates,
    renderedImage,
    template,
    manifest,
    evidenceRoot
  );
  const localImage = path.join(assetRoot, String(template.imagePath || '').replace(/^\//, ''));
  const localImageExists = fs.existsSync(localImage);
  const localImageSha256 = localImageExists ? sha256File(localImage) : '';
  const localImageSize = localImageExists ? readPngSize(localImage) : null;
  const officialImageSize = renderedImage.exists ? readPngSize(renderedImage.filePath) : null;
  const sameSize = Boolean(localImageSize && officialImageSize
    && localImageSize.width === officialImageSize.width
    && localImageSize.height === officialImageSize.height);
  const pixelComparison = comparePngEvidence(
    localImage,
    renderedImage.filePath,
    entry.pixelComparison || {}
  );
  const pixelComparePassed = pixelComparison.ok;
  const localContractSha256 = templateContractSha256(template);
  const source = sourceEvidence(entry, evidenceRoot, manifest.humanAttestation?.signedBy);
  const requiredSourcePath = requiredOfficialSourcePath(expected);
  const sourceContractOk = !requiredSourcePath || source.sourceUrl.includes(requiredSourcePath);
  const renderProfile = collectRenderProfileStatus(entry, renderedImage);
  const renderVerification = collectRenderVerificationStatus(
    entry,
    renderVerificationFile,
    officialFile,
    renderedImage,
    renderProfile
  );
  const errors = [];
  const runtimeCoordinateGeometryOk = (template.fields || []).every((field) => (
    field.coordinateUnit === 'mm' && validLocalCoordinate(field, template.page)
  ));
  const localImageLooksArtificial = /(?:^|[-_/])ai(?:[-_.\/]|$)/i.test(String(template.imagePath || ''));
  const generatedVisualBackground = template.backgroundStatus === 'generated_visual_only'
    || /\/invoice-samples\/generated\//i.test(String(template.imagePath || ''));
  const backgroundEvidenceOk = localImageExists
    && !localImageLooksArtificial
    && !generatedVisualBackground
    && source.ok
    && officialFile.sha256Matches
    && renderedImage.sha256Matches
    && renderVerificationFile.sha256Matches
    && renderVerification.ok
    && renderProfile.ok
    && sameSize
    && pixelComparePassed;
  if (String(entry.templateKey || '') !== expected.templateKey) errors.push('TEMPLATE_KEY_MISMATCH');
  if (String(entry.variantKey || '') !== expected.variantKey) errors.push('VARIANT_KEY_MISMATCH');
  if (!Object.hasOwn(entry, 'regionKey') || String(entry.regionKey || '') !== String(template.regionKey || '')) {
    errors.push('REGION_KEY_MISMATCH');
  }
  if (!String(entry.selectionCondition || '').trim()) errors.push('VARIANT_SELECTION_CONDITION_REQUIRED');
  if (!isDeepStrictEqual(entry.variantDiscriminator, expectedVariantDiscriminator(expected))) {
    errors.push('VARIANT_DISCRIMINATOR_MISMATCH');
  }
  if (!localImageExists) errors.push('LOCAL_TEMPLATE_MISSING');
  if (localImageLooksArtificial) errors.push('LOCAL_TEMPLATE_PLACEHOLDER');
  if (generatedVisualBackground) errors.push('LOCAL_TEMPLATE_GENERATED_VISUAL');
  if (!source.ok) errors.push('SOURCE_EVIDENCE_INVALID');
  if (!sourceContractOk) errors.push('OFFICIAL_SOURCE_CONTRACT_MISMATCH');
  if (!officialFile.sha256Matches) errors.push('OFFICIAL_FILE_HASH_INVALID');
  if (!renderedImage.sha256Matches) errors.push('RENDERED_IMAGE_HASH_INVALID');
  if (!coordinatesFile.sha256Matches) errors.push('COORDINATES_FILE_HASH_INVALID');
  if (!renderVerificationFile.sha256Matches) errors.push('RENDER_VERIFICATION_HASH_INVALID');
  if (!renderVerification.ok) errors.push('RENDER_VERIFICATION_INVALID');
  if (!coordinateCompare.ok) errors.push('COORDINATES_COMPARE_FAILED');
  if (!runtimeCoordinateGeometryOk) errors.push('RUNTIME_COORDINATE_GEOMETRY_INVALID');
  if (!coordinateProvenance.ok) errors.push('COORDINATE_PROVENANCE_INVALID');
  if (!renderProfile.ok) errors.push('RENDER_PROFILE_INVALID');
  if (!validSha256(entry.contractSha256) || entry.contractSha256 !== localContractSha256) {
    errors.push('LOCAL_TEMPLATE_HASH_INVALID');
  }
  if (!sameSize) errors.push('RENDERED_IMAGE_SIZE_MISMATCH');
  if (!pixelComparePassed) errors.push('PIXEL_COMPARE_FAILED');
  return {
    templateKey: expected.templateKey,
    variantKey: expected.variantKey,
    coverage: expected.coverage,
    ok: errors.length === 0,
    errors,
    source,
    requiredSourcePath,
    sourceContractOk,
    officialPage: renderProfile.page,
    renderProfile,
    officialFile,
    renderedImage,
    coordinatesFile,
    renderVerificationFile,
    renderVerification,
    coordinateCompare,
    runtimeCoordinateGeometryOk,
    runtimeCoordinateSourceOk: runtimeCoordinateGeometryOk,
    coordinateProvenance,
    coordinateApprovalOk: coordinatesFile.sha256Matches
      && coordinateCompare.ok
      && coordinateProvenance.ok,
    contractSha256: localContractSha256,
    expectedContractSha256: String(entry.contractSha256 || ''),
    localImage,
    localImageExists,
    localImageSha256,
    localImageSize,
    officialImageSize,
    sameSize,
    pixelComparison,
    backgroundEvidenceOk
  };
}

function expectedAcceptanceFixtures() {
  const definitions = getAllTypes().map((type) => ({ invoiceType: type.key, businessScenario: 'normal' }));
  Object.keys(BUSINESS_SCENARIOS).forEach((businessScenario) => definitions.push({
    invoiceType: '数电票（普通）',
    businessScenario
  }));
  return Array.from(new Map(definitions.map((item) => [
    `${item.invoiceType}::${item.businessScenario}`,
    item
  ])).values());
}

function coverageKey(input = {}) {
  const invoiceType = String(input.invoiceType || '').trim();
  const businessScenario = String(input.businessScenario || '').trim();
  return invoiceType && businessScenario ? `${invoiceType}::${businessScenario}` : '';
}

function templateVariantKey(input = {}) {
  const templateKey = String(input.templateKey || '').trim();
  const variantKey = String(input.variantKey || '').trim();
  return templateKey && variantKey ? `${templateKey}::${variantKey}` : '';
}

function templateInputsForCoverage(coverage) {
  if (coverage.invoiceType === '数电票（通行费）' && coverage.businessScenario === 'normal') {
    return ['taxed', 'non_taxed'].map((tollTaxTreatment) => ({
      ...coverage,
      businessData: { tollTaxTreatment }
    }));
  }
  if (coverage.invoiceType === '出租车发票') return [{ ...coverage, regionKey: 'CN-32' }];
  return [coverage];
}

function expectedVariantDiscriminator(expected = {}) {
  const conditions = [
    { fieldPath: 'invoiceType', equals: expected.coverage?.invoiceType || '' },
    { fieldPath: 'businessScenario', equals: expected.coverage?.businessScenario || 'normal' }
  ];
  if (expected.variantKey === 'digital-toll-taxed') {
    conditions.push({ fieldPath: 'businessData.tollTaxTreatment', equals: 'taxed' });
  } else if (expected.variantKey === 'digital-toll-non-taxed') {
    conditions.push({ fieldPath: 'businessData.tollTaxTreatment', equals: 'non_taxed' });
  } else if (expected.variantKey === 'taxi-cn-32') {
    conditions.push({ fieldPath: 'seller.regionKey', equals: 'CN-32' });
  }
  return { allOf: conditions };
}

function expectedTemplateVariants() {
  return expectedAcceptanceFixtures().flatMap((coverage) => (
    templateInputsForCoverage(coverage).map((input) => {
      const template = getSampleTemplate(input);
      return {
        templateKey: template.key,
        variantKey: template.variantKey,
        coverage,
        contractSha256: templateContractSha256(template),
        template
      };
    })
  ));
}

function expectedCapabilities() {
  const variants = expectedTemplateVariants();
  return expectedAcceptanceFixtures().map((coverage) => {
    const key = coverageKey(coverage);
    return {
      coverageKey: key,
      coverage,
      templateVariants: variants
        .filter((item) => coverageKey(item.coverage) === key)
        .map(({ templateKey, variantKey }) => ({ templateKey, variantKey }))
    };
  });
}

function validLocalCoordinate(field = {}, page = {}) {
  const values = [field.x, field.y, field.w, field.h];
  if (values.some((value) => value == null || value === '' || typeof value === 'boolean')) return false;
  const x = Number(field.x);
  const y = Number(field.y);
  const w = Number(field.w);
  const h = Number(field.h);
  const pageWidth = Number(page.width);
  const pageHeight = Number(page.height);
  return Number.isFinite(x) && x >= 0
    && Number.isFinite(y) && y >= 0
    && Number.isFinite(w) && w > 0
    && Number.isFinite(h) && h > 0
    && Number.isFinite(pageWidth) && pageWidth > 0
    && Number.isFinite(pageHeight) && pageHeight > 0
    && x + w <= pageWidth + 0.001
    && y + h <= pageHeight + 0.001;
}

function templateCoordinateForField(template = {}, fieldPath = '') {
  const targetPath = (template.fieldAliases || {})[fieldPath] || fieldPath;
  return (template.fields || []).find((field) => field.fieldPath === targetPath) || null;
}

function collectLocalCoordinateCoverageStatus() {
  return expectedTemplateVariants().map((expected) => {
    const schema = buildInvoiceSchema(expected.coverage);
    const blockingFields = (schema.fields || []).filter((field) => field.requiredLevel === 'blocking');
    const missingLocalCoordinates = [];
    const invalidLocalCoordinates = [];
    blockingFields.forEach((field) => {
      if (['variant_selector', 'workflow_only'].includes(field.sampleVisibility)) return;
      const coordinate = templateCoordinateForField(expected.template, field.fieldPath);
      if (!coordinate) {
        missingLocalCoordinates.push(field.fieldPath);
      } else if (!validLocalCoordinate(coordinate, expected.template.page)) {
        invalidLocalCoordinates.push(field.fieldPath);
      }
    });
    return {
      coverage: expected.coverage,
      templateKey: expected.templateKey,
      variantKey: expected.variantKey,
      blockingFieldCount: blockingFields.length,
      missingLocalCoordinates,
      invalidLocalCoordinates,
      ok: missingLocalCoordinates.length === 0 && invalidLocalCoordinates.length === 0
    };
  });
}

function collectCoordinateGateStatus(templateEvidence = []) {
  const approvedVariants = new Set(templateEvidence
    .filter((item) => item.coordinateApprovalOk === true)
    .map(templateVariantKey));
  let expectedVisibleCoordinateCount = 0;
  let legacyUnverifiedCoordinateCount = 0;
  let candidateCoordinateCount = 0;
  let generatedVisualApprovedCoordinateCount = 0;
  let agentApprovedCoordinateCount = 0;
  let geometryComplete = true;
  expectedTemplateVariants().forEach((variant) => {
    const approved = approvedVariants.has(templateVariantKey(variant));
    (variant.template.fields || []).forEach((field) => {
      expectedVisibleCoordinateCount += 1;
      if (!validLocalCoordinate(field, variant.template.page)) geometryComplete = false;
      if (approved) {
        agentApprovedCoordinateCount += 1;
      } else if (field.coordinateSource === 'legacy_percent') {
        legacyUnverifiedCoordinateCount += 1;
      } else if (field.coordinateSource === 'generated_visual_agent_approved') {
        // This is a technical approval against the generated UAT background only.
        // It never substitutes for the signed official coordinate evidence above.
        generatedVisualApprovedCoordinateCount += 1;
      } else {
        // A status written into the runtime template is still only a candidate;
        // approval is derived exclusively from the signed external evidence above.
        candidateCoordinateCount += 1;
      }
    });
  });
  if (collectLocalCoordinateCoverageStatus().some((item) => !item.ok)) geometryComplete = false;
  return {
    geometryComplete,
    expectedVisibleCoordinateCount,
    legacyUnverifiedCoordinateCount,
    candidateCoordinateCount,
    generatedVisualApprovedCoordinateCount,
    agentApprovedCoordinateCount
  };
}

function collectLocalBackgroundIssues(templateEvidence = []) {
  const approvedKeys = new Set();
  const evidenceByKey = new Map();
  templateEvidence.forEach((item) => {
    if (!evidenceByKey.has(item.templateKey)) evidenceByKey.set(item.templateKey, []);
    evidenceByKey.get(item.templateKey).push(item);
  });
  evidenceByKey.forEach((items, key) => {
    const expectedCount = expectedTemplateVariants().filter((item) => item.templateKey === key).length;
    if (items.length === expectedCount && items.every((item) => item.backgroundEvidenceOk)) {
      approvedKeys.add(key);
    }
  });
  return listSampleTemplateReport()
    .filter((template) => !approvedKeys.has(template.key))
    .map((template) => ({
      templateKey: template.key,
      imagePath: template.imagePath,
      backgroundStatus: template.backgroundStatus,
      reasons: [...(template.backgroundReasons || [])]
    }));
}

function collectVariantBackgroundIssues(templateEvidence = []) {
  const evidenceByVariant = new Map(templateEvidence.map((item) => [templateVariantKey(item), item]));
  const assets = new Map();
  expectedTemplateVariants().forEach((variant) => {
    const imagePath = String(variant.template.imagePath || '');
    if (!assets.has(imagePath)) assets.set(imagePath, []);
    assets.get(imagePath).push(variant);
  });
  return [...assets.entries()].flatMap(([imagePath, variants]) => {
    const evidence = variants.map((variant) => evidenceByVariant.get(templateVariantKey(variant)));
    if (evidence.length === variants.length && evidence.every((item) => item?.backgroundEvidenceOk === true)) {
      return [];
    }
    return [{
      imagePath,
      templateKeys: [...new Set(variants.map((variant) => variant.templateKey))],
      variantKeys: variants.map((variant) => variant.variantKey),
      backgroundStatus: 'blocked',
      reasons: [...new Set(variants.flatMap((variant) => (
        variant.template.backgroundReasons?.length
          ? variant.template.backgroundReasons
          : ['OFFICIAL_ASSET_NOT_PROVIDED']
      )))]
    }];
  });
}

function collectVariantBackgroundAssetStatus(issues = []) {
  const assetPaths = [...new Set(expectedTemplateVariants().map((variant) => (
    String(variant.template.imagePath || '')
  )))].filter(Boolean);
  const issuePaths = new Set((issues || []).map((issue) => String(issue.imagePath || '')).filter(Boolean));
  return {
    expectedCount: assetPaths.length,
    approvedCount: assetPaths.filter((imagePath) => !issuePaths.has(imagePath)).length,
    issueCount: issuePaths.size,
    assetPaths
  };
}

function collectVariantRuntimeAssetStatus() {
  const assetPaths = [...new Set(expectedTemplateVariants().map((variant) => (
    String(variant.template.imagePath || '')
  )))].filter(Boolean);
  const missing = assetPaths.filter((imagePath) => !assetExists(imagePath));
  return {
    expectedCount: assetPaths.length,
    availableCount: assetPaths.length - missing.length,
    missingCount: missing.length,
    missing
  };
}

function nonEmptyEvidenceValue(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return String(value == null ? '' : value).trim().length > 0;
}

function fixtureCoverage(fixture = {}) {
  return fixture.coverage && typeof fixture.coverage === 'object'
    ? fixture.coverage
    : { invoiceType: fixture.invoiceType, businessScenario: fixture.businessScenario };
}

function fixtureValue(fixture = {}, fieldPath) {
  const values = fixture.values && typeof fixture.values === 'object' ? fixture.values : {};
  if (Object.prototype.hasOwnProperty.call(values, fieldPath)) return values[fieldPath];
  const input = fixture.data && typeof fixture.data === 'object' ? fixture.data : fixture;
  if (fieldPath === 'form.special.tollTaxTreatment') {
    return input.businessData && input.businessData.tollTaxTreatment;
  }
  const direct = fieldPath.split('.').reduce((value, key) => (
    value && typeof value === 'object' ? value[key] : undefined
  ), input);
  return direct === undefined ? readInvoiceSchemaValue(input, fieldPath) : direct;
}

function fixtureRuntimeInput(fixture = {}) {
  return fixture.data && typeof fixture.data === 'object' ? fixture.data : fixture;
}

function collectAcceptanceFixtureStatus(manifest, evidenceRoot) {
  const inlineFixtures = Array.isArray(manifest.acceptanceFixtures) ? manifest.acceptanceFixtures : null;
  const evidence = inlineFixtures ? {
    inline: true,
    exists: true,
    sha256Matches: true,
    actualSha256: sha256Value(inlineFixtures),
    expectedSha256: sha256Value(inlineFixtures),
    filePath: ''
  } : fileEvidence(
    evidenceRoot,
    manifest.acceptanceFixturesFile,
    manifest.acceptanceFixturesSha256
  );
  const parsed = inlineFixtures || (evidence.exists ? readJsonIfExists(evidence.filePath) : null);
  const fixtures = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.fixtures) ? parsed.fixtures : []);
  const fixtureKeys = fixtures.map(templateVariantKey);
  const duplicateKeys = Array.from(new Set(fixtureKeys.filter((key, index) => (
    key && fixtureKeys.indexOf(key) !== index
  ))));
  const invalidKeys = fixtureKeys.filter((key) => !key);
  const indexed = new Map(fixtures.map((fixture, index) => [fixtureKeys[index], fixture]));
  const expected = expectedTemplateVariants();
  const expectedKeys = expected.map(templateVariantKey);
  const unexpected = fixtureKeys.filter((key) => key && !expectedKeys.includes(key));
  const missing = [];
  const emptyFields = [];
  const missingCoordinates = [];
  const coverageMismatches = [];
  const crosswalk = fileEvidence(evidenceRoot, manifest.fieldCrosswalkFile, manifest.fieldCrosswalkSha256);
  const crosswalkValue = crosswalk.exists ? readJsonIfExists(crosswalk.filePath) : null;
  const workflowOnlyFields = new Set((crosswalkValue?.capabilities || []).flatMap((capability) => (
    (capability.fields || [])
      .filter((field) => field.disposition === 'workflow_only')
      .map((field) => `${capability.coverageKey}:${field.fieldPath}`)
  )));
  expected.forEach(({ templateKey, variantKey, coverage, template }) => {
    const key = templateVariantKey({ templateKey, variantKey });
    const fixture = indexed.get(key);
    if (!fixture) {
      missing.push(key);
      return;
    }
    if (coverageKey(fixtureCoverage(fixture)) !== coverageKey(coverage)) {
      coverageMismatches.push(key);
    }
    const { invoiceType, businessScenario } = coverage;
    const runtimeInput = fixtureRuntimeInput(fixture);
    if ((String(runtimeInput.invoiceType || '') !== invoiceType
      || String(runtimeInput.businessScenario || '') !== businessScenario)
      && !coverageMismatches.includes(key)) {
      coverageMismatches.push(key);
    }
    const schema = buildInvoiceSchema({ invoiceType, businessScenario });
    (schema.fields || []).filter((field) => field.requiredLevel === 'blocking').forEach((field) => {
      const value = fixtureValue(fixture, field.fieldPath);
      if (!nonEmptyEvidenceValue(value)) emptyFields.push(`${key}:${field.fieldPath}`);
      if (!['variant_selector', 'workflow_only'].includes(field.sampleVisibility)
        && !workflowOnlyFields.has(`${coverageKey(coverage)}:${field.fieldPath}`)
        && !templateCoordinateForField(template, field.fieldPath)) {
        missingCoordinates.push(`${key}:${field.fieldPath}`);
      }
    });
    if (variantKey === 'digital-toll-taxed'
      && fixtureValue(fixture, 'businessData.tollTaxTreatment') !== 'taxed') {
      emptyFields.push(`${key}:businessData.tollTaxTreatment=taxed`);
    }
    if (variantKey === 'digital-toll-non-taxed'
      && fixtureValue(fixture, 'businessData.tollTaxTreatment') !== 'non_taxed') {
      emptyFields.push(`${key}:businessData.tollTaxTreatment=non_taxed`);
    }
    if (variantKey === 'taxi-cn-32' && fixtureValue(fixture, 'seller.regionKey') !== 'CN-32') {
      emptyFields.push(`${key}:seller.regionKey=CN-32`);
    }
    if (!template || !templateVariantKey({ templateKey: template.key, variantKey: template.variantKey })) {
      missingCoordinates.push(`${key}:template`);
    }
  });
  return {
    ok: Boolean(inlineFixtures)
      && evidence.sha256Matches
      && fixtures.length === expectedKeys.length
      && duplicateKeys.length === 0
      && invalidKeys.length === 0
      && unexpected.length === 0
      && missing.length === 0
      && coverageMismatches.length === 0
      && emptyFields.length === 0
      && missingCoordinates.length === 0,
    evidence,
    expectedCount: expectedKeys.length,
    expectedCapabilityCount: expectedAcceptanceFixtures().length,
    fixtureCount: fixtures.length,
    duplicateKeys,
    invalidKeyCount: invalidKeys.length,
    unexpected,
    missing,
    coverageMismatches,
    emptyFields,
    missingCoordinates
  };
}

function collectCapabilityContractStatus(manifest = {}) {
  const supplied = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  const expected = expectedCapabilities();
  const expectedKeys = expected.map((item) => item.coverageKey);
  const suppliedKeys = supplied.map((item) => String(item.coverageKey || '').trim());
  const duplicateKeys = Array.from(new Set(suppliedKeys.filter((key, index) => (
    key && suppliedKeys.indexOf(key) !== index
  ))));
  const invalidKeys = suppliedKeys.filter((key, index) => (
    !key || key !== coverageKey(supplied[index].coverage)
  ));
  const missing = expectedKeys.filter((key) => !suppliedKeys.includes(key));
  const unexpected = suppliedKeys.filter((key) => key && !expectedKeys.includes(key));
  const indexed = new Map(supplied.map((item) => [String(item.coverageKey || '').trim(), item]));
  const variantMismatches = [];
  expected.forEach((item) => {
    const actual = indexed.get(item.coverageKey);
    if (!actual) return;
    const expectedVariants = item.templateVariants.map(templateVariantKey).sort();
    const actualVariants = (Array.isArray(actual.templateVariants) ? actual.templateVariants : [])
      .map(templateVariantKey)
      .filter(Boolean)
      .sort();
    if (JSON.stringify(actualVariants) !== JSON.stringify(expectedVariants)) {
      variantMismatches.push({
        coverageKey: item.coverageKey,
        expectedVariants,
        actualVariants
      });
    }
  });
  return {
    ok: supplied.length === EXPECTED_CAPABILITY_COUNT
      && expected.length === EXPECTED_CAPABILITY_COUNT
      && duplicateKeys.length === 0
      && invalidKeys.length === 0
      && missing.length === 0
      && unexpected.length === 0
      && variantMismatches.length === 0,
    expectedCount: EXPECTED_CAPABILITY_COUNT,
    capabilityCount: supplied.length,
    expectedKeys,
    suppliedKeys,
    duplicateKeys,
    invalidKeys,
    missing,
    unexpected,
    variantMismatches
  };
}

function collectFieldCrosswalkStatus(manifest, evidenceRoot) {
  const evidence = fileEvidence(
    evidenceRoot,
    manifest.fieldCrosswalkFile,
    manifest.fieldCrosswalkSha256
  );
  const parsed = evidence.exists ? readJsonIfExists(evidence.filePath) : null;
  const entries = parsed && Array.isArray(parsed.capabilities) ? parsed.capabilities : [];
  const signingErrors = [];
  if (Number(parsed?.schemaVersion) !== 1) signingErrors.push('FIELD_CROSSWALK_SCHEMA_INVALID');
  if (!String(parsed?.signedBy || '').trim()) signingErrors.push('FIELD_CROSSWALK_SIGNER_REQUIRED');
  if (!Number.isFinite(Date.parse(parsed?.signedAt || ''))) signingErrors.push('FIELD_CROSSWALK_SIGNED_AT_INVALID');
  if (Object.hasOwn(parsed || {}, 'signedApprovalSha256')
    && (!validSha256(parsed.signedApprovalSha256)
      || String(parsed.signedApprovalSha256) !== String(manifest.signedApprovalSha256 || ''))) {
    signingErrors.push('FIELD_CROSSWALK_APPROVAL_HASH_MISMATCH');
  }
  const contract = collectCapabilityContractStatus({ capabilities: entries });
  const expected = new Map(expectedCapabilities().map((item) => [item.coverageKey, item]));
  const allowedDispositions = new Set(['printed', 'remark', 'workflow_only', 'variant_selector', 'not_applicable']);
  const allowedConclusions = new Set(['dedicated_fields', 'remark_only', 'ordinary_layout', 'capture_only']);
  const allowedRequirements = new Set(['required', 'conditional', 'required_for_variant', 'hidden']);
  const expectedVariants = expectedTemplateVariants();
  const fieldErrors = [];
  entries.forEach((entry) => {
    const expectedCapability = expected.get(String(entry.coverageKey || '').trim());
    if (!expectedCapability) return;
    if (!allowedConclusions.has(String(entry.scenarioFieldConclusion || ''))) {
      fieldErrors.push({ coverageKey: entry.coverageKey, code: 'SCENARIO_FIELD_CONCLUSION_INVALID' });
    }
    if (!String(entry.officialInvoiceType || '').trim()) {
      fieldErrors.push({ coverageKey: entry.coverageKey, code: 'OFFICIAL_INVOICE_TYPE_REQUIRED' });
    }
    if (!Number.isInteger(Number(entry.sourcePage)) || Number(entry.sourcePage) < 1) {
      fieldErrors.push({ coverageKey: entry.coverageKey, code: 'SOURCE_PAGE_INVALID' });
    }
    const pageSize = entry.pageSizeMm && typeof entry.pageSizeMm === 'object' ? entry.pageSizeMm : {};
    if (!Number.isFinite(Number(pageSize.width)) || Number(pageSize.width) <= 0
      || !Number.isFinite(Number(pageSize.height)) || Number(pageSize.height) <= 0) {
      fieldErrors.push({ coverageKey: entry.coverageKey, code: 'PAGE_SIZE_INVALID' });
    }
    const regions = Array.isArray(entry.applicableRegions)
      ? entry.applicableRegions.map((value) => String(value || '').trim()).filter(Boolean)
      : [];
    if (!regions.length) fieldErrors.push({ coverageKey: entry.coverageKey, code: 'APPLICABLE_REGIONS_REQUIRED' });
    if (entry.coverage?.invoiceType === '出租车发票'
      && (regions.length !== 1 || regions[0] !== 'CN-32')) {
      fieldErrors.push({ coverageKey: entry.coverageKey, code: 'TAXI_REGION_CONTRACT_INVALID' });
    }
    if ((expectedCapability.templateVariants.length > 1 || entry.coverage?.invoiceType === '出租车发票')
      && !String(entry.selectionCondition || '').trim()) {
      fieldErrors.push({ coverageKey: entry.coverageKey, code: 'VARIANT_SELECTION_CONDITION_REQUIRED' });
    }
    if (!Array.isArray(entry.forbiddenFieldPaths)) {
      fieldErrors.push({ coverageKey: entry.coverageKey, code: 'FORBIDDEN_FIELDS_CONCLUSION_REQUIRED' });
    }
    const runtimeVariants = expectedVariants.filter((variant) => coverageKey(variant.coverage) === entry.coverageKey);
    const visibleFieldPaths = new Set(runtimeVariants.flatMap((variant) => (
      (variant.template.fields || []).map((field) => String(field.fieldPath || '').trim()).filter(Boolean)
    )));
    if (runtimeVariants.some((variant) => (
      Math.abs(Number(variant.template.page.width) - Number(pageSize.width)) > 0.001
      || Math.abs(Number(variant.template.page.height) - Number(pageSize.height)) > 0.001
    ))) {
      fieldErrors.push({ coverageKey: entry.coverageKey, code: 'PAGE_SIZE_RUNTIME_MISMATCH' });
    }
    const fields = Array.isArray(entry.fields) ? entry.fields : [];
    const fieldPaths = fields.map((field) => String(field.fieldPath || '').trim());
    const duplicates = Array.from(new Set(fieldPaths.filter((fieldPath, index) => (
      fieldPath && fieldPaths.indexOf(fieldPath) !== index
    ))));
    duplicates.forEach((fieldPath) => fieldErrors.push({
      coverageKey: entry.coverageKey,
      fieldPath,
      code: 'FIELD_MAPPING_DUPLICATE'
    }));
    fields.forEach((field) => {
      if (!String(field.fieldPath || '').trim()
        || !allowedDispositions.has(String(field.disposition || ''))
        || !allowedRequirements.has(String(field.requirement || ''))
        || !String(field.officialTarget || '').trim()) {
        fieldErrors.push({
          coverageKey: entry.coverageKey,
          fieldPath: String(field.fieldPath || ''),
          code: 'FIELD_MAPPING_INVALID'
        });
      }
      if (['printed', 'remark'].includes(String(field.disposition || ''))) {
        const coordinateFieldPath = String(field.coordinateFieldPath
          || (field.disposition === 'remark' ? 'form.remark' : field.fieldPath)
          || '').trim();
        if (!visibleFieldPaths.has(coordinateFieldPath)) {
          fieldErrors.push({
            coverageKey: entry.coverageKey,
            fieldPath: String(field.fieldPath || ''),
            coordinateFieldPath,
            code: 'COORDINATE_FIELD_PATH_NOT_VISIBLE'
          });
        }
      }
    });
    visibleFieldPaths.forEach((fieldPath) => {
      const mapping = fields.find((item) => item.fieldPath === fieldPath);
      if (!mapping) {
        fieldErrors.push({ coverageKey: entry.coverageKey, fieldPath, code: 'VISIBLE_FIELD_MAPPING_MISSING' });
      } else if (!['printed', 'remark'].includes(mapping.disposition)) {
        fieldErrors.push({ coverageKey: entry.coverageKey, fieldPath, code: 'VISIBLE_FIELD_DISPOSITION_INVALID' });
      }
    });
    const schemaFields = buildInvoiceSchema(expectedCapability.coverage).fields || [];
    schemaFields.filter((field) => field.sampleVisibility === 'workflow_only').forEach((field) => {
      const mapping = fields.find((item) => item.fieldPath === field.fieldPath);
      if (!mapping) {
        fieldErrors.push({
          coverageKey: entry.coverageKey,
          fieldPath: field.fieldPath,
          code: 'WORKFLOW_ONLY_MAPPING_MISSING'
        });
      } else if (mapping.disposition !== 'workflow_only' || mapping.requirement !== 'hidden') {
        fieldErrors.push({
          coverageKey: entry.coverageKey,
          fieldPath: field.fieldPath,
          code: 'WORKFLOW_ONLY_CONCLUSION_INVALID'
        });
      }
    });
    const blockingFields = schemaFields
      .filter((field) => field.requiredLevel === 'blocking');
    blockingFields.forEach((field) => {
      const mapping = fields.find((item) => item.fieldPath === field.fieldPath);
      if (!mapping) {
        fieldErrors.push({
          coverageKey: entry.coverageKey,
          fieldPath: field.fieldPath,
          code: 'BLOCKING_FIELD_MAPPING_MISSING'
        });
      } else if (field.sampleVisibility === 'variant_selector' && mapping.disposition !== 'variant_selector') {
        fieldErrors.push({
          coverageKey: entry.coverageKey,
          fieldPath: field.fieldPath,
          code: 'VARIANT_SELECTOR_DISPOSITION_INVALID'
        });
      } else if (field.sampleVisibility === 'workflow_only' && mapping.disposition !== 'workflow_only') {
        fieldErrors.push({
          coverageKey: entry.coverageKey,
          fieldPath: field.fieldPath,
          code: 'WORKFLOW_ONLY_DISPOSITION_INVALID'
        });
      } else if (field.sampleVisibility !== 'workflow_only' && mapping.disposition === 'workflow_only') {
        fieldErrors.push({
          coverageKey: entry.coverageKey,
          fieldPath: field.fieldPath,
          code: 'WORKFLOW_ONLY_DISPOSITION_INVALID'
        });
      } else if (mapping.disposition === 'not_applicable') {
        fieldErrors.push({
          coverageKey: entry.coverageKey,
          fieldPath: field.fieldPath,
          code: 'BLOCKING_FIELD_NOT_APPLICABLE'
        });
      }
    });
  });
  return {
    ok: evidence.sha256Matches && contract.ok && signingErrors.length === 0 && fieldErrors.length === 0,
    evidence,
    contract,
    signingErrors,
    fieldErrors
  };
}

function collectHumanAttestationStatus(manifest = {}) {
  const attestation = manifest.humanAttestation && typeof manifest.humanAttestation === 'object'
    ? manifest.humanAttestation
    : {};
  const expected = {
    attestedContentSha256: attestationContentSha256(manifest),
    fieldCrosswalkSha256: String(manifest.fieldCrosswalkSha256 || ''),
    coordinatesIndexSha256: coordinatesIndexSha256(manifest),
    signedApprovalSha256: String(manifest.signedApprovalSha256 || '')
  };
  const errors = [];
  if (attestation.kind !== 'tax_owner_hash_attestation') {
    errors.push('HUMAN_ATTESTATION_KIND_INVALID');
  }
  if (!String(attestation.signedBy || '').trim()) errors.push('HUMAN_ATTESTATION_SIGNER_REQUIRED');
  if (!Number.isFinite(Date.parse(attestation.signedAt || ''))) {
    errors.push('HUMAN_ATTESTATION_SIGNED_AT_INVALID');
  }
  Object.entries(expected).forEach(([key, value]) => {
    if (!validSha256(attestation[key]) || String(attestation[key]) !== value) {
      errors.push(`HUMAN_ATTESTATION_${key.replace(/Sha256$/, '').replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}_MISMATCH`);
    }
  });
  return { ok: errors.length === 0, errors, attestation, expected };
}

function collectManifestEvidenceStatus(manifest, evidenceRoot, options = {}) {
  const capabilities = collectCapabilityContractStatus(manifest);
  const fieldCrosswalk = collectFieldCrosswalkStatus(manifest, evidenceRoot);
  const signedApproval = fileEvidence(
    evidenceRoot,
    manifest.signedApprovalFile,
    manifest.signedApprovalSha256
  );
  const signedApprovalIsPdf = /\.pdf$/i.test(String(manifest.signedApprovalFile || ''))
    && signedApproval.exists
    && fs.readFileSync(signedApproval.filePath).subarray(0, 5).toString('ascii') === '%PDF-';
  const humanAttestation = collectHumanAttestationStatus(manifest);
  const computedBundleSha256 = evidenceBundleSha256(manifest);
  const declaredBundleSha256 = String(manifest.evidenceBundleSha256 || '');
  const bundleSha256Matches = validSha256(declaredBundleSha256)
    && declaredBundleSha256 === computedBundleSha256;
  const bundleAccepted = bundleSha256Matches
    || (options.allowMissingBundleSha256 === true && !declaredBundleSha256);
  const evidenceClassOk = manifest.evidenceClass === OFFICIAL_EVIDENCE_CLASS;
  const candidateFormatRejected = isCandidateEvidenceManifest(manifest);
  const externalTrustAnchorRequired = isProductionSampleOnly()
    && options.skipExternalTrustAnchorForPackaging !== true;
  const externalTrustAnchor = String(process.env.OFFICIAL_SAMPLE_BUNDLE_SHA256 || '').trim();
  const externalTrustAnchorMatches = !externalTrustAnchorRequired
    || (validSha256(externalTrustAnchor) && externalTrustAnchor === computedBundleSha256);
  const officialAttestationPassed = fieldCrosswalk.ok
    && signedApproval.sha256Matches
    && signedApprovalIsPdf
    && humanAttestation.ok
    && bundleAccepted
    && externalTrustAnchorMatches;
  return {
    ok: evidenceClassOk
      && !candidateFormatRejected
      && capabilities.ok
      && fieldCrosswalk.ok
      && signedApproval.sha256Matches
      && signedApprovalIsPdf
      && officialAttestationPassed,
    evidenceClass: String(manifest.evidenceClass || ''),
    evidenceClassOk,
    candidateFormatRejected,
    capabilities,
    fieldCrosswalk,
    signedApproval,
    signedApprovalIsPdf,
    humanAttestation,
    declaredBundleSha256,
    computedBundleSha256,
    bundleSha256Matches,
    bundleAccepted,
    externalTrustAnchorRequired,
    externalTrustAnchor,
    externalTrustAnchorMatches,
    officialAttestationPassed
  };
}

function collectOfficialCompareStatus(options = {}) {
  const localCoordinateCoverage = collectLocalCoordinateCoverageStatus();
  const missingLocalCoordinateCoverage = localCoordinateCoverage.filter((item) => !item.ok);
  const missingLocalCoordinateCount = missingLocalCoordinateCoverage.reduce((sum, item) => (
    sum + item.missingLocalCoordinates.length + item.invalidLocalCoordinates.length
  ), 0);
  const initialCoordinateGate = collectCoordinateGateStatus();
  const configuredManifestPath = String(options.manifestPath || process.env.OFFICIAL_SAMPLE_MANIFEST_FILE || '').trim();
  const productionSampleOnly = isProductionSampleOnly();
  const initialLocalBackgroundIssues = collectLocalBackgroundIssues();
  const initialVariantBackgroundIssues = collectVariantBackgroundIssues();
  const initialVariantBackgroundAssets = collectVariantBackgroundAssetStatus(initialVariantBackgroundIssues);
  if (productionSampleOnly && !configuredManifestPath) {
    return {
      status: 'not_configured',
      ok: false,
      localCoordinateCoverage,
      missingLocalCoordinateCoverage,
      missingLocalCoordinateCount,
      localBackgroundIssues: initialLocalBackgroundIssues,
      variantBackgroundIssues: initialVariantBackgroundIssues,
      variantBackgroundAssets: initialVariantBackgroundAssets,
      ...initialCoordinateGate,
      officialAttestationPassed: false,
      message: '生产样票版必须显式配置 OFFICIAL_SAMPLE_MANIFEST_FILE，禁止回退测试清单'
    };
  }
  const manifestPath = path.resolve(configuredManifestPath || defaultManifestPath);
  const manifest = readJsonIfExists(manifestPath);
  if (!manifest) {
    return {
      status: 'not_configured',
      ok: false,
      localCoordinateCoverage,
      missingLocalCoordinateCoverage,
      missingLocalCoordinateCount,
      localBackgroundIssues: initialLocalBackgroundIssues,
      variantBackgroundIssues: initialVariantBackgroundIssues,
      variantBackgroundAssets: initialVariantBackgroundAssets,
      ...initialCoordinateGate,
      officialAttestationPassed: false,
      message: 'official template manifest is missing'
    };
  }
  const evidenceRoot = path.dirname(manifestPath);
  if (Number(manifest.schemaVersion) !== OFFICIAL_MANIFEST_VERSION
    || manifest.evidenceClass !== OFFICIAL_EVIDENCE_CLASS
    || isCandidateEvidenceManifest(manifest)
    || !Array.isArray(manifest.capabilities)
    || !Array.isArray(manifest.templates)) {
    return {
      status: 'manifest_version_invalid',
      ok: false,
      sourceId: manifest.sourceId,
      schemaVersion: manifest.schemaVersion || null,
      expectedSchemaVersion: OFFICIAL_MANIFEST_VERSION,
      localCoordinateCoverage,
      missingLocalCoordinateCoverage,
      missingLocalCoordinateCount,
      localBackgroundIssues: initialLocalBackgroundIssues,
      variantBackgroundIssues: initialVariantBackgroundIssues,
      variantBackgroundAssets: initialVariantBackgroundAssets,
      ...initialCoordinateGate,
      officialAttestationPassed: false,
      message: '官方样票证据清单必须使用 v2、evidenceClass=official_signed，且不得使用候选证据格式'
    };
  }
  const expected = expectedTemplateVariants();
  const expectedKeys = expectedTemplateReports().map((template) => template.key);
  const suppliedKeys = Array.from(new Set(manifest.templates.map((entry) => String(entry.templateKey || '')).filter(Boolean)));
  const missingTemplateKeys = expectedKeys.filter((key) => !suppliedKeys.includes(key));
  const unexpectedTemplateKeys = suppliedKeys.filter((key) => !expectedKeys.includes(key));
  const expectedVariantKeys = expected.map(templateVariantKey);
  const suppliedVariantKeys = manifest.templates.map(templateVariantKey);
  const duplicateVariantKeys = Array.from(new Set(suppliedVariantKeys.filter((key, index) => (
    key && suppliedVariantKeys.indexOf(key) !== index
  ))));
  const missingVariantKeys = expectedVariantKeys.filter((key) => !suppliedVariantKeys.includes(key));
  const unexpectedVariantKeys = suppliedVariantKeys.filter((key) => key && !expectedVariantKeys.includes(key));
  const manifestEvidence = collectManifestEvidenceStatus(manifest, evidenceRoot, options);
  const expectedCoverageKeys = manifestEvidence.capabilities.expectedKeys;
  const suppliedCoverageKeys = manifestEvidence.capabilities.suppliedKeys;
  const duplicateCoverageKeys = manifestEvidence.capabilities.duplicateKeys;
  const missingCoverageKeys = manifestEvidence.capabilities.missing;
  const unexpectedCoverageKeys = manifestEvidence.capabilities.unexpected;
  const invalidVariantEntries = suppliedVariantKeys.filter((key) => !key).length;
  const invalidCoverageEntries = manifestEvidence.capabilities.invalidKeys.length;
  const entries = new Map(manifest.templates.map((entry) => [templateVariantKey(entry), entry]));
  const templateCoverageMismatches = [];
  const templates = expected
    .filter((item) => entries.has(templateVariantKey(item)))
    .map((item) => {
      const entry = entries.get(templateVariantKey(item));
      if (coverageKey(entry.coverage) !== coverageKey(item.coverage)) {
        templateCoverageMismatches.push(templateVariantKey(item));
      }
      return collectTemplateEvidenceStatus(entry, item, evidenceRoot, manifest);
    });
  const localBackgroundIssues = collectLocalBackgroundIssues(templates);
  const variantBackgroundIssues = collectVariantBackgroundIssues(templates);
  const variantBackgroundAssets = collectVariantBackgroundAssetStatus(variantBackgroundIssues);
  const coordinateGate = collectCoordinateGateStatus(templates);
  const acceptanceFixtures = collectAcceptanceFixtureStatus(manifest, evidenceRoot);
  const coordinateResults = templates.map((item) => item.coordinateCompare);
  const coordinateCompare = {
    ok: coordinateResults.length === expected.length && coordinateResults.every((item) => item.ok),
    coordinateUnit: 'mm',
    toleranceMm: 0.5,
    expectedCount: coordinateResults.reduce((sum, item) => sum + Number(item.expectedCount || 0), 0),
    benchmarkCount: coordinateResults.reduce((sum, item) => sum + Number(item.benchmarkCount || 0), 0),
    maxErrorMm: coordinateResults.reduce((max, item) => Math.max(max, Number(item.maxErrorMm || 0)), 0),
    missing: coordinateResults.flatMap((item) => item.missing || []),
    errors: coordinateResults.flatMap((item) => item.errors || [])
  };
  const ok = expected.length === EXPECTED_TEMPLATE_VARIANT_COUNT
    && new Set(expectedVariantKeys).size === EXPECTED_TEMPLATE_VARIANT_COUNT
    && manifest.templates.length === EXPECTED_TEMPLATE_VARIANT_COUNT
    && manifestEvidence.ok
    && duplicateVariantKeys.length === 0
    && invalidVariantEntries === 0
    && missingTemplateKeys.length === 0
    && unexpectedTemplateKeys.length === 0
    && missingVariantKeys.length === 0
    && unexpectedVariantKeys.length === 0
    && templateCoverageMismatches.length === 0
    && missingLocalCoordinateCoverage.length === 0
    && coordinateGate.geometryComplete
    && coordinateGate.legacyUnverifiedCoordinateCount === 0
    && coordinateGate.candidateCoordinateCount === 0
    && coordinateGate.agentApprovedCoordinateCount === coordinateGate.expectedVisibleCoordinateCount
    && localBackgroundIssues.length === 0
    && variantBackgroundIssues.length === 0
    && templates.length === expected.length
    && templates.every((item) => item.ok)
    && acceptanceFixtures.ok;
  const first = templates[0] || {};
  return {
    status: ok ? 'passed' : 'different',
    ok,
    sourceId: manifest.sourceId,
    schemaVersion: OFFICIAL_MANIFEST_VERSION,
    expectedTemplateKeys: expectedKeys,
    suppliedTemplateKeys: suppliedKeys,
    duplicateTemplateKeys: duplicateVariantKeys,
    missingTemplateKeys,
    unexpectedTemplateKeys,
    expectedVariants: expected.map(({ template, ...item }) => item),
    suppliedVariantKeys,
    duplicateVariantKeys,
    missingVariantKeys,
    unexpectedVariantKeys,
    expectedCoverageKeys,
    suppliedCoverageKeys,
    duplicateCoverageKeys,
    missingCoverageKeys,
    unexpectedCoverageKeys,
    invalidVariantEntries,
    invalidCoverageEntries,
    templateCoverageMismatches,
    localCoordinateCoverage,
    missingLocalCoordinateCoverage,
    missingLocalCoordinateCount,
    localBackgroundIssues,
    variantBackgroundIssues,
    variantBackgroundAssets,
    ...coordinateGate,
    officialAttestationPassed: manifestEvidence.officialAttestationPassed,
    templates,
    acceptanceFixtures,
    manifestEvidence,
    coordinateCompare,
    sourceUrl: first.source && first.source.sourceUrl || '',
    downloadedAt: first.source && first.source.downloadedAt || '',
    sourceVerified: templates.length === expected.length && templates.every((item) => item.source.ok),
    fileExists: templates.length === expected.length && templates.every((item) => item.officialFile.exists),
    renderedImageExists: templates.length === expected.length && templates.every((item) => item.renderedImage.exists),
    sha256Matches: templates.length === expected.length && templates.every((item) => (
      item.officialFile.sha256Matches && item.renderedImage.sha256Matches
    )),
    localImage: first.localImage || localDigitalTemplatePath,
    renderedImage: first.renderedImage && first.renderedImage.filePath || '',
    message: ok
      ? '35个产品能力、36个模板变体及36个非空验收样例的签字证据已通过'
      : '官方样票证据未覆盖35个产品能力和36个模板变体，或签字、哈希、坐标、像素、非空字段校验未通过'
  };
}

function samplePreview(type) {
  return {
    invoiceType: type.key,
    layoutTemplate: type.group,
    businessScenario: 'normal',
    buyer: { companyName: '测试购买方', taxNumber: '913200000000000000' },
    seller: { companyName: '测试销售方', taxNumber: '913200000000000001' },
    items: [
      { name: '服务费A', specification: '', unit: '项', quantity: '1', unitPrice: '100.00', amount: '100.00', taxAmount: '6.00' },
      { name: '服务费B', specification: '', unit: '项', quantity: '2', unitPrice: '50.00', amount: '100.00', taxAmount: '6.00' }
    ],
    totalWithoutTax: '200.00',
    totalTax: '12.00',
    totalAmount: '212.00',
    special: {},
    transport: {},
    scenarioFields: {}
  };
}

function collectSampleTemplateStatus() {
  const issues = listSampleTemplateIssues();
  const officialCompare = collectOfficialCompareStatus();
  const localCoordinateCoverage = officialCompare.localCoordinateCoverage || collectLocalCoordinateCoverageStatus();
  const missingLocalCoordinateCoverage = localCoordinateCoverage.filter((item) => !item.ok);
  const localBackgroundIssues = officialCompare.localBackgroundIssues || collectLocalBackgroundIssues();
  const variantBackgroundIssues = officialCompare.variantBackgroundIssues || collectVariantBackgroundIssues();
  const variantBackgroundAssets = officialCompare.variantBackgroundAssets
    || collectVariantBackgroundAssetStatus(variantBackgroundIssues);
  const variantRuntimeAssets = collectVariantRuntimeAssetStatus();
  const templates = listSampleTemplateReport().map((template) => {
    const officialBackgroundOk = !localBackgroundIssues.some((item) => item.templateKey === template.key);
    const runtimeBackgroundOk = assetExists(template.imagePath);
    return {
      ...template,
      assetExists: runtimeBackgroundOk,
      runtimeBackgroundOk,
      officialBackgroundOk,
      backgroundOk: officialBackgroundOk,
      warning: !runtimeBackgroundOk
        ? '底图缺失，将回退 WXML 样票'
        : (officialBackgroundOk ? '' : `运行底图可用，但不是正式官方证据：${(template.backgroundReasons || []).join(', ')}`)
    };
  });
  const types = getAllTypes().map((type) => {
    const preview = samplePreview(type);
    const template = getSampleTemplate(preview);
    const schema = buildInvoiceSchema({
      invoiceType: type.key,
      businessScenario: preview.businessScenario || 'normal'
    });
    const schemaPaths = new Set((schema.fields || []).map((field) => field.fieldPath));
    const templatePaths = new Set((template.fields || []).map((field) => field.fieldPath));
    const aliasTargets = new Set(Object.entries(template.fieldAliases || {})
      .filter(([sourcePath]) => isInvoiceSchemaFieldPath([...schemaPaths], sourcePath))
      .map(([, targetPath]) => targetPath));
    const unaligned = [...templatePaths].filter((fieldPath) => (
      !isInvoiceSchemaFieldPath([...schemaPaths], fieldPath)
      && !isTemplateOnlyFieldPath(fieldPath)
      && !aliasTargets.has(fieldPath)
    ));
    return {
      invoiceType: type.key,
      templateKey: template.key,
      variantKey: template.variantKey,
      contractSha256: templateContractSha256(template),
      imagePath: template.imagePath,
      assetExists: assetExists(template.imagePath),
      fieldCount: template.fields.length,
      templateFields: template.fields.map(({ fieldPath, label, x, y, w, h, inputType }) => ({
        fieldPath,
        label,
        x,
        y,
        w,
        h,
        inputType
      })),
      unalignedFields: unaligned
    };
  });
  const internalOk = issues.length === 0
    && templates.every((template) => template.runtimeBackgroundOk)
    && types.every((type) => type.unalignedFields.length === 0)
    && missingLocalCoordinateCoverage.length === 0;
  return {
    ok: internalOk && officialCompare.ok,
    internalOk,
    generatedAt: new Date().toISOString(),
    issues,
    localBackgroundIssues,
    variantBackgroundIssues,
    variantBackgroundAssets,
    variantRuntimeAssets,
    localCoordinateCoverage,
    missingLocalCoordinateCoverage,
    geometryComplete: officialCompare.geometryComplete,
    expectedVisibleCoordinateCount: officialCompare.expectedVisibleCoordinateCount,
    legacyUnverifiedCoordinateCount: officialCompare.legacyUnverifiedCoordinateCount,
    candidateCoordinateCount: officialCompare.candidateCoordinateCount,
    generatedVisualApprovedCoordinateCount: officialCompare.generatedVisualApprovedCoordinateCount,
    agentApprovedCoordinateCount: officialCompare.agentApprovedCoordinateCount,
    officialAttestationPassed: officialCompare.officialAttestationPassed,
    officialCompare,
    templates,
    types
  };
}

module.exports = {
  OFFICIAL_EVIDENCE_CLASS,
  attestationContentSha256,
  comparePngEvidence,
  comparePngPixels,
  collectAcceptanceFixtureStatus,
  collectCapabilityContractStatus,
  collectCoordinateCompareStatus,
  collectCoordinateProvenanceStatus,
  collectOfficialCompareStatus,
  collectSampleTemplateStatus,
  coordinatesIndexSha256,
  evidenceBundleSha256,
  expectedCapabilities,
  expectedTemplateVariants,
  isCandidateEvidenceManifest,
  officialEvidenceReference,
  resolveSampleTemplateRef,
  resolveOfficialEvidenceFile,
  templateContractSha256
};
