'use strict';

const assert = require('node:assert/strict');
const {
  assertApprovalPdfText,
  requiredPdfTextValues
} = require('../scripts/verify-launch-approval-pdfs');
const { approvalAttestedContentSha256 } = require('../src/launch-approval-service');

const statement = {
  statementVersion: 1,
  approvalId: 'tax_policy_baseline',
  reference: 'OA-2026-001',
  scope: 'cn-vat-2026-02 policy baseline',
  conclusion: 'Enterprise small-scale real-estate lease uses 3 percent.',
  policyVersion: 'cn-vat-2026-02',
  ruleIds: ['small-scale-real-estate-lease-2026'],
  ruleContractSha256: 'a'.repeat(64),
  attestedContentSha256: 'b'.repeat(64),
  approvedBy: 'tax-owner',
  approvedAt: '2026-07-20T00:00:00.000Z'
};

const searchableText = Object.entries(requiredPdfTextValues(statement))
  .map(([key, value]) => `${key}: ${value}`)
  .join('\n');
assert.equal(assertApprovalPdfText(searchableText, statement), true);
assert.equal(assertApprovalPdfText(searchableText.replace(statement.conclusion, statement.conclusion.replace(/ /g, '\n')), statement), true);
assert.throws(
  () => assertApprovalPdfText(searchableText.replace(statement.attestedContentSha256, 'c'.repeat(64)), statement),
  /attestedContentSha256/
);
assert.throws(
  () => assertApprovalPdfText('', statement),
  /签字 PDF 可检索正文/
);

const contentHash = approvalAttestedContentSha256(statement);
assert.equal(approvalAttestedContentSha256({
  ...statement,
  attestedContentSha256: 'f'.repeat(64),
  signedApprovalFile: 'changed.pdf',
  signedApprovalSha256: 'e'.repeat(64)
}), contentHash);
assert.notEqual(approvalAttestedContentSha256({ ...statement, conclusion: 'changed decision' }), contentHash);

console.log('launch approval PDF searchable-text binding tests passed');
