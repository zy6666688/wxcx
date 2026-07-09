const assert = require('node:assert/strict');
const {
  DIRECT_HOT_COLLECTIONS,
  assertNoDirectHotCollectionMutation
} = require('../src/store');

const before = Object.fromEntries(DIRECT_HOT_COLLECTIONS.map((collection) => [collection, []]));
assert.doesNotThrow(() => assertNoDirectHotCollectionMutation(before, structuredClone(before)));

for (const collection of DIRECT_HOT_COLLECTIONS) {
  const after = structuredClone(before);
  after[collection].push({ id: `${collection}-1` });
  assert.throws(
    () => assertNoDirectHotCollectionMutation(before, after),
    (error) => error.code === 'HOT_COLLECTION_REQUIRES_REPOSITORY'
      && error.collection === collection
  );
}

console.log('hot store boundary tests passed');
