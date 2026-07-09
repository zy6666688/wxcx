'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CATALOG_FILE = process.env.TAX_CLASSIFICATION_CATALOG_FILE
  || path.join(__dirname, '..', 'resources', 'tax-classification-catalog.json');
const CATALOG_EVIDENCE_MANIFEST_FILE = process.env.TAX_CLASSIFICATION_CATALOG_EVIDENCE_MANIFEST_FILE
  || path.join(path.dirname(CATALOG_FILE), 'tax-classification-catalog-evidence.json');

let cached = { mtimeMs: -1, catalog: { items: [], metadata: {} } };
let inspected = new WeakMap();

function text(value) {
  return String(value || '').trim();
}

function validSha256(value) {
  return /^[a-f0-9]{64}$/i.test(text(value));
}

function searchText(value) {
  return text(value).replace(/\s+/g, '').toLowerCase();
}

function catalogError(message, code, statusCode = 400, details = {}) {
  return Object.assign(new Error(message), { code, statusCode, details });
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function taxCatalogEvidenceContentSha256(manifest = {}) {
  const value = { ...manifest };
  delete value.attestedContentSha256;
  delete value.taxOwnerAttestation;
  return crypto.createHash('sha256').update(stableJson(value)).digest('hex');
}

function reviewerAllowlist(value) {
  const entries = Array.isArray(value) ? value : text(value).split(',');
  return new Set(entries.map(text).filter(Boolean));
}

function inspectVersionEvidenceFile(file) {
  try {
    const extension = path.extname(String(file || '')).toLowerCase();
    const buffer = fs.readFileSync(file);
    const kind = buffer.length >= PNG_SIGNATURE.length
      && buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
      ? 'png'
      : (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
        ? 'jpeg'
        : (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-' ? 'pdf' : ''));
    const extensionMatches = (kind === 'png' && extension === '.png')
      || (kind === 'jpeg' && ['.jpg', '.jpeg'].includes(extension))
      || (kind === 'pdf' && extension === '.pdf');
    return { ok: Boolean(kind && extensionMatches), kind, extension };
  } catch (_) {
    return { ok: false, kind: '', extension: path.extname(String(file || '')).toLowerCase() };
  }
}

function resolveEvidenceFile(manifestFile, relativeFile) {
  if (!text(relativeFile) || path.isAbsolute(relativeFile)) return null;
  const root = path.dirname(path.resolve(manifestFile));
  const resolved = path.resolve(root, relativeFile);
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  try {
    const stat = fs.lstatSync(resolved);
    return stat.isFile() && !stat.isSymbolicLink() ? resolved : null;
  } catch (_) {
    return null;
  }
}

function loadTaxClassificationCatalog() {
  if (!fs.existsSync(CATALOG_FILE)) return { items: [], metadata: {} };
  const stat = fs.statSync(CATALOG_FILE);
  if (cached.mtimeMs === stat.mtimeMs) return cached.catalog;
  let catalog;
  try {
    const parsed = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
    catalog = {
      metadata: parsed.metadata || {},
      items: Array.isArray(parsed.items) ? parsed.items : []
    };
  } catch (error) {
    catalog = { items: [], metadata: { loadError: error.message } };
  }
  cached = { mtimeMs: stat.mtimeMs, catalog };
  return catalog;
}

function inspectTaxClassificationCatalog(catalog = loadTaxClassificationCatalog()) {
  if (catalog && typeof catalog === 'object' && inspected.has(catalog)) return inspected.get(catalog);
  const items = Array.isArray(catalog && catalog.items) ? catalog.items : [];
  const metadata = catalog && catalog.metadata && typeof catalog.metadata === 'object'
    ? catalog.metadata
    : {};
  const catalogSha256 = crypto.createHash('sha256').update(JSON.stringify(items)).digest('hex');
  const byCode = new Map();
  const invalidItems = [];
  const duplicateCodes = [];
  items.forEach((item, index) => {
    const code = text(item && item.code);
    const name = text(item && item.name);
    if (!/^\d{19}$/.test(code) || !name) {
      invalidItems.push(index);
      return;
    }
    if (byCode.has(code)) duplicateCodes.push(code);
    else byCode.set(code, { ...item, code, name });
  });
  const sourceRowCount = Number(metadata.sourceRowCount);
  const acceptedCount = Number(metadata.acceptedCount);
  const duplicateCount = Number(metadata.duplicateCount);
  const sourceType = text(metadata.sourceType) || 'official';
  const usable = items.length > 1000
    && Boolean(text(metadata.version))
    && Number(metadata.itemCount) === items.length
    && acceptedCount === items.length
    && Number(metadata.rejectedCount) === 0
    && Number.isSafeInteger(sourceRowCount)
    && sourceRowCount >= items.length
    && Number.isSafeInteger(duplicateCount)
    && duplicateCount >= 0
    && sourceRowCount === acceptedCount + duplicateCount
    && invalidItems.length === 0
    && duplicateCodes.length === 0
    && /^[a-f0-9]{64}$/i.test(text(metadata.sourceSha256))
    && text(metadata.catalogSha256) === catalogSha256;
  const ok = usable
    && sourceType === 'official'
    && /^https:\/\/([a-z0-9-]+\.)*chinatax\.gov\.cn(?:\/|$)/i.test(text(metadata.sourceUrl));
  const result = {
    ok,
    usable,
    sourceType,
    trustLevel: ok ? 'official' : (usable && sourceType === 'public_candidate' ? 'public_candidate' : 'unverified'),
    binding: {
      version: text(metadata.version),
      sourceSha256: text(metadata.sourceSha256).toLowerCase()
    },
    catalogSha256,
    itemCount: items.length,
    invalidItems,
    duplicateCodes,
    byCode
  };
  if (catalog && typeof catalog === 'object') inspected.set(catalog, result);
  return result;
}

function inspectTaxClassificationEvidence(catalog = loadTaxClassificationCatalog(), options = {}) {
  const manifestFile = path.resolve(options.manifestFile || CATALOG_EVIDENCE_MANIFEST_FILE);
  const catalogFile = path.resolve(options.catalogFile || CATALOG_FILE);
  const inspection = inspectTaxClassificationCatalog(catalog);
  const productionSampleOnly = String(options.nodeEnv || process.env.NODE_ENV) === 'production'
    && String(options.productMode || process.env.PRODUCT_MODE) === 'sample_only';
  if (!fs.existsSync(manifestFile)) {
    return { ok: false, code: 'manifest_missing', catalog: inspection };
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  } catch (error) {
    return { ok: false, code: 'manifest_invalid', reason: error.message, catalog: inspection };
  }
  const files = manifest.files && typeof manifest.files === 'object' ? manifest.files : {};
  const sourceFile = resolveEvidenceFile(manifestFile, files.source && files.source.path);
  const screenshotFile = resolveEvidenceFile(manifestFile, files.versionScreenshot && files.versionScreenshot.path);
  const boundCatalogFile = resolveEvidenceFile(manifestFile, files.catalog && files.catalog.path);
  const exportedAt = text(manifest.exportedAt);
  const exportedAtMs = Date.parse(exportedAt);
  const validExportedAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(exportedAt)
    && Number.isFinite(exportedAtMs) && exportedAtMs <= Date.now() + 5 * 60 * 1000;
  const hashes = {
    source: sourceFile ? sha256File(sourceFile) : '',
    versionScreenshot: screenshotFile ? sha256File(screenshotFile) : '',
    catalog: boundCatalogFile ? sha256File(boundCatalogFile) : ''
  };
  const versionEvidence = screenshotFile
    ? inspectVersionEvidenceFile(screenshotFile)
    : { ok: false, kind: '', extension: '' };
  const metadata = catalog && catalog.metadata && typeof catalog.metadata === 'object'
    ? catalog.metadata
    : {};
  const manifestBuffer = fs.readFileSync(manifestFile);
  const actualManifestSha256 = crypto.createHash('sha256').update(manifestBuffer).digest('hex');
  const expectedManifestSha256 = text(options.expectedManifestSha256
    || process.env.TAX_CLASSIFICATION_EVIDENCE_SHA256).toLowerCase();
  const manifestHashMatches = validSha256(expectedManifestSha256)
    && expectedManifestSha256 === actualManifestSha256;
  const attestedContentSha256 = taxCatalogEvidenceContentSha256(manifest);
  const owner = manifest.taxOwnerAttestation && typeof manifest.taxOwnerAttestation === 'object'
    ? manifest.taxOwnerAttestation : {};
  const ownerAllowlist = reviewerAllowlist(options.ownerAllowlist || process.env.TAX_CATALOG_OWNER_ALLOWLIST);
  const ownerPdf = resolveEvidenceFile(manifestFile, owner.signedApprovalFile);
  const ownerPdfHash = ownerPdf ? sha256File(ownerPdf) : '';
  const ownerAttestationValid = owner.role === 'tax_catalog_owner'
    && Boolean(text(owner.reference))
    && ownerAllowlist.size > 0
    && ownerAllowlist.has(text(owner.approvedBy))
    && validExportedAt
    && Number.isFinite(Date.parse(owner.approvedAt || ''))
    && text(owner.attestedContentSha256).toLowerCase() === attestedContentSha256
    && text(manifest.attestedContentSha256).toLowerCase() === attestedContentSha256
    && ownerPdf !== null
    && inspectVersionEvidenceFile(ownerPdf).kind === 'pdf'
    && validSha256(owner.signedApprovalSha256)
    && ownerPdfHash === text(owner.signedApprovalSha256).toLowerCase();
  const productionTrustValid = !productionSampleOnly || (
    Number(manifest.manifestVersion) === 2
    && manifestHashMatches
    && ownerAttestationValid
  );
  const ok = inspection.ok
    && [1, 2].includes(Number(manifest.manifestVersion))
    && (text(manifest.sourceType) || 'official') === inspection.sourceType
    && text(manifest.catalogVersion) === inspection.binding.version
    && text(manifest.sourceUrl) === text(metadata.sourceUrl)
    && text(manifest.catalogSha256) === inspection.catalogSha256
    && text(manifest.sourceSha256).toLowerCase() === inspection.binding.sourceSha256
    && Boolean(text(manifest.operator))
    && validExportedAt
    && sourceFile !== null
    && screenshotFile !== null
    && versionEvidence.ok
    && boundCatalogFile === catalogFile
    && path.basename(sourceFile) === text(metadata.sourceFile)
    && /^[a-f0-9]{64}$/i.test(text(files.source && files.source.sha256))
    && /^[a-f0-9]{64}$/i.test(text(files.versionScreenshot && files.versionScreenshot.sha256))
    && /^[a-f0-9]{64}$/i.test(text(files.catalog && files.catalog.sha256))
    && hashes.source === text(files.source.sha256).toLowerCase()
    && hashes.source === inspection.binding.sourceSha256
    && hashes.versionScreenshot === text(files.versionScreenshot.sha256).toLowerCase()
    && hashes.catalog === text(files.catalog.sha256).toLowerCase()
    && productionTrustValid;
  return {
    ok,
    code: ok ? 'verified' : 'evidence_mismatch',
    catalog: inspection,
    manifestVersion: Number(manifest.manifestVersion) || 0,
    catalogVersion: text(manifest.catalogVersion),
    sourceUrl: text(manifest.sourceUrl),
    exportedAt: text(manifest.exportedAt),
    operatorPresent: Boolean(text(manifest.operator)),
    versionEvidence,
    filesPresent: Boolean(sourceFile && screenshotFile && boundCatalogFile),
    hashesMatch: Boolean(sourceFile && screenshotFile && boundCatalogFile
      && hashes.source === text(files.source && files.source.sha256).toLowerCase()
      && hashes.versionScreenshot === text(files.versionScreenshot && files.versionScreenshot.sha256).toLowerCase()
      && hashes.catalog === text(files.catalog && files.catalog.sha256).toLowerCase()),
    productionTrustRequired: productionSampleOnly,
    manifestSha256: actualManifestSha256,
    manifestHashMatches,
    attestedContentSha256,
    ownerAttestationValid,
    ownerAllowlisted: ownerAllowlist.has(text(owner.approvedBy))
  };
}

function bindTaxClassificationCatalogItems(items = [], options = {}) {
  const inspection = inspectTaxClassificationCatalog(options.catalog || loadTaxClassificationCatalog());
  if (!inspection.ok) {
    throw catalogError('正式税收分类目录未配置或完整性校验未通过', 'TAX_CLASSIFICATION_CATALOG_REQUIRED', 503, {
      itemCount: inspection.itemCount,
      version: inspection.binding.version,
      sourceSha256: inspection.binding.sourceSha256
    });
  }
  const expected = options.expectedBinding && typeof options.expectedBinding === 'object'
    ? options.expectedBinding
    : null;
  if (expected && (
    text(expected.version) !== inspection.binding.version
    || text(expected.sourceSha256).toLowerCase() !== inspection.binding.sourceSha256
  )) {
    throw catalogError('税收分类目录版本已变化，请重新生成订单码或样票', 'TAX_CLASSIFICATION_CATALOG_CHANGED', 409, {
      expected,
      current: inspection.binding
    });
  }
  const indexOffset = Number.isSafeInteger(Number(options.indexOffset)) ? Number(options.indexOffset) : 0;
  const boundItems = (Array.isArray(items) ? items : []).map((item, index) => {
    const row = index + indexOffset + 1;
    const code = text(item && item.taxClassificationCode);
    const name = text(item && item.taxClassificationName);
    if (!/^\d{19}$/.test(code)) {
      throw catalogError(`第 ${row} 行税收分类编码必须是 19 位数字`, 'TAX_CLASSIFICATION_CODE_INVALID', 400, {
        index: index + indexOffset,
        code
      });
    }
    const catalogItem = inspection.byCode.get(code);
    if (!catalogItem) {
      throw catalogError(`第 ${row} 行税收分类编码不在正式目录中`, 'TAX_CLASSIFICATION_CODE_UNKNOWN', 400, {
        index: index + indexOffset,
        code
      });
    }
    if (searchText(catalogItem.name) !== searchText(name)) {
      throw catalogError(`第 ${row} 行税收分类编码与分类名称不匹配`, 'TAX_CLASSIFICATION_NAME_MISMATCH', 400, {
        index: index + indexOffset,
        code,
        expectedName: catalogItem.name
      });
    }
    return {
      ...item,
      taxClassificationCode: code,
      taxClassificationName: catalogItem.name,
      taxClassificationSource: {
        type: 'tax_catalog',
        ...inspection.binding
      }
    };
  });
  return { items: boundItems, binding: { ...inspection.binding } };
}

function score(item, query) {
  const code = searchText(item.code);
  const name = searchText(item.name);
  const shortName = searchText(item.shortName);
  const description = searchText(item.description);
  if (code === query) return 160;
  if (/^\d+$/.test(query) && code.startsWith(query)) return 130;
  if (name === query || shortName === query) return 140;
  if (name.startsWith(query)) return 120;
  if (name.includes(query) || shortName.includes(query)) return 100;
  if (description.includes(query)) return 70;
  return 0;
}

function catalogSearchResult(item, itemScore, sourceType, metadata = {}) {
  return {
    id: `tax-catalog-${item.code}`,
    title: item.name,
    subtitle: item.shortName || item.description || '',
    itemName: item.shortName ? `*${item.shortName}*${item.name}` : item.name,
    taxClassificationCode: item.code,
    taxClassificationName: item.name,
    specification: '',
    unit: '',
    defaultQuantity: '1',
    defaultUnitPrice: '',
    defaultTaxRate: item.taxRate || '',
    taxRate: item.taxRate || '',
    businessScenario: '',
    source: 'tax_catalog',
    score: itemScore,
    mappingSource: 'tax_catalog',
    mappingConfidence: itemScore >= 140 ? 1 : 0.9,
    accountSubjectCode: '',
    accountSubjectName: '',
    riskNote: sourceType === 'public_candidate'
      ? '公共候选目录匹配，仅供选码；提交前须以电子税局核验，税率和会计科目仍需按企业情况复核'
      : '税收分类已匹配；税率和会计科目仍需按企业情况复核',
    catalogSourceType: sourceType,
    catalogSourceUrl: metadata.sourceUrl || '',
    catalogVersion: metadata.version || '',
    catalogImportedAt: metadata.importedAt || ''
  };
}

function searchTaxClassificationCatalogPage(query, options = {}) {
  const q = searchText(query);
  const catalog = loadTaxClassificationCatalog();
  const sourceType = text(catalog.metadata.sourceType) || 'official';
  const limit = Math.min(Math.max(Number(options.limit) || 50, 1), 100);
  const offset = Math.max(Number(options.offset) || 0, 0);
  const matches = catalog.items
    .map((item) => ({ item, score: q ? score(item, q) : 1 }))
    .filter((entry) => !q || entry.score > 0)
    .sort((left, right) => right.score - left.score || String(left.item.code).localeCompare(String(right.item.code)))
  const results = matches
    .slice(offset, offset + limit)
    .map(({ item, score: itemScore }) => catalogSearchResult(item, itemScore, sourceType, catalog.metadata));
  return {
    query: text(query),
    results,
    total: matches.length,
    offset,
    limit,
    hasMore: offset + results.length < matches.length,
    catalogVersion: text(catalog.metadata.version),
    catalogSourceType: sourceType
  };
}

function searchTaxClassificationCatalog(query, limit = 12) {
  if (!searchText(query)) return [];
  return searchTaxClassificationCatalogPage(query, { limit }).results;
}

module.exports = {
  CATALOG_FILE,
  CATALOG_EVIDENCE_MANIFEST_FILE,
  bindTaxClassificationCatalogItems,
  inspectTaxClassificationCatalog,
  inspectTaxClassificationEvidence,
  inspectVersionEvidenceFile,
  loadTaxClassificationCatalog,
  searchTaxClassificationCatalog,
  searchTaxClassificationCatalogPage,
  taxCatalogEvidenceContentSha256
};
