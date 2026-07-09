'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'routes', 'sample-only-admin-routes.js'), 'utf8');
['file-archive-service', 'ops-report-service', 'backup-runs', 'restore-drills', 'issuance-evidence'].forEach((marker) => {
  assert.equal(source.includes(marker), false, marker);
});
assert.match(source, /platform\.release\.manage/);
assert.match(source, /tax-policy-baseline\/activate/);
assert.match(source, /sample-coordinate-drafts/);
assert.match(source, /listSampleCoordinateDrafts/);
assert.match(source, /saveSampleCoordinateDraft/);
assert.match(source, /deleteSampleCoordinateDraft/);
assert.match(source, /exportSampleCoordinateDrafts/);
assert.doesNotMatch(source, /sample-coordinate-drafts\/(?:apply|activate|publish)/);

console.log('sample-only admin route surface tests passed');
