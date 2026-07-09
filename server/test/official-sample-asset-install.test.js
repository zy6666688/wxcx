'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  buildInstallPlan,
  resolveRuntimeDestination
} = require('../scripts/install-official-sample-assets');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'official-sample-assets-'));
try {
  const evidenceRoot = path.join(root, 'evidence');
  const publicRoot = path.join(root, 'public');
  const rendered = path.join(evidenceRoot, 'official', 'rendered.png');
  fs.mkdirSync(path.dirname(rendered), { recursive: true });
  fs.writeFileSync(rendered, 'official-png-bytes');
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(rendered)).digest('hex');
  const expected = [{
    templateKey: 'digital',
    variantKey: 'digital-normal',
    template: { imagePath: '/assets/invoice-samples/official/digital-normal.png' }
  }];
  const manifest = { templates: [{
    templateKey: 'digital',
    variantKey: 'digital-normal',
    renderedImage: 'official/rendered.png',
    renderedSha256: sha256
  }] };
  const plan = buildInstallPlan({ manifest, expectedVariants: expected, evidenceRoot, publicRoot });
  assert.equal(plan.length, 1);
  assert.equal(plan[0].source, rendered);
  assert.equal(plan[0].destination, path.join(publicRoot, 'assets', 'invoice-samples', 'official', 'digital-normal.png'));
  assert.throws(
    () => resolveRuntimeDestination(publicRoot, '/assets/invoice-samples/candidate.png'),
    /official/
  );
  manifest.templates[0].renderedSha256 = '0'.repeat(64);
  assert.throws(
    () => buildInstallPlan({ manifest, expectedVariants: expected, evidenceRoot, publicRoot }),
    /哈希不匹配/
  );
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('official sample asset installer test passed');
