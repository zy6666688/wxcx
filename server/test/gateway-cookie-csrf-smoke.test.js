'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  assertClearedSessionCookie,
  assertSessionCookie,
  validateSmokeTarget,
  writeSanitizedReport
} = require('../scripts/smoke-admin-cookie-csrf');

const cookie = assertSessionCookie('__Host-quchuang_admin_session=abcdefghijklmnopqrstuvwxyz_ABCDEFGHIJKLMN0123456789; Path=/; Secure; HttpOnly; SameSite=Strict');
assert.match(cookie, /^__Host-quchuang_admin_session=/);
assert.throws(() => assertSessionCookie('__Host-quchuang_admin_session=short; Path=/; Secure; HttpOnly; SameSite=Strict'));
assert.throws(() => assertSessionCookie('__Host-quchuang_admin_session=abcdefghijklmnopqrstuvwxyz_ABCDEFGHIJKLMN0123456789; Path=/; Secure; SameSite=Strict'));
assert.throws(() => assertSessionCookie('__Host-quchuang_admin_session=abcdefghijklmnopqrstuvwxyz_ABCDEFGHIJKLMN0123456789; Path=/; Secure; HttpOnly; SameSite=Strict; Domain=example.com'));

assert.doesNotThrow(() => assertClearedSessionCookie([
  'gateway_cookie=value; Path=/; Secure',
  '__Host-quchuang_admin_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict'
]));
assert.throws(() => assertClearedSessionCookie('__Host-quchuang_admin_session=; Path=/; Max-Age=0; Secure; SameSite=Strict'));

assert.doesNotThrow(() => validateSmokeTarget(
  'https://candidate-v2.service.env.candidate.example.com',
  'admin.example.com',
  'candidate.example.com'
));
assert.doesNotThrow(() => validateSmokeTarget(
  'https://admin.example.com',
  'admin.example.com',
  'candidate.example.com'
));
for (const untrusted of [
  'https://attacker.example',
  'https://candidate.example.com.attacker.example',
  'https://candidate-v2.candidate.example.com:8443',
  'https://candidate-v2.candidate.example.com/redirect'
]) {
  assert.throws(() => validateSmokeTarget(untrusted, 'admin.example.com', 'candidate.example.com'));
}

const reportDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-smoke-report-'));
const reportFile = path.join(reportDirectory, 'report.json');
writeSanitizedReport(reportFile, {
  ok: true,
  checkedAt: '2026-07-21T00:00:00.000Z',
  adminHost: 'admin.example.com',
  gatewayAuthorizationRequired: true,
  setCookie: true,
  cookie: true,
  origin: true,
  csrfHeader: true,
  revoked: true,
  cookieValue: 'must-not-leak',
  csrfToken: 'must-not-leak',
  password: 'must-not-leak'
});
const reportText = fs.readFileSync(reportFile, 'utf8');
const report = JSON.parse(reportText);
assert.equal(report.artifactClass, 'sample_only_gateway_cookie_csrf_smoke');
assert.equal(report.checks.origin, true);
assert.doesNotMatch(reportText, /must-not-leak|cookieValue|csrfToken|password/);
fs.rmSync(reportDirectory, { recursive: true, force: true });

console.log('admin gateway cookie parser test passed');
