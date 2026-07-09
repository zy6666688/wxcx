'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const file = path.resolve(__dirname, '..', 'src', 'routes', 'sample-only-issuer-routes.js');
const source = fs.readFileSync(file, 'utf8');
[
  'invoice-job-service', 'invoice-lifecycle-service', 'control-center-command-service',
  'invoice-inventory-service', 'tax-reporting-service', 'vm-orchestrator',
  'provider-submit', 'manual-complete', '/issuer/events'
].forEach((marker) => assert.equal(source.includes(marker), false, marker));
assert.match(source, /assertSampleOnly\(\)/);
assert.match(source, /updateIssuerSample/);

console.log('sample-only issuer route surface tests passed');
