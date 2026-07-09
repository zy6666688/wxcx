const crypto = require('node:crypto');

const COLLECTIONS = [
  ['companies', 'companies', 'array'],
  ['tenantCompanies', 'tenant_companies', 'array'],
  ['sellerProfiles', 'seller_profiles', 'object'],
  ['users', 'users', 'object'],
  ['sessions', 'client_sessions', 'object'],
  ['adminSessions', 'admin_sessions', 'object'],
  ['accounts', 'accounts', 'object'],
  ['usage', 'api_usage', 'object'],
  ['queryCache', 'query_cache', 'object'],
  ['logs', 'system_logs', 'array'],
  ['tenants', 'tenants', 'object'],
  ['tenantMembers', 'tenant_members', 'array'],
  ['roles', 'roles', 'array'],
  ['memberRoles', 'member_roles', 'array'],
  ['tenantSettings', 'tenant_settings', 'object'],
  ['userConsents', 'user_consents', 'array'],
  ['auditEvents', 'audit_events', 'array'],
  ['sampleCoordinateDrafts', 'sample_coordinate_drafts', 'array'],
  ['sellerProfileChangeRequests', 'seller_profile_change_requests', 'array'],
  ['tenantInvitations', 'tenant_invitations', 'array'],
  ['tenantCustomers', 'tenant_customers', 'array'],
  ['fileArchiveJobs', 'file_archive_jobs', 'array'],
  ['fileScanEvents', 'file_scan_events', 'array'],
  ['opsRunReports', 'ops_run_reports', 'array'],
  ['supportAccessAudit', 'support_access_audit', 'array'],
  ['invoiceMenus', 'invoice_menus', 'object'],
  ['clientInvoiceMenuItems', 'client_invoice_menu_items', 'array'],
  ['taxMappings', 'tax_mappings', 'object'],
  ['accountSubjects', 'account_subjects', 'object'],
  ['batches', 'batches', 'array'],
  ['invoiceRequests', 'invoice_requests', 'array'],
  ['invoiceLifecycleActions', 'invoice_lifecycle_actions', 'array'],
  ['invoiceRequestEvents', 'invoice_request_events', 'array'],
  ['invoiceJobs', 'invoice_jobs', 'array'],
  ['invoiceProviderLogs', 'invoice_provider_logs', 'array'],
  ['executionPermits', 'execution_permits', 'array'],
  ['invoiceInventoryLots', 'invoice_inventory_lots', 'array'],
  ['invoiceInventoryOperations', 'invoice_inventory_operations', 'array'],
  ['taxReportingRecords', 'tax_reporting_records', 'array'],
  ['automationJobs', 'automation_jobs', 'array'],
  ['automationApprovals', 'automation_approvals', 'array'],
  ['automationPolicyEvents', 'automation_policy_events', 'array'],
  ['automationCapabilities', 'automation_capabilities', 'array'],
  ['taxTerminals', 'tax_terminals', 'array'],
  ['vmPool', 'vm_pool', 'array'],
  ['vmAgents', 'vm_agents', 'array'],
  ['exceptionTasks', 'exception_tasks', 'array'],
  ['idempotencyKeys', 'idempotency_keys', 'array'],
  ['clientMessages', 'client_messages', 'array'],
  ['attachments', 'attachments', 'array'],
  ['invoiceFiles', 'invoice_files', 'array'],
  ['subscriptionIntents', 'subscription_intents', 'array'],
  ['notificationLogs', 'notification_logs', 'array'],
  ['paymentOrders', 'payment_orders', 'array'],
  ['billingAccounts', 'billing_accounts', 'object']
].map(([collection, table, kind]) => ({ collection, table, kind }));

const DERIVED_TABLES = [
  'invoice_request_items',
  'invoice_request_checks'
];

// Legal and security evidence is immutable after it reaches durable storage.
// A stale whole-store snapshot must never rewrite or remove these rows.
const APPEND_ONLY_TABLES = new Set([
  'user_consents',
  'audit_events',
  'invoice_request_events'
]);

function stableHash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
}

function entityKey(collection, value, fallbackKey, index) {
  if (fallbackKey) return String(fallbackKey);
  if (value && typeof value === 'object') {
    if (value.id) return String(value.id);
    if (value.tokenHash) return String(value.tokenHash);
    if (value.requestNo) return String(value.requestNo);
    if (value.orderNo) return String(value.orderNo);
    if (value.accountId && value.tenantId) return `${value.tenantId}:${value.accountId}`;
    if (value.accountId) return String(value.accountId);
    if (value.taxNumber) return String(value.taxNumber);
    if (value.companyName) return `${collection}:${stableHash(value.companyName)}`;
  }
  return `${collection}:${index}:${stableHash(JSON.stringify(value))}`;
}

function valueTenantId(collection, key, value) {
  if (value && typeof value === 'object') {
    return String(value.tenantId || value.tenant_id || value.tenant || '');
  }
  if (
    collection === 'sellerProfiles'
    || collection === 'invoiceMenus'
    || collection === 'taxMappings'
    || collection === 'accountSubjects'
    || collection === 'tenantSettings'
    || collection === 'tenants'
  ) {
    return String(key || '');
  }
  return '';
}

function valueAccountId(value) {
  return value && typeof value === 'object' ? String(value.accountId || value.account_id || '') : '';
}

function valueRequestId(value) {
  return value && typeof value === 'object'
    ? String(value.invoiceRequestId || value.requestId || value.id && value.requestNo ? value.id : '')
    : '';
}

function valueStatus(value) {
  return value && typeof value === 'object' ? String(value.status || '') : '';
}

function nowIso() {
  return new Date().toISOString();
}

function normalizedTimestamp(value, fallback = nowIso()) {
  if (value === undefined || value === null || value === '') return fallback;
  const numeric = typeof value === 'number' || /^\d{10,13}$/.test(String(value))
    ? Number(value)
    : NaN;
  const date = new Date(Number.isFinite(numeric) && numeric < 100000000000 ? numeric * 1000 : (
    Number.isFinite(numeric) ? numeric : value
  ));
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

function collectionRows(store) {
  const rowsByTable = new Map();
  COLLECTIONS.forEach((definition) => {
    const source = store[definition.collection];
    const rows = [];
    if (definition.kind === 'object') {
      Object.entries(source || {}).forEach(([key, value], index) => {
        rows.push(rowFromValue(definition.collection, key, value, index));
      });
    } else {
      (Array.isArray(source) ? source : []).forEach((value, index) => {
        rows.push(rowFromValue(definition.collection, '', value, index));
      });
    }
    rowsByTable.set(definition.table, rows);
  });
  rowsByTable.set('invoice_request_items', invoiceItemRows(store));
  rowsByTable.set('invoice_request_checks', invoiceCheckRows(store));
  return rowsByTable;
}

function rowFromValue(collection, key, value, index) {
  const rowKey = entityKey(collection, value, key, index);
  return {
    entityKey: rowKey,
    tenantId: valueTenantId(collection, key, value),
    accountId: valueAccountId(value),
    invoiceRequestId: valueRequestId(value),
    status: valueStatus(value),
    sortOrder: index,
    payload: value,
    createdAt: normalizedTimestamp(value && typeof value === 'object' ? value.createdAt : ''),
    updatedAt: normalizedTimestamp(value && typeof value === 'object' ? value.updatedAt : '')
  };
}

function invoiceItemRows(store) {
  return (store.invoiceRequests || []).flatMap((request) => (
    (request.items || []).map((item, index) => ({
      entityKey: `${request.id || request.requestNo}:item:${item.sequence || index + 1}`,
      tenantId: String(request.tenantId || ''),
      accountId: String(request.accountId || ''),
      invoiceRequestId: String(request.id || ''),
      status: String(request.status || ''),
      sortOrder: index,
      payload: {
        ...item,
        invoiceRequestId: request.id || '',
        requestNo: request.requestNo || ''
      },
      createdAt: normalizedTimestamp(request.createdAt),
      updatedAt: normalizedTimestamp(request.updatedAt)
    }))
  ));
}

function invoiceCheckRows(store) {
  return (store.invoiceRequests || []).flatMap((request) => {
    const policyChecks = (request.policyChecks || []).map((check, index) => ({
      source: 'policyChecks',
      index,
      check
    }));
    const submissionChecks = (request.submissionChecks || []).map((check, index) => ({
      source: 'submissionChecks',
      index,
      check
    }));
    return [...policyChecks, ...submissionChecks].map((entry, sortOrder) => ({
      entityKey: `${request.id || request.requestNo}:${entry.source}:${entry.index}`,
      tenantId: String(request.tenantId || ''),
      accountId: String(request.accountId || ''),
      invoiceRequestId: String(request.id || ''),
      status: String(entry.check.status || ''),
      sortOrder,
      payload: {
        ...entry.check,
        source: entry.source,
        invoiceRequestId: request.id || '',
        requestNo: request.requestNo || ''
      },
      createdAt: normalizedTimestamp(request.createdAt),
      updatedAt: normalizedTimestamp(request.updatedAt)
    }));
  });
}

function storeFromRows(emptyStore, rowsByCollection) {
  const store = { ...emptyStore };
  COLLECTIONS.forEach((definition) => {
    const rows = rowsByCollection.get(definition.collection) || [];
    if (definition.kind === 'object') {
      store[definition.collection] = {};
      rows
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .forEach((row) => {
          store[definition.collection][row.entityKey] = row.payload;
        });
    } else {
      store[definition.collection] = rows
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((row) => row.payload);
    }
  });
  return store;
}

function expectedCounts(store) {
  return {
    invoiceRequests: (store.invoiceRequests || []).length,
    invoiceRequestItems: (store.invoiceRequests || [])
      .reduce((sum, request) => sum + (request.items || []).length, 0),
    invoiceRequestChecks: (store.invoiceRequests || [])
      .reduce((sum, request) => (
        sum + (request.policyChecks || []).length + (request.submissionChecks || []).length
      ), 0),
    attachments: (store.attachments || []).length,
    invoiceFiles: (store.invoiceFiles || []).length,
    tenantMembers: (store.tenantMembers || []).length,
    userConsents: (store.userConsents || []).length,
    auditEvents: (store.auditEvents || []).length,
    sellerProfileChangeRequests: (store.sellerProfileChangeRequests || []).length,
    clientMessages: (store.clientMessages || []).length,
    paymentOrders: (store.paymentOrders || []).length,
    batches: (store.batches || []).length
  };
}

module.exports = {
  APPEND_ONLY_TABLES,
  COLLECTIONS,
  DERIVED_TABLES,
  collectionRows,
  expectedCounts,
  storeFromRows
};
