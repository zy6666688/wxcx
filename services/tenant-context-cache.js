const DEFAULT_TTL_MS = 20000;
const entries = new Map();
let hiddenAt = 0;

function load(key, loader, options = {}) {
  const now = Date.now();
  const current = entries.get(key);
  if (!options.forceRefresh && current) {
    if (current.promise) return current.promise;
    if (current.expiresAt > now) return Promise.resolve(current.value);
  }
  const promise = Promise.resolve().then(loader);
  entries.set(key, { promise, expiresAt: 0 });
  return promise.then((value) => {
    entries.set(key, {
      value,
      expiresAt: Date.now() + Number(options.ttlMs || DEFAULT_TTL_MS)
    });
    return value;
  }, (error) => {
    if (entries.get(key)?.promise === promise) entries.delete(key);
    throw error;
  });
}

function invalidate(key) {
  if (key) entries.delete(key);
  else entries.clear();
}

function markHidden(now = Date.now()) {
  hiddenAt = now;
}

function resume(now = Date.now()) {
  if (hiddenAt && now - hiddenAt >= DEFAULT_TTL_MS) invalidate();
  hiddenAt = 0;
}

module.exports = {
  invalidate,
  load,
  markHidden,
  resume
};
