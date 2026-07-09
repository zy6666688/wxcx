'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.resolve(__dirname, '..', 'issuer-ui', 'src', 'sample-main.jsx'), 'utf8');
const coordinateSource = fs.readFileSync(path.resolve(__dirname, '..', 'issuer-ui', 'src', 'sample-coordinate-editor.jsx'), 'utf8');
const coordinateGeometrySource = fs.readFileSync(path.resolve(__dirname, '..', 'issuer-ui', 'src', 'sample-coordinate-geometry.mjs'), 'utf8');
const apiSource = fs.readFileSync(path.resolve(__dirname, '..', 'issuer-ui', 'src', 'api.js'), 'utf8');
const styles = fs.readFileSync(path.resolve(__dirname, '..', 'issuer-ui', 'src', 'sample-styles.css'), 'utf8');
[
  '/issuer/events', '/issuer/api/invoice-inventory', '/issuer/api/tax-reporting',
  '/provider-submit', '/manual-complete', 'X-Admin-Key', 'formalInvoiceNumber',
  'tdesign-react', "from 'xlsx'", 'new EventSource', 'useTransition(', 'useId(',
  'localStorage', 'Authorization', 'Bearer '
].forEach((marker) => assert.equal(source.includes(marker), false, marker));
assert.match(source, /\/issuer\/api\/requests\/\$\{encodeURIComponent\(request\.id\)\}\/sample/);
assert.match(source, /setInterval\(\(\) => load\(true\), 15000\)/);

assert.match(source, /const SAMPLE_FILTERS/);
assert.match(source, /全部/);
assert.match(source, /可编辑/);
assert.match(source, /只读 \/ 异常/);
assert.match(source, /function sampleRequestView/);
assert.match(source, /requestCounts/);

['产品模式', '主体核验', '执行决策', 'Revision', 'Snapshot Hash'].forEach((label) => {
  assert.match(source, new RegExp(label));
});
assert.match(source, /function buildSampleDraftDiff/);
assert.match(source, /将变更字段摘要/);
assert.match(source, /disabled=\{busy \|\| !editable \|\| !changes\.length\}/);

assert.match(source, /function evidenceCompleteness/);
assert.match(source, /附件与证据完整性/);
assert.match(source, /requestedProfile/);
assert.match(source, /\/issuer\/api\/seller-profile-change-requests\/\$\{encodeURIComponent\(item\.id\)\}\/evidence\/\$\{encodeURIComponent\(evidence\.attachmentId\)\}\/download/);
assert.match(source, /credentials: 'same-origin'/);
assert.doesNotMatch(apiSource, /localStorage|Authorization|Bearer /);
assert.match(apiSource, /credentials: 'same-origin'/);
assert.match(apiSource, /X-CSRF-Token/);
assert.doesNotMatch(source, /JSON\.stringify\(\{\s*kind:\s*item\.kind/);

assert.match(source, /\/admin\/api\/system\/production-readiness\?strict=1&profile=sample_only/);
assert.match(source, /function governanceSummary/);
assert.match(source, /放行结论/);
assert.match(source, /阻断摘要/);
assert.match(source, /原始检查响应/);

assert.match(source, /SampleCoordinateEditor/);
assert.match(source, /坐标校准/);
assert.match(coordinateSource, /\/admin\/api\/system\/sample-coordinate-drafts/);
assert.match(coordinateSource, /重新拉框/);
assert.match(coordinateSource, /drawField\(field, drag\.start, point, page\)/);
assert.match(coordinateGeometrySource, /Math\.min\(start\.x, end\.x\)/);
assert.match(coordinateGeometrySource, /Math\.abs\(end\.x - start\.x\)/);
assert.match(coordinateSource, /保存的是草稿/);
assert.doesNotMatch(coordinateSource, /localStorage|Authorization|Bearer |tdesign-react|evidenceBundleSha256|official_signed/);

['sample-filter-bar', 'sample-contract-summary', 'sample-change-summary', 'evidence-list', 'governance-summary', 'coordinate-editor-grid', 'coordinate-stage', 'coordinate-box'].forEach((className) => {
  assert.match(styles, new RegExp(`\\.${className}`));
});

console.log('issuer sample-only artifact tests passed');
