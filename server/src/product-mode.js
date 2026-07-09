'use strict';

const config = require('./config');
const {
  isImmutableSampleOnlyArtifact,
  isSampleOnlyBuild
} = require('./runtime-artifact-contract');

function isSampleOnly() {
  return isImmutableSampleOnlyArtifact() || config.productMode === 'sample_only';
}

function isProductionSampleOnly() {
  return isSampleOnly() && (
    isImmutableSampleOnlyArtifact()
    || ['production', 'staging'].includes(config.nodeEnv)
    || isSampleOnlyBuild()
  );
}

function assertRealIssuanceAllowed(request) {
  if (isSampleOnly() || request?.productMode === 'sample_only') {
    throw Object.assign(new Error('当前为样票版，未开放真实开票能力'), {
      statusCode: 403,
      code: 'PRODUCT_SAMPLE_ONLY'
    });
  }
  // Calls without a request guard a product-level capability. Once a concrete
  // request exists, its frozen mode is the authority and must fail closed.
  if (arguments.length === 0) return;
  if (request && request.productMode === 'full') return;
  throw Object.assign(new Error('开票申请未明确冻结为 full 模式，禁止真实提交'), {
    statusCode: 409,
    code: 'REQUEST_PRODUCT_MODE_NOT_FULL',
    productMode: request && request.productMode || ''
  });
}

function assertInvoiceInputAllowedForProductMode(input = {}) {
  if (!isSampleOnly()) return;
  const entryMode = String(input.entryMode || '').trim().toLowerCase();
  const sourceChannel = String(input.sourceChannel || '').trim().toLowerCase();
  const redLetterFlag = input.special && (
    input.special.redLetter === true
    || ['1', 'true', 'yes', '是'].includes(String(input.special.redLetter || '').trim().toLowerCase())
  );
  if (['red', 'red_letter'].includes(entryMode)
    || ['red', 'red_letter'].includes(sourceChannel)
    || redLetterFlag) {
    assertRealIssuanceAllowed();
  }
}

module.exports = {
  assertInvoiceInputAllowedForProductMode,
  assertRealIssuanceAllowed,
  isProductionSampleOnly,
  isSampleOnly
};
