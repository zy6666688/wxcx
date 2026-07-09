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
  userConsents: [],
  auditEvents: [],
  sampleCoordinateDrafts: [],
  sellerProfileChangeRequests: [],
  tenantInvitations: [],
  tenantCustomers: [],
  fileArchiveJobs: [],
  fileScanEvents: [],
  opsRunReports: [],
  supportAccessAudit: [],
  invoiceMenus: {},
  clientInvoiceMenuItems: [],
  taxMappings: {},
  accountSubjects: {},
  batches: [],
  invoiceRequests: [],
  invoiceLifecycleActions: [],
  invoiceRequestEvents: [],
  invoiceJobs: [],
  invoiceProviderLogs: [],
  executionPermits: [],
  automationJobs: [],
  automationApprovals: [],
  automationPolicyEvents: [],
  automationCapabilities: [],
  taxTerminals: [],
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
const DIRECT_HOT_COLLECTIONS = [
  'invoiceRequests',
  'invoiceRequestEvents',
  'automationJobs',
  'invoiceFiles'
];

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

function assertNoDirectHotCollectionMutation(before, after) {
  for (const collection of DIRECT_HOT_COLLECTIONS) {
    if (JSON.stringify(before[collection]) === JSON.stringify(after[collection])) continue;
    const error = new Error(`Direct mode requires the PostgreSQL repository for ${collection}`);
    error.code = 'HOT_COLLECTION_REQUIRES_REPOSITORY';
    error.statusCode = 500;
    error.collection = collection;
    throw error;
  }
}

function updateStore(mutator) {
  const run = async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const store = await readStore();
      const previousStore = config.storageBackend === 'postgres' ? structuredClone(store) : null;
      const result = await mutator(store);
      if (config.storageBackend === 'postgres' && config.hotStoreMode === 'direct') {
        assertNoDirectHotCollectionMutation(previousStore, store);
      }
      try {
        if (config.storageBackend === 'sqlite') {
          await sqliteStore().writeSqliteStore(store);
        } else if (config.storageBackend === 'postgres') {
          await postgresStore().writePostgresStore(store, { previousStore });
        } else {
          const temporaryFile = `${config.dataFile}.tmp`;
          await fsp.writeFile(temporaryFile, JSON.stringify(store, null, 2), 'utf8');
          await fsp.rename(temporaryFile, config.dataFile);
        }
        return result;
      } catch (error) {
        if (!['STORE_WRITE_CONFLICT', 'EPERM', 'EBUSY'].includes(error.code) || attempt === 9) throw error;
        await new Promise((resolve) => setTimeout(resolve, 10 + Math.floor(Math.random() * 40)));
      }
    }
    throw new Error('存储写入重试失败');
  };
  if (config.storageBackend === 'postgres' && config.hotStoreMode === 'direct') {
    return run();
  }
  const operation = writeQueue.catch(() => {}).then(run);
  writeQueue = operation.catch(() => {});
  return operation;
}

module.exports = {
  DIRECT_HOT_COLLECTIONS,
  EMPTY_STORE,
  assertNoDirectHotCollectionMutation,
  readStore,
  updateStore
};
