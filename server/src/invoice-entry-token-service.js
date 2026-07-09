'use strict';

const crypto = require('node:crypto');
const config = require('./config');
const { calculateInvoice, normalizePriceMode } = require('../../utils/invoice-calculator');
const { getTypeConfig } = require('../../utils/invoice-types-config');
const { normalizeBusinessScenario } = require('../../utils/business-scenario-config');
const { parseTaxRate } = require('../../utils/tax-rate');
const { DEFAULT_TAX_MAPPINGS } = require('../../utils/tax-mapping-config');
const { getCustomerEntryByCode } = require('./tenant-ops-runtime');
const { readBusinessState, updateBusinessState } = require('./repositories/business-repository');
const { stableHash } = require('./invoice-capability-service');
const {
  appendAudit,
  buildRequest,
  normalizeTollTaxTreatment,
  STATUS_LABELS
} = require('./invoice-request-shared');
const { getSellerProfileContext, profileReadiness, resolveSellerContextInStore } = require('./seller-profile-runtime');
const {
  bindTaxClassificationCatalogItems,
  loadTaxClassificationCatalog
} = require('./tax-classification-catalog');
const { isProductionSampleOnly, isSampleOnly } = require('./product-mode');
const { reserveSampleDraftsInStore } = require('./sample-draft-quota-service');
const { appendAuditEventInStore } = require('./audit-event-service');

const TOKEN_VERSION = 1;
const TOKEN_NAMESPACE = 'invoice_entry';
const DEFAULT_TTL_SECONDS = 24 * 60 * 60;
const MAX_TTL_SECONDS = 7 * 24 * 60 * 60;
const ORDER_LOCKED_FIELDS = [
  'order.id',
  'invoice.invoiceType',
  'invoice.businessScenario',
  'invoice.businessData.tollTaxTreatment',
  'items.*.name',
  'items.*.taxClassificationCode',
  'items.*.taxClassificationName',
  'items.*.taxClassificationSource',
  'taxClassificationCatalog.version',
  'taxClassificationCatalog.sourceSha256',
  'items.*.taxRate',
  'items.*.quantity',
  'items.*.unitPrice',
  'totals.amountWithoutTax',
  'totals.taxAmount',
  'totals.amountWithTax',
  'expiresAt'
];
const BUYER_EDITABLE_FIELDS = [
  'buyer.companyName',
  'buyer.taxNumber',
  'buyer.address',
  'buyer.phone',
  'buyer.bankName',
  'buyer.bankAccount',
  'recipientEmail',
  'recipientPhone'
];

function fail(message, code, statusCode = 400) {
  throw Object.assign(new Error(message), { code, statusCode });
}

async function getApprovedSellerProfile(tenantId) {
  const context = await getSellerProfileContext(tenantId);
  if (!context.profile) fail('销售方主体尚未核验', 'INVOICE_ENTRY_SELLER_REQUIRED', 403);
  return context.profile;
}

function signingSecret() {
  const secret = String(
    process.env.INVOICE_ENTRY_TOKEN_SECRET
    || config.wechatAppSecret
    || (!['production', 'staging'].includes(config.nodeEnv) ? config.adminKey : '')
    || ''
  );
  if (secret.length < 16) {
    fail('订单扫码签名密钥未配置', 'INVOICE_ENTRY_TOKEN_SECRET_REQUIRED', 503);
  }
  return secret;
}

function encode(value) {
  return Buffer.from(value).toString('base64url');
}

function decode(value) {
  return Buffer.from(value, 'base64url').toString('utf8');
}

function sign(encodedClaims) {
  return crypto.createHmac('sha256', signingSecret()).update(encodedClaims).digest('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function createSignedToken(claims) {
  const orderedClaims = {
    v: claims.v,
    jti: claims.jti,
    tenantId: claims.tenantId,
    type: claims.type,
    payloadHash: claims.payloadHash,
    iat: claims.iat,
    exp: claims.exp
  };
  const body = encode(JSON.stringify(orderedClaims));
  return `v${TOKEN_VERSION}.${body}.${sign(body)}`;
}

function parseSignedToken(token) {
  const match = String(token || '').trim().match(/^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/);
  if (!match) fail('订单扫码令牌格式不正确', 'INVOICE_ENTRY_TOKEN_INVALID', 401);
  const expected = Buffer.from(sign(match[1]));
  const actual = Buffer.from(match[2]);
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    fail('订单扫码令牌签名不正确', 'INVOICE_ENTRY_TOKEN_INVALID', 401);
  }
  let claims;
  try {
    claims = JSON.parse(decode(match[1]));
  } catch (error) {
    fail('订单扫码令牌内容不正确', 'INVOICE_ENTRY_TOKEN_INVALID', 401);
  }
  if (claims.v !== TOKEN_VERSION || !claims.jti || !claims.tenantId || !claims.payloadHash) {
    fail('订单扫码令牌内容不完整', 'INVOICE_ENTRY_TOKEN_INVALID', 401);
  }
  if (Number(claims.exp || 0) * 1000 <= Date.now()) {
    fail('订单扫码令牌已过期', 'INVOICE_ENTRY_TOKEN_EXPIRED', 410);
  }
  return claims;
}

function positiveNumber(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    fail(`${label}必须大于 0`, 'INVOICE_ENTRY_ORDER_INVALID');
  }
  return number;
}

function normalizedTaxName(value) {
  return String(value || '').trim().replace(/\s+/g, '');
}

function resolveTaxClassification(code, name, index, catalog, strictCatalog = false) {
  if (strictCatalog) {
    try {
      const bound = bindTaxClassificationCatalogItems([{
        taxClassificationCode: code,
        taxClassificationName: name
      }], { catalog, indexOffset: index });
      return {
        name: bound.items[0].taxClassificationName,
        source: { type: 'tax_catalog', ...bound.binding }
      };
    } catch (error) {
      const codes = {
        TAX_CLASSIFICATION_CATALOG_REQUIRED: 'INVOICE_ENTRY_TAX_CATALOG_REQUIRED',
        TAX_CLASSIFICATION_CODE_INVALID: 'INVOICE_ENTRY_TAX_CODE_INVALID',
        TAX_CLASSIFICATION_CODE_UNKNOWN: 'INVOICE_ENTRY_TAX_CODE_UNKNOWN',
        TAX_CLASSIFICATION_NAME_MISMATCH: 'INVOICE_ENTRY_TAX_CODE_NAME_MISMATCH'
      };
      fail(error.message, codes[error.code] || 'INVOICE_ENTRY_TAX_CATALOG_INVALID', error.statusCode || 400);
    }
  }
  const catalogItem = (catalog.items || []).find((item) => String(item.code || '').trim() === code);
  const candidates = catalogItem
    ? [String(catalogItem.name || '').trim()]
    : DEFAULT_TAX_MAPPINGS
      .filter((mapping) => mapping.enabled !== false && mapping.taxClassificationCode === code)
      .map((mapping) => mapping.taxClassificationName);
  if (!candidates.length) {
    fail(`第 ${index + 1} 行税收分类编码不在官方目录或系统内置映射中`, 'INVOICE_ENTRY_TAX_CODE_UNKNOWN');
  }
  const canonicalName = candidates.find((candidate) => (
    normalizedTaxName(candidate) === normalizedTaxName(name)
  ));
  if (!canonicalName) {
    fail(`第 ${index + 1} 行税收分类编码与分类名称不匹配`, 'INVOICE_ENTRY_TAX_CODE_NAME_MISMATCH');
  }
  const source = { type: catalogItem ? 'tax_catalog' : 'built_in_mapping' };
  if (catalogItem && catalog.metadata.version) source.version = String(catalog.metadata.version);
  if (catalogItem && catalog.metadata.sourceSha256) source.sourceSha256 = String(catalog.metadata.sourceSha256);
  return { name: canonicalName, source };
}

function normalizeOrderItem(item = {}, index, catalog, strictCatalog = false) {
  const name = String(item.name || '').trim();
  const taxClassificationCode = String(item.taxClassificationCode || '').trim();
  const taxClassificationName = String(item.taxClassificationName || '').trim();
  const taxRate = parseTaxRate(item.taxRate);
  if (!name) fail(`第 ${index + 1} 行商品名称不能为空`, 'INVOICE_ENTRY_ORDER_INVALID');
  if (!/^\d{19}$/.test(taxClassificationCode)) {
    fail(`第 ${index + 1} 行税收分类编码必须是 19 位数字`, 'INVOICE_ENTRY_TAX_CODE_INVALID');
  }
  const classification = resolveTaxClassification(
    taxClassificationCode,
    taxClassificationName,
    index,
    catalog,
    strictCatalog
  );
  if (!taxRate.valid) fail(`第 ${index + 1} 行${taxRate.message}`, 'INVOICE_ENTRY_TAX_RATE_INVALID');
  return {
    name: name.slice(0, 200),
    specification: String(item.specification || '').trim().slice(0, 120),
    unit: String(item.unit || '').trim().slice(0, 40),
    quantity: positiveNumber(item.quantity, `第 ${index + 1} 行数量`),
    unitPrice: positiveNumber(item.unitPrice, `第 ${index + 1} 行单价`),
    taxRate: taxRate.normalized,
    taxClassificationCode,
    taxClassificationName: classification.name.slice(0, 200),
    taxClassificationSource: classification.source
  };
}

function normalizeOrderPayload(input = {}, tenantId) {
  const order = input.order && typeof input.order === 'object' ? input.order : {};
  const orderId = String(input.orderId || order.id || order.orderId || '').trim();
  const invoiceType = String(input.invoiceType || (input.invoice || {}).invoiceType || '').trim();
  const invoiceInput = input.invoice && typeof input.invoice === 'object' ? input.invoice : {};
  const scenarioFields = input.scenarioFields && typeof input.scenarioFields === 'object'
    ? input.scenarioFields
    : (invoiceInput.scenarioFields || {});
  const special = input.special && typeof input.special === 'object' ? input.special : (invoiceInput.special || {});
  const tollTaxTreatment = normalizeTollTaxTreatment({
    scenarioFields,
    special,
    businessData: input.businessData || invoiceInput.businessData
  }, invoiceType);
  const rawItems = Array.isArray(input.items) ? input.items : (input.invoice || {}).items;
  if (!orderId) fail('订单号不能为空', 'INVOICE_ENTRY_ORDER_ID_REQUIRED');
  if (!getTypeConfig(invoiceType)) fail('订单票种不在产品能力目录中', 'INVOICE_ENTRY_INVOICE_TYPE_INVALID');
  if (!Array.isArray(rawItems) || !rawItems.length || rawItems.length > 100) {
    fail('订单商品明细必须为 1 至 100 行', 'INVOICE_ENTRY_ORDER_ITEMS_INVALID');
  }
  const priceMode = normalizePriceMode(input.priceMode || (input.invoice || {}).priceMode, input.includeTax !== false);
  const catalog = loadTaxClassificationCatalog();
  const strictCatalog = isProductionSampleOnly();
  const items = rawItems.map((item, index) => normalizeOrderItem(item, index, catalog, strictCatalog));
  const calculation = calculateInvoice(items, priceMode);
  if (Number(input.totalAmount || 0) > 0
    && Math.abs(Number(input.totalAmount) - Number(calculation.amountWithTax)) > 0.01) {
    fail('订单总金额与商品计算金额不一致', 'INVOICE_ENTRY_ORDER_AMOUNT_MISMATCH');
  }
  return {
    tenantId,
    taxClassificationCatalog: strictCatalog ? {
      version: items[0].taxClassificationSource.version,
      sourceSha256: items[0].taxClassificationSource.sourceSha256
    } : {},
    order: {
      id: orderId.slice(0, 160),
      reference: String(order.reference || input.orderReference || '').trim().slice(0, 200),
      source: String(order.source || input.orderSource || '').trim().slice(0, 80)
    },
    invoice: {
      invoiceType,
      businessScenario: normalizeBusinessScenario(input.businessScenario || (input.invoice || {}).businessScenario || 'normal'),
      priceMode: calculation.priceMode,
      includeTax: calculation.includeTax,
      scenarioFields: { ...scenarioFields, ...(tollTaxTreatment ? { tollTaxTreatment } : {}) },
      businessData: tollTaxTreatment ? { tollTaxTreatment } : {},
      special: { ...special, ...(tollTaxTreatment ? { tollTaxTreatment } : {}) },
      transport: input.transport && typeof input.transport === 'object' ? input.transport : {},
      remark: String(input.remark || '').trim().slice(0, 500)
    },
    items: calculation.items.map((item) => ({
      name: item.name,
      specification: item.specification,
      unit: item.unit,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      taxRate: item.taxRate,
      taxClassificationCode: item.taxClassificationCode,
      taxClassificationName: item.taxClassificationName,
      taxClassificationSource: item.taxClassificationSource,
      priceMode: item.priceMode,
      enteredUnitPrice: item.enteredUnitPrice,
      enteredAmount: item.enteredAmount,
      amountWithoutTax: item.amountWithoutTax,
      taxAmount: item.taxAmount,
      amount: item.amount,
      amountWithTax: item.amountWithTax
    })),
    totals: {
      amountWithoutTax: calculation.amountWithoutTax,
      taxAmount: calculation.taxAmount,
      amountWithTax: calculation.amountWithTax
    }
  };
}

function tokenRecord(store, claims, token) {
  const record = (store.idempotencyKeys || []).find((item) => (
    item.namespace === TOKEN_NAMESPACE && item.jti === claims.jti
  ));
  if (!record
    || record.tokenHash !== hashToken(token)
    || record.payloadHash !== claims.payloadHash
    || stableHash(record.payload) !== claims.payloadHash) {
    fail('订单扫码令牌不存在或内容已变化', 'INVOICE_ENTRY_TOKEN_INVALID', 401);
  }
  if (Date.parse(record.expiresAt) <= Date.now()) {
    fail('订单扫码令牌已过期', 'INVOICE_ENTRY_TOKEN_EXPIRED', 410);
  }
  return record;
}

async function issueInvoiceEntryToken(identity, input = {}) {
  const type = String(input.type || input.entryType || 'order').trim();
  if (!['order', 'general'].includes(type)) fail('扫码入口类型不支持', 'INVOICE_ENTRY_TYPE_INVALID');
  const ttlSeconds = Math.max(60, Math.min(Number(input.ttlSeconds) || DEFAULT_TTL_SECONDS, MAX_TTL_SECONDS));
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  const payload = type === 'order'
    ? normalizeOrderPayload(input, identity.tenantId)
    : { tenantId: identity.tenantId };
  const claims = {
    v: TOKEN_VERSION,
    jti: crypto.randomBytes(18).toString('base64url'),
    tenantId: identity.tenantId,
    type,
    payloadHash: stableHash(payload),
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.parse(expiresAt) / 1000)
  };
  const token = createSignedToken(claims);
  await updateBusinessState((store) => {
    const sellerContext = resolveSellerContextInStore(store, identity.tenantId);
    if (sellerContext.verification.status !== 'approved'
      || !profileReadiness(sellerContext.seller || {}).sellerProfileReady) {
      fail('只有已核验且资料完整的销售方可以生成扫码入口', 'INVOICE_ENTRY_SELLER_REQUIRED', 403);
    }
    store.idempotencyKeys = Array.isArray(store.idempotencyKeys) ? store.idempotencyKeys : [];
    store.idempotencyKeys = store.idempotencyKeys.filter((item) => (
      item.namespace !== TOKEN_NAMESPACE || Date.parse(item.expiresAt || 0) > Date.now() - 86400000
    ));
    store.idempotencyKeys.unshift({
      id: `${TOKEN_NAMESPACE}:${claims.jti}`,
      namespace: TOKEN_NAMESPACE,
      jti: claims.jti,
      tenantId: identity.tenantId,
      issuerAccountId: identity.accountId,
      type,
      claims,
      tokenHash: hashToken(token),
      payloadHash: claims.payloadHash,
      payload,
      status: 'active',
      expiresAt,
      createdAt: new Date().toISOString()
    });
  });
  return {
    token,
    entryCode: claims.jti,
    entryType: type,
    entryMode: type === 'order' ? 'scan_order' : 'scan_general',
    orderId: type === 'order' ? payload.order.id : '',
    expiresAt,
    lockedFields: type === 'order' ? ORDER_LOCKED_FIELDS : [],
    editableFields: BUYER_EDITABLE_FIELDS
  };
}

async function tokenFromEntryCode(codeInput) {
  const code = String(codeInput || '').trim();
  const store = await readBusinessState();
  const record = (store.idempotencyKeys || []).find((item) => (
    item.namespace === TOKEN_NAMESPACE && item.jti === code
  ));
  if (!record || !record.claims) fail('扫码入口不存在或已失效', 'INVOICE_ENTRY_TOKEN_INVALID', 401);
  const token = createSignedToken(record.claims);
  tokenRecord(store, record.claims, token);
  return token;
}

async function loadToken(identity, token) {
  const claims = parseSignedToken(token);
  const store = await readBusinessState();
  const record = tokenRecord(store, claims, token);
  if (record.status === 'redeemed') fail('订单扫码令牌已使用', 'INVOICE_ENTRY_TOKEN_USED', 409);
  const result = { claims, record: JSON.parse(JSON.stringify(record)) };
  return {
    ...result,
    scopedIdentity: { accountId: identity.accountId, tenantId: claims.tenantId },
    scannedTenantDiffers: Boolean(identity.tenantId && identity.tenantId !== claims.tenantId)
  };
}

async function resolveInvoiceEntry(identity, input = {}) {
  let token = String(input.token || '').trim();
  const requestedType = String(input.type || input.entryType || '').trim();
  if (!token && input.code && ['order', 'general'].includes(requestedType)) {
    token = await tokenFromEntryCode(input.code);
  }
  const tokenType = token ? parseSignedToken(token).type : '';
  const type = String(input.type || input.entryType || tokenType || (input.code ? 'customer' : 'general')).trim();
  if (type === 'customer') {
    const customerEntry = await getCustomerEntryByCode(identity, input.code, { tenantId: input.tenantId });
    return {
      entryType: 'customer',
      entryMode: 'scan_general',
      mode: 'manual',
      reasonCodes: ['CUSTOMER_ENTRY_MANUAL_ONLY'],
      editableFields: BUYER_EDITABLE_FIELDS,
      draft: {
        buyer: customerEntry.buyer,
        defaults: customerEntry.defaults,
        customerId: customerEntry.customer && customerEntry.customer.id,
        entryCode: customerEntry.entry && customerEntry.entry.code
      },
      customerEntry
    };
  }
  if (type === 'general') {
    if (!token) fail('通用扫码入口缺少销售方范围', 'GENERAL_ENTRY_SCOPE_REQUIRED', 400);
    const loaded = await loadToken(identity, token);
    if (loaded.record.type !== type) fail('扫码入口类型与令牌不一致', 'INVOICE_ENTRY_TYPE_INVALID');
    return {
      entryType: 'general',
      entryMode: 'scan_general',
      mode: 'manual',
      reasonCodes: ['GENERAL_ENTRY_BUYER_ONLY'],
      editableFields: BUYER_EDITABLE_FIELDS,
      lockedFields: [],
      entryToken: token,
      seller: await getApprovedSellerProfile(loaded.claims.tenantId),
      draft: { buyer: {}, status: 'draft' },
      scannedTenantDiffers: loaded.scannedTenantDiffers
    };
  }
  if (type !== 'order') fail('扫码入口类型不支持', 'INVOICE_ENTRY_TYPE_INVALID');
  const loaded = await loadToken(identity, token);
  if (loaded.record.type !== type) fail('扫码入口类型与令牌不一致', 'INVOICE_ENTRY_TYPE_INVALID');
  return {
    entryType: 'order',
    entryMode: 'scan_order',
    mode: 'manual',
    reasonCodes: ['ORDER_FIELDS_LOCKED'],
    lockedFields: ORDER_LOCKED_FIELDS,
    editableFields: BUYER_EDITABLE_FIELDS,
    entryToken: token,
    seller: await getApprovedSellerProfile(loaded.claims.tenantId),
    expiresAt: loaded.record.expiresAt,
    lockedDraft: loaded.record.payload,
    scannedTenantDiffers: loaded.scannedTenantDiffers
  };
}

async function claimInvoiceEntryToken(identity, token) {
  const claims = parseSignedToken(token);
  return updateBusinessState((store) => {
    const record = tokenRecord(store, claims, token);
    if (record.type === 'general') {
      return {
        type: 'general',
        jti: claims.jti,
        tokenHash: record.tokenHash,
        payload: JSON.parse(JSON.stringify(record.payload)),
        scopedIdentity: { accountId: identity.accountId, tenantId: claims.tenantId }
      };
    }
    if (record.type !== 'order') fail('扫码入口类型不支持', 'INVOICE_ENTRY_TYPE_INVALID');
    if (record.status === 'redeeming' && Date.parse(record.claimedAt || 0) <= Date.now() - (5 * 60 * 1000)) {
      record.status = 'active';
      record.claimedBy = '';
      record.claimedAt = '';
    }
    if (record.status !== 'active') {
      fail(record.status === 'redeemed' ? '订单扫码令牌已使用' : '订单扫码令牌正在使用',
        record.status === 'redeemed' ? 'INVOICE_ENTRY_TOKEN_USED' : 'INVOICE_ENTRY_TOKEN_BUSY', 409);
    }
    record.status = 'redeeming';
    record.claimedBy = identity.accountId;
    record.claimedAt = new Date().toISOString();
    return {
      type: 'order',
      jti: claims.jti,
      tokenHash: record.tokenHash,
      payload: JSON.parse(JSON.stringify(record.payload)),
      scopedIdentity: { accountId: identity.accountId, tenantId: claims.tenantId }
    };
  });
}

async function createGeneralInvoiceDraft(claim, input = {}) {
  if (!claim || claim.type !== 'general') fail('通用扫码入口不正确', 'INVOICE_ENTRY_TYPE_INVALID');
  return updateBusinessState((store) => {
    const buyer = input.buyer && typeof input.buyer === 'object' ? input.buyer : {};
    if (!String(buyer.companyName || '').trim() || !String(buyer.taxNumber || '').trim()) {
      fail('请填写购买方名称和税号', 'GENERAL_ENTRY_BUYER_REQUIRED');
    }
    const created = buildRequest(store, claim.scopedIdentity, {
      buyer: {
        companyName: buyer.companyName,
        taxNumber: buyer.taxNumber,
        address: buyer.address,
        phone: buyer.phone,
        bankName: buyer.bankName,
        bankAccount: buyer.bankAccount
      },
      buyerMeta: input.buyerMeta,
      recipientEmail: input.recipientEmail,
      recipientPhone: input.recipientPhone,
      sourceScene: `general:${claim.jti}`,
      sourceChannel: 'mini_program_code',
      entryMode: 'scan_general',
      items: []
    });
    created.status = 'draft';
    created.statusLabel = STATUS_LABELS.draft;
    created.entryMode = 'scan_general';
    created.auditTrail = [];
    appendAudit(created, 'general_entry_draft_created', claim.scopedIdentity.accountId, '购方提交抬头，待销售方补充项目和金额');
    if (isSampleOnly()) reserveSampleDraftsInStore(store, claim.scopedIdentity.tenantId, 1);
    store.invoiceRequests.unshift(created);
    store.invoiceRequests = store.invoiceRequests.slice(0, 5000);
    appendAuditEventInStore(store, {
      tenantId: created.tenantId,
      accountId: created.accountId,
      actorRole: 'external_buyer',
      action: isSampleOnly() ? 'sample_created' : 'invoice_request_created',
      targetType: 'invoice_request',
      targetId: created.id,
      metadata: {
        entryMode: 'scan_general',
        productMode: created.productMode || '',
        sampleRevision: created.sampleRevision || created.sampleSnapshot?.revision || 1,
        sampleSnapshotHash: created.sampleSnapshot?.snapshotHash || ''
      }
    });
    return created;
  }, {
    directScope: {
      tenantId: claim.scopedIdentity.tenantId,
      globalCollections: ['taxMappings', 'accountSubjects'],
      readCollections: [
        'invoiceRequests', 'sellerProfiles', 'sellerProfileChangeRequests',
        'tenantSettings', 'taxMappings', 'accountSubjects', 'tenantCustomers'
      ],
      writeCollections: ['invoiceRequests', 'auditEvents']
    }
  });
}

async function releaseInvoiceEntryToken(identity, claim) {
  if (!claim || !claim.jti) return;
  await updateBusinessState((store) => {
    const record = (store.idempotencyKeys || []).find((item) => (
      item.namespace === TOKEN_NAMESPACE && item.jti === claim.jti
    ));
    if (record && record.status === 'redeeming' && record.claimedBy === identity.accountId) {
      record.status = 'active';
      record.claimedBy = '';
      record.claimedAt = '';
    }
  });
}

async function redeemInvoiceEntryToken(identity, claim, requestId) {
  await updateBusinessState((store) => {
    const record = (store.idempotencyKeys || []).find((item) => (
      item.namespace === TOKEN_NAMESPACE && item.jti === claim.jti && item.tokenHash === claim.tokenHash
    ));
    if (!record || record.status !== 'redeeming' || record.claimedBy !== identity.accountId) {
      fail('订单扫码令牌状态已变化', 'INVOICE_ENTRY_TOKEN_STATE_CHANGED', 409);
    }
    record.status = 'redeemed';
    record.invoiceRequestId = requestId;
    record.usedBy = identity.accountId;
    record.usedAt = new Date().toISOString();
  });
}

function buildLockedInvoiceRequestInput(claim, input = {}) {
  const payload = claim.payload;
  return {
    invoiceType: payload.invoice.invoiceType,
    businessScenario: payload.invoice.businessScenario,
    scenarioFields: payload.invoice.scenarioFields,
    businessData: payload.invoice.businessData,
    priceMode: payload.invoice.priceMode,
    includeTax: payload.invoice.includeTax,
    buyer: input.buyer && typeof input.buyer === 'object' ? input.buyer : {},
    items: payload.items,
    totalWithoutTax: payload.totals.amountWithoutTax,
    totalTax: payload.totals.taxAmount,
    totalAmount: payload.totals.amountWithTax,
    special: payload.invoice.special,
    transport: payload.invoice.transport,
    remark: payload.invoice.remark,
    recipientEmail: input.recipientEmail,
    recipientPhone: input.recipientPhone,
    buyerMeta: input.buyerMeta,
    attachmentIds: input.attachmentIds,
    sourceScene: `order:${payload.order.id}`,
    sourceChannel: 'mini_program_code',
    entryMode: 'scan_order',
    taxClassificationCatalog: payload.taxClassificationCatalog || {}
  };
}

module.exports = {
  BUYER_EDITABLE_FIELDS,
  ORDER_LOCKED_FIELDS,
  buildLockedInvoiceRequestInput,
  claimInvoiceEntryToken,
  createGeneralInvoiceDraft,
  issueInvoiceEntryToken,
  parseSignedToken,
  redeemInvoiceEntryToken,
  releaseInvoiceEntryToken,
  resolveInvoiceEntry
};
