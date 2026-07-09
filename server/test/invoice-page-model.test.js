const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  applyScenarioDefaultsToItems,
  buildQuickGuide,
  createItem,
  decodeEntryScene,
  decodeEntrySceneDetails,
  hasRecipientContact,
  getAttachmentHint,
  patchTransportFromScenarioField
} = require('../../pages/invoice/invoice-page-model');
const {
  buildBusinessScenarioPatch,
  buildInvoiceTypePatch,
  buildScenarioFieldPatch
} = require('../../pages/invoice/invoice-form-orchestrator');
const {
  buildInvoiceEntryScene,
  buildPrefillPatch,
  decodeSourceScene
} = require('../../pages/invoice/invoice-entry-api');
const {
  buildValidationState,
  getMissingSection
} = require('../../pages/invoice/invoice-submit-helper');
const {
  buildProjectEditorOpenPatch,
  buildQuickMenuItemPatch,
  buildSuggestionPatch
} = require('../../pages/invoice/invoice-item-helper');
const { getMissingFieldSection } = require('../../utils/invoice-validator');

const item = createItem('9%', ['6%', '9%']);
assert.equal(item.taxRate, '9%');
assert.equal(item.taxRateIndex, 1);

const leaseItems = applyScenarioDefaultsToItems([createItem('9%', ['9%'])], 'real_estate_lease', {
  areaUnit: '平方米',
  area: '120'
});
assert.equal(leaseItems[0].unit, '平方米');
assert.equal(leaseItems[0].quantity, '120');

assert.deepEqual(patchTransportFromScenarioField({}, 'transportVehicleNumber', '苏E12345'), {
  vehicleNumber: '苏E12345'
});
assert.ok(getAttachmentHint('cargo_transport').includes('运单'));

const typePatch = buildInvoiceTypePatch({ items: [createItem('6%', ['6%'])] }, '数电票（专用）', {
  resetSpecial: true,
  closeSelector: true
}).patch;
assert.equal(typePatch['form.invoiceType'], '数电票（专用）');
assert.equal(typePatch.typeSelectorVisible, false);
assert.deepEqual(typePatch['form.special'], {});

const scenarioPatch = buildBusinessScenarioPatch({
  form: { scenarioFields: {} },
  items: [createItem('9%', ['9%'])],
  taxStandards: {}
}, 'cargo_transport');
assert.equal(scenarioPatch['form.businessScenario'], 'cargo_transport');
assert.ok(Array.isArray(scenarioPatch.currentScenarioFields));

const fieldPatch = buildScenarioFieldPatch({
  form: { businessScenario: 'cargo_transport', scenarioFields: {} },
  transport: {},
  items: [createItem('9%', ['9%'])],
  taxStandards: {}
}, 'transportVehicleNumber', '苏E12345');
assert.equal(fieldPatch['form.scenarioFields.transportVehicleNumber'], '苏E12345');
assert.equal(fieldPatch.transport.vehicleNumber, '苏E12345');

const guide = buildQuickGuide({
  selectedCompanyId: '',
  form: {},
  items: [{ name: '咨询服务', quantity: '1', unitPrice: '100' }]
});
assert.equal(guide.active, 'buyer');
const handFilledBuyerGuide = buildQuickGuide({
  selectedCompanyId: '',
  form: {
    headerType: 'company',
    companyName: '手填购买方',
    taxNumber: '91320594MA21MATURE'
  },
  items: [{ name: '咨询服务', quantity: '1', unitPrice: '100' }]
});
assert.equal(handFilledBuyerGuide.active, 'submit');

assert.equal(decodeEntryScene({ scene: 'entry=ABC123' }), 'ABC123');
assert.equal(decodeEntryScene({ scene: 'code=ABC123' }), 'ABC123');
assert.equal(decodeEntryScene({ scene: 't=tenant_demo&e=ABC123' }), 'ABC123');
assert.deepEqual(decodeEntrySceneDetails({ scene: 't=tenant_demo&e=ABC123' }), {
  entryCode: 'ABC123',
  tenantId: 'tenant_demo',
  sourceScene: 't=tenant_demo&e=ABC123'
});
assert.equal(decodeEntryScene({ scene: 'source=invoice' }), '');
assert.equal(decodeEntryScene({ scene: 'ABC123' }), 'ABC123');
assert.equal(decodeEntryScene({ scene: '%E0%A4%A' }), '');
assert.equal(decodeEntryScene({ scene: 'bad=value' }), '');
assert.equal(decodeSourceScene({ scene: 't=tenant_demo&e=ABC123' }), 't=tenant_demo&e=ABC123');
const shortOrderScene = buildInvoiceEntryScene('order', 'abcdefghijklmnopqrstuvwx');
const shortGeneralScene = buildInvoiceEntryScene('general', 'abcdefghijklmnopqrstuvwx');
assert.equal(shortOrderScene, 'o=abcdefghijklmnopqrstuvwx');
assert.equal(shortGeneralScene, 'g=abcdefghijklmnopqrstuvwx');
assert.ok(shortOrderScene.length <= 32);
assert.deepEqual(decodeEntrySceneDetails({ scene: shortOrderScene }), {
  entryCode: '',
  tenantId: '',
  entryType: 'order',
  tokenCode: 'abcdefghijklmnopqrstuvwx',
  sourceScene: shortOrderScene
});
assert.deepEqual(decodeEntrySceneDetails({ scene: shortGeneralScene }), {
  entryCode: '',
  tenantId: '',
  entryType: 'general',
  tokenCode: 'abcdefghijklmnopqrstuvwx',
  sourceScene: shortGeneralScene
});
assert.throws(() => buildInvoiceEntryScene('order', 'x'.repeat(29)), /扫码入口/);
assert.deepEqual(buildPrefillPatch({
  companyName: '%E8%B6%A3%E5%88%9B',
  taxNumber: '91320594MA21QC0001',
  phone: '13800000000'
}), {
  'form.companyName': '趣创',
  'form.taxNumber': '91320594MA21QC0001',
  'form.phone': '13800000000',
  'form.headerType': 'company',
  selectedCompanyId: '91320594MA21QC0001',
  companyMatchStatus: '已从公司设置带入购买方资料',
  searchSourceLabel: '公司设置'
});
assert.equal(hasRecipientContact({ recipientEmail: 'buyer@example.com' }), true);
assert.equal(hasRecipientContact({ recipientPhone: '13800000000' }), true);
assert.equal(hasRecipientContact({ recipientEmail: '', recipientPhone: '' }), false);
assert.equal(getMissingFieldSection({ blocking: ['购买方税号'], blockingKeys: ['taxNumber'] }), 'buyer-section');
assert.equal(getMissingFieldSection({ blocking: ['第 1 项商品名称'], blockingKeys: ['item[0].name'] }), 'items-section');
assert.equal(getMissingFieldSection({ blocking: ['建筑服务发生地'], blockingKeys: ['scenario.constructionLocation'] }), 'scenario-section');
assert.equal(getMissingSection({ blocking: ['建筑服务发生地'], blockingKeys: ['scenario.constructionLocation'] }), 'scenario-section');

const validItem = {
  ...createItem('6%', ['6%']),
  name: '咨询服务',
  unit: '项',
  quantity: '1',
  unitPrice: '100',
  taxRate: '6%'
};
const validationState = buildValidationState({
  form: {
    invoiceType: '增值税电子普通发票',
    headerType: 'company',
    companyName: '购买方企业',
    taxNumber: '91320594MA21QC0001',
    businessScenario: 'construction',
    scenarioFields: {}
  },
  items: [validItem],
  sellerProfile: {
    companyName: '趣创开票测试企业有限公司',
    taxNumber: '91320594MA21QC0002'
  },
  currentScenarioFields: [{ key: 'constructionLocation', label: '建筑服务发生地', required: true }]
});
assert.equal(validationState.validation.canSubmit, false);
assert.ok(validationState.validation.blocking.includes('建筑服务发生地'));
assert.equal(validationState.missingSection, 'scenario-section');

const suggestionPatch = buildSuggestionPatch({
  form: {
    invoiceType: '增值税电子普通发票',
    invoiceMedium: 'digital',
    invoiceKind: 'normal',
    taxRate: '6%',
    businessScenario: 'normal',
    scenarioFields: {},
    priceMode: 'tax_included'
  },
  items: [createItem('6%', ['6%'])],
  taxStandards: {}
}, {
  title: '咨询服务',
  defaultQuantity: '2',
  defaultUnitPrice: '100',
  defaultTaxRate: '6%',
  taxClassificationCode: '3040600000000000000'
}, 'item_search');
assert.equal(suggestionPatch.items.length, 1);
assert.equal(suggestionPatch.items[0].name, '咨询服务');
assert.equal(suggestionPatch.items[0].taxClassificationCode, '3040600000000000000');

const editedSuggestionPatch = buildSuggestionPatch({
  form: {
    invoiceType: '增值税电子普通发票',
    invoiceMedium: 'digital',
    invoiceKind: 'normal',
    taxRate: '6%',
    businessScenario: 'normal',
    scenarioFields: {},
    priceMode: 'tax_included'
  },
  items: [{
    ...createItem('6%', ['6%']),
    id: 'existing-line',
    name: '原项目',
    quantity: '2',
    unitPrice: '50.00',
    amount: '100.00',
    amountWithTax: '100.00'
  }],
  projectEditorVisible: true,
  taxStandards: {}
}, {
  itemName: '*生产生活服务*技术服务费',
  defaultTaxRate: '6%',
  taxClassificationCode: '3040203000000000000',
  unit: '项'
}, 'item_search');
assert.equal(editedSuggestionPatch.items[0].id, 'existing-line');
assert.equal(editedSuggestionPatch.items[0].unitPrice, '50.00');
assert.equal(editedSuggestionPatch.items[0].quantity, '2');
assert.equal(editedSuggestionPatch.items[0].taxClassificationCode, '3040203000000000000');

const quickPatch = buildQuickMenuItemPatch({
  form: { invoiceType: '增值税电子普通发票', taxRate: '6%' },
  items: [createItem('6%', ['6%'])]
}, { key: 'common', name: '常用' }, {
  key: 'consulting',
  title: '咨询服务',
  itemName: '咨询服务',
  unit: '项',
  defaultQuantity: '1',
  defaultUnitPrice: '100',
  amountMode: 'fixed',
  defaultTaxRate: '6%'
}, 'consulting');
assert.equal(quickPatch.items.length, 1);
assert.equal(quickPatch.items[0].sourceMenu.menuItemId, 'consulting');
assert.equal(quickPatch.sourceChannel, 'quick_menu');

const editorPatch = buildProjectEditorOpenPatch({
  form: { businessScenario: 'normal', taxRate: '6%' },
  items: [createItem('6%', ['6%'])],
  taxRates: ['6%']
});
assert.equal(editorPatch.projectEditorVisible, true);
assert.equal(editorPatch.items[0].name, '*生产生活服务*服务费');

const repairedEditorPatch = buildProjectEditorOpenPatch({
  form: { businessScenario: 'construction', taxRate: '9%' },
  items: [{ ...createItem('9%', ['9%']), name: '100100' }],
  taxRates: ['9%']
});
assert.equal(repairedEditorPatch.items[0].name, '*建筑服务*工程服务费');

const invoicePageWxml = fs.readFileSync(path.join(__dirname, '../../pages/invoice/index.wxml'), 'utf8');
const invoicePageJs = fs.readFileSync(path.join(__dirname, '../../pages/invoice/index.js'), 'utf8');
const itemMemoryController = fs.readFileSync(path.join(__dirname, '../../pages/invoice/item-memory-controller.js'), 'utf8');
const previewSubmitController = fs.readFileSync(path.join(__dirname, '../../pages/invoice/preview-submit-controller.js'), 'utf8');
const invoiceSubmitHelper = fs.readFileSync(path.join(__dirname, '../../pages/invoice/invoice-submit-helper.js'), 'utf8');
const scanPageJs = fs.readFileSync(path.join(__dirname, '../../pages/scan/index.js'), 'utf8');
assert.match(invoicePageWxml, /税收分类编码/);
assert.match(invoicePageWxml, /政策推荐税率/);
assert.match(invoicePageWxml, /toggleProjectExtraFields/);
assert.match(invoicePageWxml, /showProjectExtraFields/);
assert.match(invoicePageWxml, /discountAdjustment\.enabled/);
assert.match(invoicePageWxml, /bindchange="toggleDiscountAdjustment"/);
assert.match(invoicePageJs, /toggleProjectExtraFields\(\)/);
assert.doesNotMatch(itemMemoryController, /applyLocalDemoDraft|LOCAL_DEMO_/);
assert.doesNotMatch(itemMemoryController, /sellerProfile\.isVirtualProfile/);
assert.doesNotMatch(itemMemoryController, /item\.source !== 'mapping'/);
assert.doesNotMatch(itemMemoryController, /suggestion\.source === 'mapping'/);
assert.doesNotMatch(itemMemoryController, /const memoryItems = .*commonItems/);
assert.match(invoicePageWxml, /税收分类编码目录/);
assert.match(invoicePageWxml, /企业账务科目仍独立归类/);
assert.match(invoicePageWxml, /loadMoreTaxCatalog/);
assert.doesNotMatch(invoicePageWxml, /projectDraftVisible|openProjectDraft|保存到本企业项目库|企业自建/);
assert.match(itemMemoryController, /source: 'tax_catalog'/);
assert.doesNotMatch(itemMemoryController, /exactMatches|applyInvoiceItemSuggestion\(exactMatches/);
assert.match(itemMemoryController, /ITEM_SEARCH_DEBOUNCE_MS/);
assert.match(itemMemoryController, /if \(requestId !== this\.itemSearchRequestId\) return/);
assert.match(itemMemoryController, /if \(this\.data\.taxCodePanelVisible\) this\.searchInvoiceItems\(\)/);
assert.match(previewSubmitController, /recentInvoiceRequests/);
assert.match(previewSubmitController, /openRequestDetail/);
assert.match(previewSubmitController, /apiConfig\.buildUrl\(imageUrl\)/);
assert.match(previewSubmitController, /withRemoteSampleImage\(getSampleTemplate/);
assert.doesNotMatch(scanPageJs, /source=invoice/);
assert.match(scanPageJs, /issueInvoiceEntryToken\(\{ type: 'general'/);
assert.match(invoicePageWxml, /entryMode === 'scan_order'/);
assert.match(invoicePageWxml, /entryMode === 'scan_general'/);
assert.match(invoiceSubmitHelper, /entryToken: data\.entryToken/);
assert.match(invoiceSubmitHelper, /entryMode: data\.entryMode/);

console.log('invoice page model test passed');
