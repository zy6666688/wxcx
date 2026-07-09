'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function run() {
  const geometry = await import(pathToFileURL(path.resolve(__dirname, '..', 'issuer-ui', 'src', 'sample-coordinate-geometry.mjs')).href);
  const page = { width: 210, height: 105 };
  const original = { fieldPath: 'form.companyName', x: 1, y: 2, w: 3, h: 4 };
  const forward = geometry.drawField(original, { x: 10, y: 20 }, { x: 40, y: 35 }, page);
  const reverse = geometry.drawField(original, { x: 40, y: 35 }, { x: 10, y: 20 }, page);
  assert.deepEqual(forward, { ...original, x: 10, y: 20, w: 30, h: 15 });
  assert.deepEqual(reverse, forward);

  assert.deepEqual(
    geometry.clampField({ ...original, x: 205, y: 103, w: 20, h: 10 }, page),
    { ...original, x: 190, y: 95, w: 20, h: 10 }
  );
  assert.deepEqual(geometry.overlapPairs([
    { fieldPath: 'a', x: 0, y: 0, w: 10, h: 10 },
    { fieldPath: 'b', x: 10, y: 0, w: 5, h: 5 }
  ]), []);
  assert.deepEqual(geometry.overlapPairs([
    { fieldPath: 'a', x: 0, y: 0, w: 10, h: 10 },
    { fieldPath: 'b', x: 9, y: 9, w: 5, h: 5 }
  ]), [['a', 'b']]);
  const issues = geometry.geometryIssues({
    page,
    fields: [
      { fieldPath: 'a', x: 0, y: 0, w: 10, h: 10 },
      { fieldPath: 'b', x: 9, y: 9, w: 5, h: 5 },
      { fieldPath: 'c', x: 205, y: 100, w: 10, h: 10 }
    ]
  });
  assert.deepEqual(issues.overlapPairs, [['a', 'b']]);
  assert.deepEqual(issues.outOfBounds, ['c']);
  assert.deepEqual([...issues.invalidIndexes], [2, 0, 1]);
  console.log('sample coordinate geometry tests passed');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
