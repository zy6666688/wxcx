function hash(value) {
  let result = 2166136261;
  const text = JSON.stringify(value == null ? '' : value);
  for (let index = 0; index < text.length; index += 1) {
    result ^= text.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return (result >>> 0).toString(36);
}

function createIdempotencyKey(scope, seed) {
  const suffix = seed === undefined
    ? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    : hash(seed);
  return `${scope}-${suffix}`;
}

module.exports = { createIdempotencyKey };
