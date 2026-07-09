'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { chromium } = require('playwright');

const repositoryRoot = path.resolve(__dirname, '..', '..');
const SHA256 = /^[a-f0-9]{64}$/i;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CANDIDATE_FILE = 'coordinates.candidate.json';
const OVERLAY_FILE = 'coordinate-overlay.png';
const REPORT_FILE = 'coordinate-report.json';

function inside(parent, target) {
  const relative = path.relative(parent, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`)
    && relative !== '..'
    && !path.isAbsolute(relative));
}

function assertAbsoluteExternal(input, label) {
  const value = String(input || '').trim();
  if (!path.isAbsolute(value)) throw new Error(`${label}必须是绝对路径`);
  const resolved = path.resolve(value);
  if (inside(repositoryRoot, resolved)) throw new Error(`${label}必须位于代码仓库外`);
  return resolved;
}

function inputFile(input, label) {
  const resolved = assertAbsoluteExternal(input, label);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`${label}不存在或不是文件`);
  }
  const real = fs.realpathSync(resolved);
  if (inside(repositoryRoot, real)) throw new Error(`${label}不得通过链接指向代码仓库`);
  return real;
}

function outputFile(input, label) {
  const resolved = assertAbsoluteExternal(input, label);
  if (fs.existsSync(resolved)) throw new Error(`${label}已存在，拒绝覆盖`);
  const parent = path.dirname(resolved);
  if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
    throw new Error(`${label}的父目录不存在`);
  }
  if (inside(repositoryRoot, fs.realpathSync(parent))) {
    throw new Error(`${label}的父目录不得通过链接指向代码仓库`);
  }
  return resolved;
}

function outputDirectory(input) {
  const resolved = assertAbsoluteExternal(input, '--output-dir');
  if (fs.existsSync(resolved)) throw new Error('--output-dir 已存在，拒绝覆盖');
  const parent = path.dirname(resolved);
  if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
    throw new Error('--output-dir 的父目录不存在');
  }
  if (inside(repositoryRoot, fs.realpathSync(parent))) {
    throw new Error('--output-dir 的父目录不得通过链接指向代码仓库');
  }
  return resolved;
}

function inputDirectory(input, label) {
  const resolved = assertAbsoluteExternal(input, label);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`${label}不存在或不是目录`);
  }
  const real = fs.realpathSync(resolved);
  if (inside(repositoryRoot, real)) throw new Error(`${label}不得通过链接指向代码仓库`);
  return real;
}

function officialReferenceFor(root, file, label) {
  const relative = path.relative(root, file).replace(/\\/g, '/');
  const segments = relative.split('/');
  if (!relative.startsWith('official/')
    || path.isAbsolute(relative)
    || relative.includes('\\')
    || segments.some((segment) => !segment || segment === '.' || segment === '..')
    || segments.some((segment) => segment.toLowerCase().includes('candidate'))) {
    throw new Error(`${label}必须位于证据根目录 official/ 下，且路径不得包含 candidate`);
  }
  return relative;
}

function readJson(filePath, label) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`${label}不是有效 JSON：${error.message}`);
  }
  if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
    throw new Error(`${label}必须是 JSON 对象`);
  }
  return parsed;
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function writeJsonExclusive(filePath, value) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
}

function readPngSize(filePath) {
  const buffer = fs.readFileSync(filePath);
  if (buffer.length < 24
    || !buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
    || buffer.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('--png 不是有效 PNG');
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!width || !height || width * height > 100_000_000) {
    throw new Error('--png 尺寸无效或过大');
  }
  return { width, height };
}

function requiredText(value, label) {
  const result = String(value || '').trim();
  if (!result) throw new Error(`${label}不能为空`);
  return result;
}

function requiredIsoDate(value, label) {
  const result = requiredText(value, label);
  if (!Number.isFinite(Date.parse(result))) throw new Error(`${label}不是有效时间`);
  return result;
}

function requiredPageSize(value) {
  const width = Number(value?.width);
  const height = Number(value?.height);
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new Error('annotations.pageSizeMm 必须包含正数 width/height');
  }
  return { width, height };
}

function variantKey(value = {}) {
  return `${String(value.templateKey || '').trim()}::${String(value.variantKey || '').trim()}`;
}

function expectedCoordinateFields(contract, coverageKey, selectedVariantKey) {
  if (Number(contract.schemaVersion) !== 1) throw new Error('字段交叉表 schemaVersion 必须为 1');
  const capabilities = Array.isArray(contract.capabilities) ? contract.capabilities : [];
  const capability = capabilities.find((item) => String(item.coverageKey || '').trim() === coverageKey);
  if (!capability) throw new Error(`字段合同不存在能力：${coverageKey}`);
  const variants = Array.isArray(capability.templateVariants) ? capability.templateVariants : [];
  if (!variants.some((item) => variantKey(item) === selectedVariantKey)) {
    throw new Error(`字段合同能力未覆盖变体：${selectedVariantKey}`);
  }
  const allowed = new Set(['printed', 'remark', 'workflow_only', 'variant_selector', 'not_applicable']);
  const fields = Array.isArray(capability.fields) ? capability.fields : [];
  if (!fields.length) throw new Error(`字段合同能力没有字段：${coverageKey}`);
  const coordinateFields = [];
  fields.forEach((field) => {
    const disposition = String(field.disposition || '').trim();
    if (!allowed.has(disposition)) throw new Error(`字段合同 disposition 无效：${field.fieldPath || '(空字段)'}`);
    if (!['printed', 'remark'].includes(disposition)) return;
    const fallback = disposition === 'remark' ? 'form.remark' : field.fieldPath;
    coordinateFields.push(requiredText(field.coordinateFieldPath || fallback, 'contract.fields[].fieldPath'));
  });
  return {
    fieldPaths: Array.from(new Set(coordinateFields)),
    pageSizeMm: requiredPageSize(capability.pageSizeMm)
  };
}

function coordinateReport(annotations, expectedFields, pngSize, pageSizeMm) {
  const input = Array.isArray(annotations.coordinates) ? annotations.coordinates : [];
  const suppliedKeys = input.map((item) => String(item?.fieldPath || '').trim());
  const duplicateFieldPaths = Array.from(new Set(suppliedKeys.filter((fieldPath, index) => (
    fieldPath && suppliedKeys.indexOf(fieldPath) !== index
  ))));
  const expected = new Set(expectedFields);
  const supplied = new Set(suppliedKeys.filter(Boolean));
  const missing = expectedFields.filter((fieldPath) => !supplied.has(fieldPath));
  const unexpected = Array.from(supplied).filter((fieldPath) => !expected.has(fieldPath));
  const errors = [];
  const coordinates = input.map((item) => {
    const fieldPath = String(item?.fieldPath || '').trim();
    if (!fieldPath) errors.push({ fieldPath: '', code: 'COORDINATE_FIELD_PATH_REQUIRED' });
    const pixelRect = item?.pixelRect && typeof item.pixelRect === 'object' ? item.pixelRect : {};
    const normalizedPixelRect = {};
    let valid = true;
    ['x', 'y', 'w', 'h'].forEach((dimension) => {
      const number = Number(pixelRect[dimension]);
      if (!Number.isFinite(number) || number < 0 || (['w', 'h'].includes(dimension) && number <= 0)) {
        errors.push({ fieldPath, dimension, code: 'COORDINATE_PIXEL_RECT_INVALID' });
        valid = false;
        return;
      }
      normalizedPixelRect[dimension] = number;
    });
    if (valid && (normalizedPixelRect.x + normalizedPixelRect.w > pngSize.width
      || normalizedPixelRect.y + normalizedPixelRect.h > pngSize.height)) {
      errors.push({ fieldPath, code: 'COORDINATE_PIXEL_RECT_OUT_OF_BOUNDS' });
      valid = false;
    }
    if (!valid) return { fieldPath, pixelRect: normalizedPixelRect };
    const scale = (value, pixels, millimetres) => (
      Math.round((value / pixels) * millimetres * 1000) / 1000
    );
    return {
      fieldPath,
      pixelRect: normalizedPixelRect,
      x: scale(normalizedPixelRect.x, pngSize.width, pageSizeMm.width),
      y: scale(normalizedPixelRect.y, pngSize.height, pageSizeMm.height),
      w: scale(normalizedPixelRect.w, pngSize.width, pageSizeMm.width),
      h: scale(normalizedPixelRect.h, pngSize.height, pageSizeMm.height)
    };
  });
  const validation = {
    ok: missing.length === 0
      && unexpected.length === 0
      && duplicateFieldPaths.length === 0
      && errors.length === 0
      && coordinates.length > 0,
    expectedCount: expectedFields.length,
    suppliedCount: coordinates.length,
    missing,
    unexpected,
    duplicateFieldPaths,
    errors
  };
  return { coordinates, validation };
}

async function renderOverlay(pngFile, pngSize, coordinates, outputPath) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: pngSize });
    const background = fs.readFileSync(pngFile).toString('base64');
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.evaluate(({ background, pngSize, coordinates }) => {
      document.body.style.margin = '0';
      const root = document.createElement('div');
      Object.assign(root.style, {
        position: 'relative', width: `${pngSize.width}px`, height: `${pngSize.height}px`, overflow: 'hidden'
      });
      const image = document.createElement('img');
      image.src = `data:image/png;base64,${background}`;
      Object.assign(image.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
      root.appendChild(image);
      coordinates.forEach((coordinate, index) => {
        const rect = coordinate.pixelRect || {};
        if (![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite)) return;
        const box = document.createElement('div');
        box.title = coordinate.fieldPath;
        box.textContent = String(index + 1);
        Object.assign(box.style, {
          position: 'absolute', left: `${rect.x}px`, top: `${rect.y}px`,
          width: `${rect.w}px`, height: `${rect.h}px`, boxSizing: 'border-box',
          border: '2px solid #e11d48', color: '#fff', background: 'rgba(225,29,72,.18)',
          font: 'bold 10px sans-serif', lineHeight: '12px', overflow: 'hidden'
        });
        root.appendChild(box);
      });
      document.body.appendChild(root);
    }, { background, pngSize, coordinates });
    await page.waitForFunction(() => document.querySelector('img')?.complete === true);
    await page.screenshot({ path: outputPath, type: 'png', clip: { x: 0, y: 0, ...pngSize } });
  } finally {
    await browser.close();
  }
}

async function createCandidate(options) {
  const pngFile = inputFile(options.png, '--png');
  const contractFile = inputFile(options.contract, '--contract');
  const annotationsFile = inputFile(options.annotations, '--annotations');
  const finalOutputDir = outputDirectory(options.outputDir);
  const annotations = readJson(annotationsFile, '--annotations');
  const contract = readJson(contractFile, '--contract');
  if (Number(annotations.schemaVersion) !== 1) throw new Error('annotations.schemaVersion 必须为 1');

  const coverageKey = requiredText(annotations.coverageKey, 'annotations.coverageKey');
  const templateKey = requiredText(annotations.templateKey, 'annotations.templateKey');
  const variant = requiredText(annotations.variantKey, 'annotations.variantKey');
  const selectedVariantKey = `${templateKey}::${variant}`;
  const annotator = requiredText(annotations.annotator, 'annotations.annotator');
  const annotatorAgentTaskId = requiredText(
    annotations.annotatorAgentTaskId,
    'annotations.annotatorAgentTaskId'
  );
  const annotatedAt = requiredIsoDate(annotations.annotatedAt, 'annotations.annotatedAt');
  const pageSizeMm = requiredPageSize(annotations.pageSizeMm);
  const pngSize = readPngSize(pngFile);
  const normalizedPngSha256 = sha256File(pngFile);
  if (String(annotations.normalizedPngSha256 || '').toLowerCase() !== normalizedPngSha256) {
    throw new Error('annotations.normalizedPngSha256 与 PNG 不一致');
  }
  const fieldCrosswalkSha256 = sha256File(contractFile);
  if (String(annotations.fieldCrosswalkSha256 || '').toLowerCase() !== fieldCrosswalkSha256) {
    throw new Error('annotations.fieldCrosswalkSha256 与字段交叉表不一致');
  }
  const expected = expectedCoordinateFields(contract, coverageKey, selectedVariantKey);
  if (Math.abs(pageSizeMm.width - expected.pageSizeMm.width) > 0.001
    || Math.abs(pageSizeMm.height - expected.pageSizeMm.height) > 0.001) {
    throw new Error('annotations.pageSizeMm 与字段合同不一致');
  }
  const expectedFields = expected.fieldPaths;
  const { coordinates, validation } = coordinateReport(annotations, expectedFields, pngSize, pageSizeMm);
  const candidate = {
    artifactKind: 'sample_evidence_candidate',
    candidateVersion: 1,
    status: 'unsigned',
    coverageKey,
    templateKey,
    variantKey: variant,
    normalizedPngSha256,
    normalizedPngSize: pngSize,
    annotatorRecordSha256: sha256File(annotationsFile),
    fieldCrosswalkSha256,
    expectedFieldPaths: expectedFields,
    pageSizeMm,
    annotator,
    annotatorAgentTaskId,
    annotatedAt,
    coordinates,
    validation
  };

  const temporaryDir = `${finalOutputDir}.tmp-${process.pid}-${Date.now()}`;
  fs.mkdirSync(temporaryDir);
  try {
    const candidateFile = path.join(temporaryDir, CANDIDATE_FILE);
    const overlayFile = path.join(temporaryDir, OVERLAY_FILE);
    writeJsonExclusive(candidateFile, candidate);
    await renderOverlay(pngFile, pngSize, coordinates, overlayFile);
    const report = {
      artifactKind: 'sample_coordinate_review_report',
      reportVersion: 1,
      candidateFile: CANDIDATE_FILE,
      candidateSha256: sha256File(candidateFile),
      overlayFile: OVERLAY_FILE,
      overlaySha256: sha256File(overlayFile),
      ...validation
    };
    writeJsonExclusive(path.join(temporaryDir, REPORT_FILE), report);
    fs.renameSync(temporaryDir, finalOutputDir);
    return {
      ok: validation.ok,
      outputDir: finalOutputDir,
      candidateFile: path.join(finalOutputDir, CANDIDATE_FILE),
      overlayFile: path.join(finalOutputDir, OVERLAY_FILE),
      reportFile: path.join(finalOutputDir, REPORT_FILE),
      validation
    };
  } catch (error) {
    fs.rmSync(temporaryDir, { recursive: true, force: true });
    throw error;
  }
}

function finalizeCandidate(options) {
  const candidateFile = inputFile(options.candidate, '--candidate');
  const reviewFile = inputFile(options.review, '--review');
  const annotatorRecordFile = inputFile(options.annotations, '--annotations');
  const overlayFile = inputFile(options.overlay, '--overlay');
  const evidenceRoot = inputDirectory(options.evidenceRoot, '--evidence-root');
  const finalOutputFile = outputFile(options.output, '--output');
  const realOutputParent = fs.realpathSync(path.dirname(finalOutputFile));
  if (!inside(evidenceRoot, realOutputParent)) {
    throw new Error('--output 的父目录必须真实位于证据根目录内');
  }
  const outputReference = officialReferenceFor(
    evidenceRoot,
    path.join(realOutputParent, path.basename(finalOutputFile)),
    '--output'
  );
  const annotatorRecordReference = officialReferenceFor(evidenceRoot, annotatorRecordFile, '--annotations');
  const reviewerRecordReference = officialReferenceFor(evidenceRoot, reviewFile, '--review');
  const overlayReference = officialReferenceFor(evidenceRoot, overlayFile, '--overlay');
  const candidate = readJson(candidateFile, '--candidate');
  const review = readJson(reviewFile, '--review');
  const forbiddenCandidateKeys = [
    'schemaVersion', 'evidenceBundleSha256', 'signedBy', 'signedAt', 'reviewedBy', 'reviewedAt',
    'decision', 'measurementMethod', 'coordinateUnit', 'generatedBy', 'reviewerAgentTaskId', 'reviewSha256'
  ];
  if (candidate.artifactKind !== 'sample_evidence_candidate'
    || Number(candidate.candidateVersion) !== 1
    || candidate.status !== 'unsigned'
    || forbiddenCandidateKeys.some((key) => Object.hasOwn(candidate, key))) {
    throw new Error('候选文件类型或隔离标记无效');
  }
  if (candidate.validation?.ok !== true || !Array.isArray(candidate.coordinates) || !candidate.coordinates.length) {
    throw new Error('候选坐标尚未通过完整性校验');
  }
  const actualCandidateSha256 = sha256File(candidateFile);
  if (!SHA256.test(String(review.candidateSha256 || ''))
    || String(review.candidateSha256).toLowerCase() !== actualCandidateSha256) {
    throw new Error('review.candidateSha256 与候选文件不一致');
  }
  if (Number(review.schemaVersion) !== 1) throw new Error('review.schemaVersion 必须为 1');
  if (String(review.decision || '').trim() !== 'approved') throw new Error('审核决定必须为 approved');
  if (['status', 'measurementMethod', 'coordinateUnit', 'generatedBy'].some((key) => Object.hasOwn(review, key))) {
    throw new Error('复核文件不得覆盖 Agent 证据来源声明');
  }
  const reviewedBy = requiredText(review.reviewedBy, 'review.reviewedBy');
  const reviewerAgentTaskId = requiredText(review.reviewerAgentTaskId, 'review.reviewerAgentTaskId');
  const reviewedAt = requiredIsoDate(review.reviewedAt, 'review.reviewedAt');
  const annotator = requiredText(candidate.annotator, 'candidate.annotator');
  const annotatorAgentTaskId = requiredText(
    candidate.annotatorAgentTaskId,
    'candidate.annotatorAgentTaskId'
  );
  if (reviewedBy === annotator) throw new Error('标注人与复核人必须不同');
  if (reviewerAgentTaskId === annotatorAgentTaskId) throw new Error('标注与复核 Agent 任务必须不同');
  if (!SHA256.test(String(candidate.normalizedPngSha256 || ''))
    || !SHA256.test(String(candidate.fieldCrosswalkSha256 || ''))
    || !SHA256.test(String(candidate.annotatorRecordSha256 || ''))) {
    throw new Error('候选文件缺少来源哈希');
  }
  const annotatorRecordSha256 = sha256File(annotatorRecordFile);
  if (annotatorRecordSha256 !== candidate.annotatorRecordSha256) {
    throw new Error('Agent A 原始标注记录与候选文件不一致');
  }
  if (String(review.fieldCrosswalkSha256 || '').toLowerCase() !== candidate.fieldCrosswalkSha256) {
    throw new Error('review.fieldCrosswalkSha256 与候选字段交叉表不一致');
  }
  const pageSizeMm = requiredPageSize(candidate.pageSizeMm);
  const pngSize = candidate.normalizedPngSize || {};
  if (!Number.isInteger(Number(pngSize.width)) || Number(pngSize.width) <= 0
    || !Number.isInteger(Number(pngSize.height)) || Number(pngSize.height) <= 0) {
    throw new Error('候选文件 PNG 尺寸无效');
  }
  const overlaySize = readPngSize(overlayFile);
  if (overlaySize.width !== Number(pngSize.width) || overlaySize.height !== Number(pngSize.height)) {
    throw new Error('叠框图尺寸与候选 PNG 尺寸不一致');
  }
  const expectedFieldPaths = Array.isArray(candidate.expectedFieldPaths)
    ? candidate.expectedFieldPaths.map((fieldPath) => requiredText(fieldPath, 'candidate.expectedFieldPaths[]'))
    : [];
  if (!expectedFieldPaths.length || new Set(expectedFieldPaths).size !== expectedFieldPaths.length) {
    throw new Error('候选文件字段合同快照无效');
  }
  const recomputed = coordinateReport(
    { coordinates: candidate.coordinates },
    expectedFieldPaths,
    { width: Number(pngSize.width), height: Number(pngSize.height) },
    pageSizeMm
  );
  if (!recomputed.validation.ok) throw new Error('候选坐标重新校验失败');
  candidate.coordinates.forEach((coordinate, index) => {
    ['x', 'y', 'w', 'h'].forEach((dimension) => {
      if (!Number.isFinite(Number(coordinate[dimension]))
        || Math.abs(Number(coordinate[dimension]) - Number(recomputed.coordinates[index][dimension])) > 0.001) {
        throw new Error(`候选坐标毫米换算不一致：${coordinate.fieldPath}.${dimension}`);
      }
    });
  });

  const finalCoordinates = {
    schemaVersion: 1,
    status: 'agent_approved',
    coordinateUnit: 'mm',
    measurementMethod: 'agent_visual_annotation',
    coverageKey: candidate.coverageKey,
    templateKey: candidate.templateKey,
    variantKey: candidate.variantKey,
    annotator,
    annotatorAgentTaskId,
    annotatedAt: requiredIsoDate(candidate.annotatedAt, 'candidate.annotatedAt'),
    reviewedBy,
    reviewerAgentTaskId,
    reviewedAt,
    normalizedPngSha256: candidate.normalizedPngSha256,
    pageSizeMm,
    coordinates: recomputed.coordinates,
    sourceRecords: {
      annotator: { file: annotatorRecordReference, sha256: annotatorRecordSha256 },
      reviewer: { file: reviewerRecordReference, sha256: sha256File(reviewFile) },
      overlay: { file: overlayReference, sha256: sha256File(overlayFile) }
    },
    generatedBy: {
      kind: 'agent',
      candidateSha256: actualCandidateSha256,
      annotatorRecordSha256,
      reviewSha256: sha256File(reviewFile),
      overlaySha256: sha256File(overlayFile),
      fieldCrosswalkSha256: candidate.fieldCrosswalkSha256
    }
  };
  const temporaryFile = `${finalOutputFile}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(temporaryFile, `${JSON.stringify(finalCoordinates, null, 2)}\n`, {
      encoding: 'utf8', flag: 'wx'
    });
    fs.renameSync(temporaryFile, finalOutputFile);
  } catch (error) {
    fs.rmSync(temporaryFile, { force: true });
    throw error;
  }
  return { ok: true, outputFile: finalOutputFile, reference: outputReference, sha256: sha256File(finalOutputFile) };
}

function parseOptions(args) {
  return Object.fromEntries(args.filter((arg) => arg.startsWith('--')).map((arg) => {
    const separator = arg.indexOf('=');
    if (separator < 3) throw new Error(`参数格式无效：${arg}`);
    return [arg.slice(2, separator).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), arg.slice(separator + 1)];
  }));
}

async function main(args = process.argv.slice(2)) {
  const mode = String(args[0] || '').trim();
  const options = parseOptions(args.slice(1));
  let result;
  if (mode === 'candidate') result = await createCandidate(options);
  else if (mode === 'finalize') result = finalizeCandidate(options);
  else throw new Error('用法：sample:coordinates:assist candidate|finalize --参数=值');
  console.log(JSON.stringify(result, null, 2));
  if (mode === 'candidate' && !result.ok) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  createCandidate,
  finalizeCandidate,
  coordinateReport,
  readPngSize,
  main
};
