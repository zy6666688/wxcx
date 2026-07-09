const crypto = require('node:crypto');
const config = require('./config');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const {
  PLATFORM_RELEASE_ROLE,
  PLATFORM_TENANT_ID,
  ROLE_PERMISSIONS,
  hashPassword,
  validateAssignableRoles
} = require('./rbac-service');
const {
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium
} = require('../../utils/business-scenario-config');
const { normalizeTaxMethod, resolveTaxPolicy } = require('../../utils/tax-policy');
const { profileReadiness } = require('./seller-profile-runtime');
const { isSampleOnlyBuild } = require('./runtime-artifact-contract');
const sampleOnlyBuild = isSampleOnlyBuild();
const defaultAutomationPolicy = sampleOnlyBuild
  ? () => ({
      enabled: false,
      status: 'product_sample_only',
      authorizationId: '',
      version: '',
      approvedBy: '',
      approvedAt: '',
      expiresAt: '',
      revokedAt: '',
      allowBlue: false,
      allowRed: false,
      singleBlueLimitCents: 0,
      singleRedLimitCents: 0,
      dailyAutoLimitCents: 0,
      credentialVersion: '',
      capabilityKeys: [],
      regions: []
    })
  : require('./automation-policy-service').defaultAutomationPolicy;

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CUSTOMER_STATUSES = ['active', 'paused', 'archived'];

function nowIso() {
  return new Date().toISOString();
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function cleanText(value, maxLength = 120) {
  return String(value || '').trim().slice(0, maxLength);
}

function cleanRoleList(value) {
  const roles = Array.isArray(value) ? value : String(value || '').split(',');
  return roles.map((item) => cleanText(item, 80)).filter(Boolean).slice(0, 10);
}

function cleanTags(value) {
  const tags = Array.isArray(value) ? value : String(value || '').split(',');
  return Array.from(new Set(tags.map((item) => cleanText(item, 40)).filter(Boolean))).slice(0, 20);
}

function cleanObject(value, maxKeys = 30) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).slice(0, maxKeys).map(([key, item]) => [
    cleanText(key, 80),
    typeof item === 'object' ? item : cleanText(item, 300)
  ]).filter(([key]) => key));
}

function tenantIdFor(identity, inputTenantId = '') {
  if (identity.allTenants) return cleanText(inputTenantId || identity.tenantId || 'default', 80) || 'default';
  return identity.tenantId;
}

function defaultSettings(tenantId) {
  return {
    tenantId,
    fileRetentionDays: config.fileRetentionDays,
    uploadPolicy: {
      maxAttachmentBytes: config.maxAttachmentBytes,
      fileScanMode: config.fileScanMode
    },
    quotaPolicy: {
      dailyLimit: config.dailyLimit,
      burstLimit: config.burstLimit,
      burstWindowMs: config.burstWindowMs
    },
    providerModes: {
      companyProvider: config.companyProvider,
      ocrProvider: config.ocrProvider,
      paymentMode: config.paymentMode,
      issuerMode: config.issuerMode
    },
    automationPolicy: defaultAutomationPolicy(),
    updatedAt: ''
  };
}

function defaultPreferences(tenantId) {
  return {
    tenantId,
    avatarAttachmentId: '',
    avatarUrl: '',
    autoAuditEnabled: false,
    sendQuotaEnabled: false,
    wechatGroupName: '',
    defaultInvoiceMedium: 'digital',
    defaultInvoiceKind: 'normal',
    defaultBusinessScenario: 'normal',
    preferenceFileAttachmentId: '',
    updatedAt: ''
  };
}

function normalizeTenantPreferences(input = {}, current = {}, tenantId = '') {
  return {
    ...defaultPreferences(tenantId),
    ...current,
    avatarAttachmentId: cleanText(input.avatarAttachmentId !== undefined ? input.avatarAttachmentId : current.avatarAttachmentId, 120),
    avatarUrl: cleanText(input.avatarUrl !== undefined ? input.avatarUrl : current.avatarUrl, 300),
    autoAuditEnabled: input.autoAuditEnabled !== undefined ? Boolean(input.autoAuditEnabled) : Boolean(current.autoAuditEnabled),
    sendQuotaEnabled: input.sendQuotaEnabled !== undefined ? Boolean(input.sendQuotaEnabled) : Boolean(current.sendQuotaEnabled),
    wechatGroupName: cleanText(input.wechatGroupName !== undefined ? input.wechatGroupName : current.wechatGroupName, 120),
    defaultInvoiceMedium: normalizeInvoiceMedium(input.defaultInvoiceMedium !== undefined ? input.defaultInvoiceMedium : current.defaultInvoiceMedium),
    defaultInvoiceKind: normalizeInvoiceKind(input.defaultInvoiceKind !== undefined ? input.defaultInvoiceKind : current.defaultInvoiceKind),
    defaultBusinessScenario: normalizeBusinessScenario(input.defaultBusinessScenario !== undefined ? input.defaultBusinessScenario : current.defaultBusinessScenario),
    preferenceFileAttachmentId: cleanText(input.preferenceFileAttachmentId !== undefined ? input.preferenceFileAttachmentId : current.preferenceFileAttachmentId, 120)
  };
}

function publicInvitation(invitation, revealCode = false) {
  return {
    id: invitation.id,
    tenantId: invitation.tenantId,
    accountId: invitation.accountId || '',
    displayName: invitation.displayName || '',
    roles: invitation.roles || [],
    status: invitation.status,
    expiresAt: invitation.expiresAt,
    acceptedAt: invitation.acceptedAt || '',
    createdBy: invitation.createdBy,
    createdAt: invitation.createdAt,
    updatedAt: invitation.updatedAt,
    inviteCode: revealCode ? invitation.inviteCode : ''
  };
}

function publicCustomer(customer) {
  return {
    id: customer.id,
    tenantId: customer.tenantId,
    companyName: customer.companyName,
    shortName: customer.shortName || '',
    taxNumber: customer.taxNumber,
    address: customer.address || '',
    phone: customer.phone || '',
    bankName: customer.bankName || '',
    bankAccount: customer.bankAccount || '',
    recipientEmail: customer.recipientEmail || '',
    recipientPhone: customer.recipientPhone || '',
    entryCode: customer.entryCode || '',
    defaultBusinessScenario: customer.defaultBusinessScenario || 'normal',
    defaultInvoiceMedium: customer.defaultInvoiceMedium || 'digital',
    defaultInvoiceKind: customer.defaultInvoiceKind || 'normal',
    taxMethod: customer.taxMethod || '',
    scenarioDefaults: customer.scenarioDefaults || {},
    ownerMemberId: customer.ownerMemberId || '',
    ownerAccountId: customer.ownerAccountId || '',
    tags: customer.tags || [],
    status: customer.status || 'active',
    lastRequestAt: customer.lastRequestAt || '',
    note: customer.note || '',
    createdAt: customer.createdAt,
    updatedAt: customer.updatedAt
  };
}

function publicCustomerEntry(customer, sellerProfile = {}) {
  const readiness = profileReadiness(sellerProfile);
  const taxPolicy = resolveTaxPolicy({
    sellerTaxpayerType: sellerProfile.taxpayerType,
    businessScenario: customer.defaultBusinessScenario || sellerProfile.defaultBusinessScenario || 'normal',
    taxMethod: customer.taxMethod || sellerProfile.taxMethod,
    sellerIndustry: sellerProfile.industry,
    taxRegion: sellerProfile.taxRegion || sellerProfile.address
  });
  return {
    sellerProfileReady: readiness.sellerProfileReady,
    sellerProfileUpdatedAt: readiness.sellerProfileUpdatedAt,
    blockingFields: readiness.blockingFields,
    taxDecisionBasis: {
      defaultTaxRate: taxPolicy.defaultTaxRate || '',
      version: taxPolicy.version || '',
      source: taxPolicy.source || '',
      reason: taxPolicy.reason || '',
      reviewRequired: Boolean(taxPolicy.requiresIssuerConfirmation)
    },
    entry: {
      code: customer.entryCode || '',
      status: customer.status || 'active',
      active: (customer.status || 'active') === 'active'
    },
    customer: publicCustomer(customer),
    buyer: {
      companyName: customer.companyName,
      taxNumber: customer.taxNumber,
      address: customer.address || '',
      phone: customer.phone || '',
      bankName: customer.bankName || '',
      bankAccount: customer.bankAccount || '',
      headerType: 'company'
    },
    seller: {
      companyName: sellerProfile.companyName || '',
      taxNumber: sellerProfile.taxNumber || '',
      taxpayerType: sellerProfile.taxpayerType || 'general',
      industry: sellerProfile.industry || '',
      taxRegion: sellerProfile.taxRegion || '',
      taxMethod: sellerProfile.taxMethod || 'general'
    },
    defaults: {
      businessScenario: customer.defaultBusinessScenario || sellerProfile.defaultBusinessScenario || 'normal',
      invoiceMedium: customer.defaultInvoiceMedium || sellerProfile.defaultInvoiceMedium || 'digital',
      invoiceKind: customer.defaultInvoiceKind || sellerProfile.defaultInvoiceKind || 'normal',
      taxMethod: customer.taxMethod || sellerProfile.taxMethod || '',
      scenarioFields: customer.scenarioDefaults || {},
      recipientEmail: customer.recipientEmail || '',
      recipientPhone: customer.recipientPhone || ''
    }
  };
}

function normalizeCustomerInput(input = {}, current = {}) {
  return {
    companyName: cleanText(input.companyName !== undefined ? input.companyName : current.companyName, 200),
    shortName: cleanText(input.shortName !== undefined ? input.shortName : current.shortName, 80),
    taxNumber: cleanText(input.taxNumber !== undefined ? input.taxNumber : current.taxNumber, 80).toUpperCase(),
    address: cleanText(input.address !== undefined ? input.address : current.address, 200),
    phone: cleanText(input.phone !== undefined ? input.phone : current.phone, 80),
    bankName: cleanText(input.bankName !== undefined ? input.bankName : current.bankName, 160),
    bankAccount: cleanText(input.bankAccount !== undefined ? input.bankAccount : current.bankAccount, 80),
    recipientEmail: cleanText(input.recipientEmail !== undefined ? input.recipientEmail : current.recipientEmail, 160),
    recipientPhone: cleanText(input.recipientPhone !== undefined ? input.recipientPhone : current.recipientPhone, 40),
    defaultBusinessScenario: normalizeBusinessScenario(
      input.defaultBusinessScenario !== undefined ? input.defaultBusinessScenario : current.defaultBusinessScenario
    ),
    defaultInvoiceMedium: normalizeInvoiceMedium(
      input.defaultInvoiceMedium !== undefined ? input.defaultInvoiceMedium : current.defaultInvoiceMedium
    ),
    defaultInvoiceKind: normalizeInvoiceKind(
      input.defaultInvoiceKind !== undefined ? input.defaultInvoiceKind : current.defaultInvoiceKind
    ),
    taxMethod: input.taxMethod !== undefined
      ? normalizeTaxMethod(input.taxMethod)
      : (current.taxMethod || ''),
    scenarioDefaults: input.scenarioDefaults !== undefined
      ? cleanObject(input.scenarioDefaults, 50)
      : (current.scenarioDefaults || {})
  };
}

function createEntryCode() {
  return crypto.randomBytes(8).toString('base64url').replace(/[_-]/g, '').slice(0, 10).toUpperCase();
}

function assignUniqueEntryCode(store, tenantId, customerId) {
  store.tenantCustomers = store.tenantCustomers || [];
  let code = '';
  do {
    code = createEntryCode();
  } while (store.tenantCustomers.some((item) => (
    item.tenantId === tenantId && item.id !== customerId && item.entryCode === code
  )));
  return code;
}

function ensureTenantRbacDefaults(store, tenantId) {
  store.tenants = store.tenants || {};
  store.tenantMembers = store.tenantMembers || [];
  store.roles = store.roles || [];
  store.memberRoles = store.memberRoles || [];
  if (!store.tenants[tenantId]) {
    store.tenants[tenantId] = {
      id: tenantId,
      name: tenantId === 'default' ? '默认租户' : tenantId,
      status: 'active',
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
  }
  Object.entries(ROLE_PERMISSIONS).forEach(([roleName, permissions]) => {
    if (roleName === PLATFORM_RELEASE_ROLE && tenantId !== PLATFORM_TENANT_ID) return;
    const roleId = `${tenantId}:${roleName}`;
    if (!store.roles.some((role) => role.id === roleId)) {
      store.roles.push({
        id: roleId,
        tenantId,
        name: roleName,
        permissions,
        createdAt: nowIso(),
        updatedAt: nowIso()
      });
    }
  });
}

async function getTenantSettings(identity) {
  const tenantId = tenantIdFor(identity);
  const store = await readBusinessState();
  const saved = (store.tenantSettings || {})[tenantId] || {};
  return { settings: { ...defaultSettings(tenantId), ...saved, tenantId } };
}

async function updateTenantSettings(identity, input = {}) {
  const tenantId = tenantIdFor(identity, input.tenantId);
  const updated = await updateBusinessState((store) => {
    store.tenantSettings = store.tenantSettings || {};
    const current = { ...defaultSettings(tenantId), ...(store.tenantSettings[tenantId] || {}) };
    if (input.automationPolicy && input.automationPolicy.enabled !== false) {
      throw Object.assign(new Error('开启或扩大自动模式必须发起企业微信长期授权审批，不能直接修改设置'), {
        statusCode: 409,
        code: 'AUTOMATION_POLICY_APPROVAL_REQUIRED'
      });
    }
    const next = {
      ...current,
      fileRetentionDays: Number(input.fileRetentionDays || current.fileRetentionDays),
      uploadPolicy: {
        ...current.uploadPolicy,
        ...(input.uploadPolicy && typeof input.uploadPolicy === 'object' ? input.uploadPolicy : {})
      },
      quotaPolicy: {
        ...current.quotaPolicy,
        ...(input.quotaPolicy && typeof input.quotaPolicy === 'object' ? input.quotaPolicy : {})
      },
      providerModes: {
        ...current.providerModes,
        ...(input.providerModes && typeof input.providerModes === 'object' ? input.providerModes : {})
      },
      automationPolicy: input.automationPolicy && input.automationPolicy.enabled === false
        ? {
            ...(current.automationPolicy || defaultAutomationPolicy()),
            enabled: false,
            status: 'revoked',
            revokedAt: nowIso(),
            revokedBy: identity.accountId,
            updatedAt: nowIso(),
            updatedBy: identity.accountId
          }
        : (current.automationPolicy || defaultAutomationPolicy()),
      updatedBy: identity.accountId,
      updatedAt: nowIso()
    };
    if (!Number.isFinite(next.fileRetentionDays) || next.fileRetentionDays < 1) {
      throw Object.assign(new Error('文件保留天数必须大于 0'), { statusCode: 400 });
    }
    store.tenantSettings[tenantId] = next;
    return next;
  });
  return { settings: updated };
}

async function getTenantPreferences(identity) {
  const tenantId = tenantIdFor(identity);
  const store = await readBusinessState();
  const settings = { ...defaultSettings(tenantId), ...((store.tenantSettings || {})[tenantId] || {}) };
  return {
    preferences: normalizeTenantPreferences({}, settings.preferences || {}, tenantId),
    account: {
      tenantId,
      accountId: identity.accountId || ''
    }
  };
}

async function updateTenantPreferences(identity, input = {}) {
  const tenantId = tenantIdFor(identity);
  const updated = await updateBusinessState((store) => {
    store.tenantSettings = store.tenantSettings || {};
    const current = { ...defaultSettings(tenantId), ...(store.tenantSettings[tenantId] || {}) };
    const preferences = {
      ...normalizeTenantPreferences(input, current.preferences || {}, tenantId),
      updatedBy: identity.accountId,
      updatedAt: nowIso()
    };
    store.tenantSettings[tenantId] = {
      ...current,
      preferences,
      updatedBy: identity.accountId,
      updatedAt: nowIso()
    };
    return preferences;
  });
  return {
    preferences: updated,
    account: {
      tenantId,
      accountId: identity.accountId || ''
    }
  };
}

async function listTenantInvitations(identity, options = {}) {
  const tenantId = tenantIdFor(identity, options.tenantId);
  const store = await readBusinessState();
  const now = Date.now();
  const invitations = (store.tenantInvitations || [])
    .filter((item) => item.tenantId === tenantId)
    .map((item) => ({
      ...item,
      status: item.status === 'active' && Date.parse(item.expiresAt) <= now ? 'expired' : item.status
    }))
    .filter((item) => !options.status || item.status === options.status)
    .map((item) => publicInvitation(item));
  return { invitations };
}

async function createTenantInvitation(identity, input = {}) {
  const tenantId = tenantIdFor(identity, input.tenantId);
  const roles = validateAssignableRoles(cleanRoleList(input.roles).length ? cleanRoleList(input.roles) : ['issuer']);
  const accountId = cleanText(input.accountId, 120);
  if (!accountId) throw Object.assign(new Error('受邀账号不能为空'), { statusCode: 400 });
  const expiresAt = input.expiresAt
    ? new Date(input.expiresAt).toISOString()
    : new Date(Date.now() + INVITATION_TTL_MS).toISOString();
  const invitation = await updateBusinessState((store) => {
    store.tenantInvitations = store.tenantInvitations || [];
    const created = {
      id: createId('invite'),
      tenantId,
      accountId,
      displayName: cleanText(input.displayName || accountId, 120),
      roles,
      inviteCode: crypto.randomBytes(18).toString('base64url'),
      status: 'active',
      expiresAt,
      acceptedAt: '',
      createdBy: identity.accountId,
      updatedBy: identity.accountId,
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    store.tenantInvitations.unshift(created);
    store.tenantInvitations = store.tenantInvitations.slice(0, 5000);
    return created;
  });
  return { invitation: publicInvitation(invitation, true) };
}

async function updateTenantInvitation(identity, invitationId, input = {}) {
  const tenantId = tenantIdFor(identity, input.tenantId);
  if (input.roles !== undefined || input.accountId !== undefined) {
    throw Object.assign(new Error('邀请创建后不能修改受邀账号或角色'), { statusCode: 409 });
  }
  const updated = await updateBusinessState((store) => {
    const invitation = (store.tenantInvitations || []).find((item) => (
      item.id === invitationId && item.tenantId === tenantId
    ));
    if (!invitation) throw Object.assign(new Error('邀请不存在'), { statusCode: 404 });
    if (input.status) {
      const status = cleanText(input.status, 40);
      if (status !== 'revoked' || invitation.status !== 'active') {
        throw Object.assign(new Error('邀请只能在生效状态下撤销'), { statusCode: 409 });
      }
      invitation.status = status;
    }
    if (input.expiresAt) invitation.expiresAt = new Date(input.expiresAt).toISOString();
    invitation.updatedBy = identity.accountId;
    invitation.updatedAt = nowIso();
    return invitation;
  });
  return { invitation: publicInvitation(updated) };
}

async function acceptTenantInvitation(identity, input = {}) {
  if (!identity || !identity.accountId) {
    throw Object.assign(new Error('请先登录'), { statusCode: 401, code: 'AUTH_REQUIRED' });
  }
  const invitationId = cleanText(input.invitationId || input.id, 120);
  const inviteCode = cleanText(input.inviteCode || input.code, 200);
  if (!invitationId || !inviteCode) {
    throw Object.assign(new Error('邀请编号和邀请码不能为空'), { statusCode: 400 });
  }
  const password = String(input.password || '');
  if (!password || password.length < 8) {
    throw Object.assign(new Error('请设置至少 8 位后台密码'), { statusCode: 400 });
  }
  const passwordHash = await hashPassword(password);
  const accepted = await updateBusinessState((store) => {
    store.tenantInvitations = store.tenantInvitations || [];
    const invitation = store.tenantInvitations.find((item) => (
      item.id === invitationId && item.inviteCode === inviteCode
    ));
    if (!invitation) throw Object.assign(new Error('邀请不存在'), { statusCode: 404 });
    if (invitation.status !== 'active') {
      throw Object.assign(new Error('邀请已失效'), { statusCode: 409 });
    }
    if (Date.parse(invitation.expiresAt) <= Date.now()) {
      invitation.status = 'expired';
      invitation.updatedAt = nowIso();
      throw Object.assign(new Error('邀请已过期'), { statusCode: 409 });
    }
    const tenantId = invitation.tenantId;
    const nextAccountId = cleanText(invitation.accountId, 120);
    if (!nextAccountId || nextAccountId !== identity.accountId) {
      throw Object.assign(new Error('当前登录账号不是该邀请的受邀账号'), {
        statusCode: 403,
        code: 'INVITATION_ACCOUNT_MISMATCH'
      });
    }
    const roles = validateAssignableRoles(cleanRoleList(invitation.roles));
    if (!roles.length) {
      throw Object.assign(new Error('邀请角色无效'), { statusCode: 409, code: 'INVITATION_ROLE_INVALID' });
    }
    ensureTenantRbacDefaults(store, tenantId);
    const duplicate = store.tenantMembers.find((item) => (
      item.tenantId === tenantId && item.accountId === nextAccountId
    ));
    if (duplicate) throw Object.assign(new Error('该成员已存在'), { statusCode: 409 });
    const member = {
      id: createId('member'),
      tenantId,
      accountId: nextAccountId,
      displayName: invitation.displayName || nextAccountId,
      status: 'active',
      passwordHash,
      passwordUpdatedAt: nowIso(),
      createdBy: 'invitation',
      updatedBy: 'invitation',
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    store.tenantMembers.push(member);
    roles.forEach((roleName) => {
      const roleId = `${tenantId}:${roleName}`;
      if (store.roles.some((role) => role.id === roleId)) {
        store.memberRoles.push({
          id: createId('member_role'),
          tenantId,
          memberId: member.id,
          roleId,
          createdAt: nowIso()
        });
      }
    });
    invitation.status = 'accepted';
    invitation.acceptedAt = nowIso();
    invitation.acceptedBy = identity.accountId;
    invitation.updatedBy = nextAccountId;
    invitation.updatedAt = nowIso();
    return {
      invitation: publicInvitation(invitation),
      member: {
        id: member.id,
        tenantId,
        accountId: member.accountId,
        displayName: member.displayName,
        status: member.status,
        roles,
        createdAt: member.createdAt,
        updatedAt: member.updatedAt
      }
    };
  });
  return accepted;
}

async function listTenantCustomers(identity, options = {}) {
  const tenantId = tenantIdFor(identity, options.tenantId);
  const keyword = cleanText(options.keyword, 120).toLowerCase();
  const store = await readBusinessState();
  const customers = (store.tenantCustomers || [])
    .filter((item) => item.tenantId === tenantId)
    .filter((item) => !options.status || item.status === options.status)
    .filter((item) => !keyword || [
      item.companyName,
      item.shortName,
      item.taxNumber,
      item.ownerAccountId,
      ...(item.tags || [])
    ].some((value) => String(value || '').toLowerCase().includes(keyword)))
    .map(publicCustomer);
  return { customers };
}

async function createTenantCustomer(identity, input = {}) {
  const tenantId = tenantIdFor(identity, input.tenantId);
  const normalized = normalizeCustomerInput(input);
  if (!normalized.companyName || !normalized.taxNumber) {
    throw Object.assign(new Error('客户企业名称和税号不能为空'), { statusCode: 400 });
  }
  const customer = await updateBusinessState((store) => {
    store.tenantCustomers = store.tenantCustomers || [];
    const duplicate = store.tenantCustomers.find((item) => (
      item.tenantId === tenantId && item.taxNumber === normalized.taxNumber
    ));
    if (duplicate) {
      const error = new Error('该客户已存在');
      error.statusCode = 409;
      throw error;
    }
    const entryCode = cleanText(input.entryCode, 40).toUpperCase();
    if (entryCode && store.tenantCustomers.some((item) => (
      item.tenantId === tenantId && item.entryCode === entryCode
    ))) {
      throw Object.assign(new Error('客户入口码已被占用'), { statusCode: 409 });
    }
    const created = {
      id: createId('customer'),
      tenantId,
      ...normalized,
      entryCode,
      ownerMemberId: cleanText(input.ownerMemberId, 120),
      ownerAccountId: cleanText(input.ownerAccountId || identity.accountId, 120),
      tags: cleanTags(input.tags),
      status: CUSTOMER_STATUSES.includes(input.status) ? input.status : 'active',
      lastRequestAt: cleanText(input.lastRequestAt, 80),
      note: cleanText(input.note, 500),
      createdBy: identity.accountId,
      updatedBy: identity.accountId,
      createdAt: nowIso(),
      updatedAt: nowIso()
    };
    store.tenantCustomers.unshift(created);
    store.tenantCustomers = store.tenantCustomers.slice(0, 20000);
    return created;
  });
  return { customer: publicCustomer(customer) };
}

async function updateTenantCustomer(identity, customerId, input = {}) {
  const tenantId = tenantIdFor(identity, input.tenantId);
  const updated = await updateBusinessState((store) => {
    const customer = (store.tenantCustomers || []).find((item) => (
      item.id === customerId && item.tenantId === tenantId
    ));
    if (!customer) throw Object.assign(new Error('客户不存在'), { statusCode: 404 });
    const normalized = normalizeCustomerInput(input, customer);
    Object.assign(customer, normalized);
    if (!customer.companyName || !customer.taxNumber) {
      throw Object.assign(new Error('客户企业名称和税号不能为空'), { statusCode: 400 });
    }
    if (input.entryCode !== undefined) {
      const entryCode = cleanText(input.entryCode, 40).toUpperCase();
      if (entryCode && (store.tenantCustomers || []).some((item) => (
        item.tenantId === tenantId && item.id !== customer.id && item.entryCode === entryCode
      ))) {
        throw Object.assign(new Error('客户入口码已被占用'), { statusCode: 409 });
      }
      customer.entryCode = entryCode;
    }
    if (input.ownerMemberId !== undefined) customer.ownerMemberId = cleanText(input.ownerMemberId, 120);
    if (input.ownerAccountId !== undefined) customer.ownerAccountId = cleanText(input.ownerAccountId, 120);
    if (input.tags !== undefined) customer.tags = cleanTags(input.tags);
    if (input.status !== undefined) {
      const status = cleanText(input.status, 40);
      if (!CUSTOMER_STATUSES.includes(status)) {
        throw Object.assign(new Error('客户状态不支持'), { statusCode: 400 });
      }
      customer.status = status;
    }
    if (input.lastRequestAt !== undefined) customer.lastRequestAt = cleanText(input.lastRequestAt, 80);
    if (input.note !== undefined) customer.note = cleanText(input.note, 500);
    customer.updatedBy = identity.accountId;
    customer.updatedAt = nowIso();
    return customer;
  });
  return { customer: publicCustomer(updated) };
}

async function generateTenantCustomerEntryCode(identity, customerId, input = {}) {
  const tenantId = tenantIdFor(identity, input.tenantId);
  const updated = await updateBusinessState((store) => {
    const customer = (store.tenantCustomers || []).find((item) => (
      item.id === customerId && item.tenantId === tenantId
    ));
    if (!customer) throw Object.assign(new Error('客户不存在'), { statusCode: 404 });
    if (!customer.entryCode || input.refresh === true) {
      customer.entryCode = assignUniqueEntryCode(store, tenantId, customer.id);
    }
    customer.updatedBy = identity.accountId;
    customer.updatedAt = nowIso();
    return customer;
  });
  return { customer: publicCustomer(updated), entryCode: updated.entryCode };
}

async function getCustomerEntryByCode(identity, codeInput = '', options = {}) {
  const code = cleanText(codeInput, 80).toUpperCase();
  if (!code) throw Object.assign(new Error('请输入客户入口码'), { statusCode: 400 });
  const tenantId = cleanText(options.tenantId, 80) || tenantIdFor(identity);
  const store = await readBusinessState();
  const customer = (store.tenantCustomers || []).find((item) => (
    item.tenantId === tenantId && String(item.entryCode || '').toUpperCase() === code
  ));
  if (!customer || (customer.status || 'active') !== 'active') {
    throw Object.assign(new Error('客户入口码不存在或已停用'), { statusCode: 404 });
  }
  return {
    ...publicCustomerEntry(customer, (store.sellerProfiles || {})[tenantId] || {}),
    scannedTenantDiffers: Boolean(identity.tenantId && tenantId !== identity.tenantId)
  };
}

module.exports = {
  acceptTenantInvitation,
  createTenantCustomer,
  createTenantInvitation,
  generateTenantCustomerEntryCode,
  getCustomerEntryByCode,
  getTenantPreferences,
  getTenantSettings,
  listTenantCustomers,
  listTenantInvitations,
  updateTenantCustomer,
  updateTenantInvitation,
  updateTenantPreferences,
  updateTenantSettings
};
