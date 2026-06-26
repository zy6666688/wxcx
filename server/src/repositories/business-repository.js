const { readStore, updateStore } = require('../store');

async function readBusinessState() {
  return readStore();
}

function updateBusinessState(mutator) {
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
