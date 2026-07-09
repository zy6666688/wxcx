const fs = require('node:fs');
const config = require('../config');
const { EMPTY_STORE, readStore } = require('../store');
const { isSampleOnlyBuild } = require('../runtime-artifact-contract');
const sampleOnlyBuild = isSampleOnlyBuild();
const postgresStore = require('./postgres-store');

function backendModule() {
  if (config.storageBackend === 'sqlite') return sampleOnlyBuild ? null : require('./sqlite-store');
  if (config.storageBackend === 'postgres') return postgresStore;
  return null;
}

async function importAppState() {
  const backend = backendModule();
  if (!backend || !backend.importAppStateStore) {
    return {
      ok: false,
      backend: config.storageBackend,
      message: '当前存储后端不支持 app_state 导入'
    };
  }
  return backend.importAppStateStore(EMPTY_STORE);
}

async function verifyStorage() {
  const backend = backendModule();
  if (backend && backend.verifySqliteStore) return backend.verifySqliteStore(EMPTY_STORE);
  if (backend && backend.verifyPostgresStore) return backend.verifyPostgresStore(EMPTY_STORE);
  const store = await readStore();
  return {
    ok: true,
    backend: config.storageBackend,
    usesFormalTables: false,
    message: 'JSON 后端没有正式表可校验',
    counts: {
      invoiceRequests: store.invoiceRequests.length,
      attachments: store.attachments.length,
      tenantMembers: store.tenantMembers.length
    }
  };
}

async function getStorageHealth() {
  const backend = backendModule();
  if (backend && backend.getSqliteStorageHealth) return backend.getSqliteStorageHealth();
  if (backend && backend.getPostgresStorageHealth) return backend.getPostgresStorageHealth();
  return {
    backend: config.storageBackend,
    usesFormalTables: false,
    dataFile: config.dataFile,
    dataFileExists: fs.existsSync(config.dataFile)
  };
}

module.exports = {
  getStorageHealth,
  importAppState,
  verifyStorage
};
