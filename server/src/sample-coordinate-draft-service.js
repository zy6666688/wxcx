'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { CONTRACT_VERSION } = require('../../utils/generated-sample-coordinate-contract');
const { appendAuditEventInStore } = require('./audit-event-service');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { expectedTemplateVariants } = require('./sample-template-service');

const PUBLIC_ROOT = path.resolve(__dirname, '..', 'public');
const DRAFT_STATUS = 'human_manual_draft';

function codedError(message, statusCode, code, extra = {}) {
  return Object.assign(new Error(message), { statusCode, code, ...extra });
}

function roundMm(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function sha256(value) {
  const content = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
  return crypto.createHash('sha256').update(content).digest('hex');
}

function variantId(templateKey, variantKey) {
  return `${templateKey}::${variantKey}`;
}

function catalog() {
  return expectedTemplateVariants().map((entry) => {
    const template = entry.template || {};
    return {
      id: variantId(entry.templateKey, entry.variantKey),
      templateKey: entry.templateKey,
      variantKey: entry.variantKey,
      coverage: entry.coverage || {},
      baseContractSha256: entry.contractSha256,
      imagePath: template.imagePath || '',
      page: template.page || {},
      fields: (template.fields || []).map((field, index) => ({
        id: `F${String(index + 1).padStart(3, '0')}`,
        fieldPath: field.fieldPath,
        label: field.label || field.fieldPath,
        x: roundMm(field.x),
        y: roundMm(field.y),
        w: roundMm(field.w),
        h: roundMm(field.h),
        coordinateSource: field.coordinateSource || field.coordinateReviewStatus || ''
      }))
    };
  });
}

function findVariant(input = {}) {
  const templateKey = String(input.templateKey || '').trim();
  const variantKey = String(input.variantKey || '').trim();
  const variant = catalog().find((entry) => (
    entry.templateKey === templateKey && entry.variantKey === variantKey
  ));
  if (!variant) throw codedError('未知样票变体', 404, 'SAMPLE_COORDINATE_VARIANT_NOT_FOUND');
  if (variant.page.unit !== 'mm' || !Number.isFinite(Number(variant.page.width)) || !Number.isFinite(Number(variant.page.height))) {
    throw codedError('样票变体未声明有效的毫米页面尺寸', 409, 'SAMPLE_COORDINATE_PAGE_INVALID');
  }
  return variant;
}

function assetFile(imagePath) {
  const relative = String(imagePath || '').replace(/^[/\\]+/, '');
  const file = path.resolve(PUBLIC_ROOT, relative);
  if (!relative.startsWith('assets/invoice-samples/generated/') || !file.startsWith(`${PUBLIC_ROOT}${path.sep}`)) {
    return '';
  }
  return file;
}

async function imageSha256(imagePath) {
  const file = assetFile(imagePath);
  if (!file) return '';
  try {
    return sha256(await fs.readFile(file));
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

function normalizeFields(variant, inputFields) {
  const supplied = Array.isArray(inputFields) ? inputFields : [];
  const suppliedPaths = supplied.map((field) => String(field && field.fieldPath || '').trim());
  const expectedPaths = variant.fields.map((field) => field.fieldPath);
  if (supplied.length !== expectedPaths.length
    || new Set(suppliedPaths).size !== expectedPaths.length
    || expectedPaths.some((fieldPath) => !suppliedPaths.includes(fieldPath))) {
    throw codedError('坐标草稿必须完整且每个字段只能出现一次', 400, 'SAMPLE_COORDINATE_FIELDS_INCOMPLETE');
  }
  const pageWidth = Number(variant.page.width);
  const pageHeight = Number(variant.page.height);
  return expectedPaths.map((fieldPath) => {
    const suppliedField = supplied.find((field) => String(field.fieldPath || '').trim() === fieldPath);
    const result = {
      fieldPath,
      x: roundMm(suppliedField.x),
      y: roundMm(suppliedField.y),
      w: roundMm(suppliedField.w),
      h: roundMm(suppliedField.h)
    };
    const numbers = [result.x, result.y, result.w, result.h];
    if (!numbers.every(Number.isFinite)
      || result.x < 0 || result.y < 0 || result.w < 0.1 || result.h < 0.1
      || result.x + result.w > pageWidth + 0.001
      || result.y + result.h > pageHeight + 0.001) {
      throw codedError(`字段 ${fieldPath} 超出票面或尺寸无效`, 400, 'SAMPLE_COORDINATE_OUT_OF_BOUNDS', { fieldPath });
    }
    return result;
  });
}

function overlapPairs(fields) {
  const pairs = [];
  for (let leftIndex = 0; leftIndex < fields.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < fields.length; rightIndex += 1) {
      const left = fields[leftIndex];
      const right = fields[rightIndex];
      const overlapWidth = Math.max(0, Math.min(left.x + left.w, right.x + right.w) - Math.max(left.x, right.x));
      const overlapHeight = Math.max(0, Math.min(left.y + left.h, right.y + right.h) - Math.max(left.y, right.y));
      if (overlapWidth * overlapHeight > 0.000001) {
        pairs.push([left.fieldPath, right.fieldPath]);
      }
    }
  }
  return pairs;
}

function fieldsSha256(fields) {
  return sha256(JSON.stringify(fields.map(({ fieldPath, x, y, w, h }) => ({ fieldPath, x, y, w, h }))));
}

function draftKey(draft = {}) {
  return variantId(draft.templateKey, draft.variantKey);
}

function publicDraft(draft, variant) {
  if (!draft) return null;
  const stale = draft.baseContractSha256 !== variant.baseContractSha256;
  return {
    status: DRAFT_STATUS,
    revision: Number(draft.revision || 0),
    baseContractSha256: draft.baseContractSha256 || '',
    baseImageSha256: draft.baseImageSha256 || '',
    fieldsSha256: draft.fieldsSha256 || '',
    updatedAt: draft.updatedAt || '',
    updatedBy: draft.updatedBy || '',
    stale,
    validation: draft.validation || { overlapPairs: [], issueCount: 0 }
  };
}

function compatibleFields(draft, variant) {
  if (!draft || draft.baseContractSha256 !== variant.baseContractSha256) return null;
  const expectedPaths = variant.fields.map((field) => field.fieldPath);
  const fields = Array.isArray(draft.fields) ? draft.fields : [];
  if (fields.length !== expectedPaths.length || expectedPaths.some((fieldPath) => !fields.some((field) => field.fieldPath === fieldPath))) {
    return null;
  }
  const byPath = new Map(fields.map((field) => [field.fieldPath, field]));
  return variant.fields.map((field) => ({ ...field, ...byPath.get(field.fieldPath), coordinateSource: DRAFT_STATUS }));
}

async function listSampleCoordinateDrafts() {
  const store = await readBusinessState();
  const drafts = new Map((Array.isArray(store.sampleCoordinateDrafts) ? store.sampleCoordinateDrafts : [])
    .map((draft) => [draftKey(draft), draft]));
  const variants = await Promise.all(catalog().map(async (variant) => {
    const draft = drafts.get(variant.id);
    const fields = compatibleFields(draft, variant) || variant.fields;
    const baseFieldsByPath = new Map(variant.fields.map((field) => [field.fieldPath, field]));
    const changedFieldCount = fields.filter((field) => {
      const base = baseFieldsByPath.get(field.fieldPath);
      return ['x', 'y', 'w', 'h'].some((key) => Number(field[key]) !== Number(base[key]));
    }).length;
    return {
      ...variant,
      imageUrl: variant.imagePath,
      baseImageSha256: await imageSha256(variant.imagePath),
      fields,
      changedFieldCount,
      draft: publicDraft(draft, variant)
    };
  }));
  return {
    productMode: 'sample_only',
    artifactKind: 'sample_coordinate_draft_workspace',
    coordinateContractVersion: CONTRACT_VERSION,
    warning: '此处保存的是人工校准草稿，不会在线修改运行模板，也不代表官方 1:1 证据已通过。',
    summary: {
      variantCount: variants.length,
      coordinateCount: variants.reduce((sum, variant) => sum + variant.fields.length, 0),
      savedVariantCount: variants.filter((variant) => variant.draft).length,
      staleVariantCount: variants.filter((variant) => variant.draft?.stale).length,
      issueCount: variants.reduce((sum, variant) => sum + Number(variant.draft?.validation?.issueCount || 0), 0)
    },
    variants
  };
}

function actorRole(identity = {}) {
  const roles = identity.roles || identity.member?.roles || [];
  return Array.isArray(roles) ? String(roles[0] || '') : '';
}

async function saveSampleCoordinateDraft(identity = {}, input = {}) {
  const variant = findVariant(input);
  if (String(input.baseContractSha256 || '') !== variant.baseContractSha256) {
    throw codedError('基础模板已变化，请刷新后重新校准', 409, 'SAMPLE_COORDINATE_BASE_CHANGED');
  }
  const fields = normalizeFields(variant, input.fields);
  const collisions = overlapPairs(fields);
  const baseImageSha256 = await imageSha256(variant.imagePath);
  const expectedRevision = Number(input.expectedRevision);
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
    throw codedError('缺少有效的草稿修订号', 400, 'SAMPLE_COORDINATE_REVISION_REQUIRED');
  }
  return updateBusinessState((store) => {
    store.sampleCoordinateDrafts = Array.isArray(store.sampleCoordinateDrafts) ? store.sampleCoordinateDrafts : [];
    const index = store.sampleCoordinateDrafts.findIndex((draft) => draftKey(draft) === variant.id);
    const current = index >= 0 ? store.sampleCoordinateDrafts[index] : null;
    const currentRevision = Number(current?.revision || 0);
    if (currentRevision !== expectedRevision) {
      throw codedError('坐标草稿已被其他人更新，请刷新后重试', 409, 'SAMPLE_COORDINATE_REVISION_CONFLICT', {
        currentRevision
      });
    }
    const now = new Date().toISOString();
    const draft = {
      id: current?.id || `sample_coordinate_${sha256(variant.id).slice(0, 24)}`,
      templateKey: variant.templateKey,
      variantKey: variant.variantKey,
      coverage: variant.coverage,
      status: DRAFT_STATUS,
      coordinateContractVersion: CONTRACT_VERSION,
      baseContractSha256: variant.baseContractSha256,
      baseImageSha256,
      revision: currentRevision + 1,
      fields,
      fieldsSha256: fieldsSha256(fields),
      validation: {
        issueCount: collisions.length,
        overlapPairs: collisions,
        readyForTechnicalReview: collisions.length === 0
      },
      createdAt: current?.createdAt || now,
      updatedAt: now,
      updatedBy: String(identity.accountId || identity.displayName || 'platform_release_manager')
    };
    if (index >= 0) store.sampleCoordinateDrafts[index] = draft;
    else store.sampleCoordinateDrafts.push(draft);
    appendAuditEventInStore(store, {
      tenantId: identity.tenantId || 'platform',
      accountId: identity.accountId || '',
      actorRole: actorRole(identity),
      action: 'sample_coordinate_draft.saved',
      targetType: 'sample_coordinate_variant',
      targetId: variant.id,
      metadata: {
        revision: draft.revision,
        fieldsSha256: draft.fieldsSha256,
        issueCount: collisions.length,
        baseContractSha256: draft.baseContractSha256,
        baseImageSha256: draft.baseImageSha256
      }
    });
    return {
      ok: true,
      templateKey: variant.templateKey,
      variantKey: variant.variantKey,
      draft: publicDraft(draft, variant)
    };
  });
}

async function deleteSampleCoordinateDraft(identity = {}, input = {}) {
  const variant = findVariant(input);
  const expectedRevision = Number(input.expectedRevision);
  if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
    throw codedError('缺少有效的草稿修订号', 400, 'SAMPLE_COORDINATE_REVISION_REQUIRED');
  }
  return updateBusinessState((store) => {
    store.sampleCoordinateDrafts = Array.isArray(store.sampleCoordinateDrafts) ? store.sampleCoordinateDrafts : [];
    const index = store.sampleCoordinateDrafts.findIndex((draft) => draftKey(draft) === variant.id);
    if (index < 0) throw codedError('坐标草稿不存在', 404, 'SAMPLE_COORDINATE_DRAFT_NOT_FOUND');
    const current = store.sampleCoordinateDrafts[index];
    if (Number(current.revision || 0) !== expectedRevision) {
      throw codedError('坐标草稿已被其他人更新，请刷新后重试', 409, 'SAMPLE_COORDINATE_REVISION_CONFLICT', {
        currentRevision: Number(current.revision || 0)
      });
    }
    store.sampleCoordinateDrafts.splice(index, 1);
    appendAuditEventInStore(store, {
      tenantId: identity.tenantId || 'platform',
      accountId: identity.accountId || '',
      actorRole: actorRole(identity),
      action: 'sample_coordinate_draft.deleted',
      targetType: 'sample_coordinate_variant',
      targetId: variant.id,
      metadata: {
        revision: expectedRevision,
        fieldsSha256: current.fieldsSha256 || ''
      }
    });
    return { ok: true, templateKey: variant.templateKey, variantKey: variant.variantKey };
  });
}

async function exportSampleCoordinateDrafts(identity = {}) {
  return updateBusinessState((store) => {
    const variants = new Map(catalog().map((variant) => [variant.id, variant]));
    const drafts = (Array.isArray(store.sampleCoordinateDrafts) ? store.sampleCoordinateDrafts : [])
      .filter((draft) => variants.has(draftKey(draft)))
      .sort((left, right) => draftKey(left).localeCompare(draftKey(right), 'zh-CN'));
    const overrides = {};
    const staleVariants = [];
    const issueVariants = [];
    drafts.forEach((draft) => {
      const variant = variants.get(draftKey(draft));
      if (draft.baseContractSha256 !== variant.baseContractSha256) staleVariants.push(variant.id);
      if (Number(draft.validation?.issueCount || 0) > 0) issueVariants.push(variant.id);
      overrides[draft.templateKey] ||= {};
      overrides[draft.templateKey][draft.variantKey] = Object.fromEntries((draft.fields || []).map((field) => [
        field.fieldPath,
        { x: field.x, y: field.y, w: field.w, h: field.h }
      ]));
    });
    const generatedAt = new Date().toISOString();
    const document = {
      schemaVersion: 1,
      artifactKind: 'sample_coordinate_draft_export',
      status: DRAFT_STATUS,
      officialEvidence: false,
      runtimePromotion: false,
      coordinateContractVersion: CONTRACT_VERSION,
      generatedAt,
      generatedBy: String(identity.accountId || identity.displayName || 'platform_release_manager'),
      summary: {
        expectedVariantCount: variants.size,
        savedVariantCount: drafts.length,
        coordinateCount: drafts.reduce((sum, draft) => sum + (draft.fields || []).length, 0),
        staleVariantCount: staleVariants.length,
        issueVariantCount: issueVariants.length,
        readyForTechnicalReview: drafts.length > 0 && staleVariants.length === 0 && issueVariants.length === 0
      },
      staleVariants,
      issueVariants,
      overrides
    };
    const documentSha256 = sha256(`${JSON.stringify(document)}\n`);
    appendAuditEventInStore(store, {
      tenantId: identity.tenantId || 'platform',
      accountId: identity.accountId || '',
      actorRole: actorRole(identity),
      action: 'sample_coordinate_draft.exported',
      targetType: 'sample_coordinate_draft_bundle',
      targetId: documentSha256,
      metadata: {
        documentSha256,
        savedVariantCount: drafts.length,
        coordinateCount: document.summary.coordinateCount,
        readyForTechnicalReview: document.summary.readyForTechnicalReview
      }
    });
    return {
      fileName: `sample-coordinate-drafts-${generatedAt.slice(0, 10)}.json`,
      document,
      documentSha256
    };
  });
}

module.exports = {
  DRAFT_STATUS,
  deleteSampleCoordinateDraft,
  exportSampleCoordinateDrafts,
  listSampleCoordinateDrafts,
  overlapPairs,
  saveSampleCoordinateDraft
};
