const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const config = require('./config');

const EMPTY_STORE = {
  companies: [],
  tenantCompanies: [],
  sellerProfiles: {},
  users: {},
  sessions: {},
  adminSessions: {},
  accounts: {},
  usage: {},
  queryCache: {},
  logs: [],
  tenants: {},
  tenantMembers: [],
  roles: [],
  memberRoles: [],
  tenantSettings: {},
  tenantInvitations: [],
  tenantCustomers: [],
  fileArchiveJobs: [],
  fileScanEvents: [],
  opsRunReports: [],
  invoiceMenus: {},
  taxMappings: {},
  accountSubjects: {},
  batches: [],
  invoiceRequests: [],
  invoiceLifecycleActions: [],
  invoiceRequestEvents: [],
  invoiceJobs: [],
  invoiceProviderLogs: [],
  automationJobs: [],
  automationApprovals: [],
  vmPool: [],
  vmAgents: [],
  exceptionTasks: [],
  idempotencyKeys: [],
  clientMessages: [],
  attachments: [],
  invoiceFiles: [],
  subscriptionIntents: [],
  notificationLogs: [],
  paymentOrders: [],
  billingAccounts: {}
};

let writeQueue = Promise.resolve();
let sqliteStoreModule;
let postgresStoreModule;

function sqliteStore() {
  if (!sqliteStoreModule) {
    sqliteStoreModule = require('./db/sqlite-store');
  }
  return sqliteStoreModule;
}

function postgresStore() {
  if (!postgresStoreModule) {
    postgresStoreModule = require('./db/postgres-store');
  }
  return postgresStoreModule;
}

async function ensureStore() {
  await fsp.mkdir(path.dirname(config.dataFile), { recursive: true });
  if (!fs.existsSync(config.dataFile)) {
    await fsp.writeFile(config.dataFile, JSON.stringify(EMPTY_STORE, null, 2), 'utf8');
  }
}

async function readStore() {
  if (config.storageBackend === 'sqlite') {
    return sqliteStore().readSqliteStore(EMPTY_STORE);
  }
  if (config.storageBackend === 'postgres') {
    return postgresStore().readPostgresStore(EMPTY_STORE);
  }
  await ensureStore();
  const content = await fsp.readFile(config.dataFile, 'utf8');
  return { ...EMPTY_STORE, ...JSON.parse(content) };
}

function updateStore(mutator) {
  const operation = writeQueue.catch(() => {}).then(async () => {
    const store = await readStore();
    const result = await mutator(store);
    if (config.storageBackend === 'sqlite') {
      await sqliteStore().writeSqliteStore(store);
    } else if (config.storageBackend === 'postgres') {
      await postgresStore().writePostgresStore(store);
    } else {
      const temporaryFile = `${config.dataFile}.tmp`;
      await fsp.writeFile(temporaryFile, JSON.stringify(store, null, 2), 'utf8');
      await fsp.rename(temporaryFile, config.dataFile);
    }
    return result;
  });
  writeQueue = operation.catch(() => {});
  return operation;
}

module.exports = {
  EMPTY_STORE,
  readStore,
  updateStore
};
