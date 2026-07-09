const { readStore, updateStore } = require('../store');
const config = require('../config');
let hotRepository;

function postgresHotRepository() {
  if (!hotRepository) hotRepository = require('./postgres-hot-repository');
  return hotRepository;
}

async function readBusinessState(options = {}) {
  if (config.storageBackend === 'postgres' && config.hotStoreMode === 'direct' && options.directScope) {
    return postgresHotRepository().readScopedBusinessSnapshot(options.directScope);
  }
  return readStore();
}

function updateBusinessState(mutator, options = {}) {
  if (config.storageBackend === 'postgres' && config.hotStoreMode === 'direct' && options.directScope) {
    return postgresHotRepository().runScopedBusinessCommand(options.directScope, mutator);
  }
  return updateStore(mutator);
}

async function appendBusinessEvent(collection, event, limit = 10000) {
  return updateBusinessState((store) => {
    store[collection] = Array.isArray(store[collection]) ? store[collection] : [];
    store[collection].unshift(event);
    store[collection] = store[collection].slice(0, limit);
    return event;
  });
}

module.exports = {
  appendBusinessEvent,
  readBusinessState,
  updateBusinessState
};
