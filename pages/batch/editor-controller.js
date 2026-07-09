const batchService = require('../../services/batch-service');
const {
  getAllTypeNames,
  getSpecialFieldDefinitions
} = require('../../utils/invoice-types-config');
const {
  convertItemsPriceMode,
  normalizePriceMode,
  priceModeToIncludeTax
} = require('../../utils/invoice-calculator');
const {
  BOSS_BUSINESS_SCENARIO_KEYS,
  BUSINESS_SCENARIOS,
  getScenarioDefaultFields,
  getScenarioFieldDefinitions,
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium,
  normalizeScenarioFields,
  resolveInvoiceTypeByMode
} = require('../../utils/business-scenario-config');

const BATCH_INVOICE_TYPES = getAllTypeNames();
const BATCH_INVOICE_MEDIUM_OPTIONS = [
  { key: 'digital', label: '数电' },
  { key: 'paper', label: '纸质' }
];
const BATCH_INVOICE_KIND_OPTIONS = [
  { key: 'special', label: '专票' },
  { key: 'normal', label: '普票' }
];
const BATCH_BUSINESS_SCENARIO_OPTIONS = BOSS_BUSINESS_SCENARIO_KEYS
  .map((key) => BUSINESS_SCENARIOS[key]);
const DEFAULT_EDITOR_SPECIAL_FIELDS = getSpecialFieldDefinitions('增值税电子普通发票');

function emptyEditor() {
  return {
    id: '',
    buyerName: '',
    buyerTaxNumber: '',
    buyerAddress: '',
    invoiceType: '增值税电子普通发票',
    invoiceMedium: 'digital',
    invoiceKind: 'normal',
    businessScenario: 'normal',
    scenarioFields: {},
    includeTax: true,
    priceMode: 'tax_included',
    businessTag: '',
    items: [{
      name: '',
      specification: '',
      unit: '项',
      quantity: '1',
      unitPrice: '',
      taxRate: ''
    }]
  };
}

function firstItem(task) {
  const items = Array.isArray(task.items) && task.items.length ? task.items : emptyEditor().items;
  return { ...items[0] };
}

function buildEditorState(task) {
  const invoiceMedium = normalizeInvoiceMedium(task.invoiceMedium, task.invoiceType);
  const invoiceKind = normalizeInvoiceKind(task.invoiceKind, task.invoiceType);
  const businessScenario = normalizeBusinessScenario(task.businessScenario);
  const scenarioFields = {
    ...getScenarioDefaultFields(businessScenario),
    ...normalizeScenarioFields(task.scenarioFields || {})
  };
  const resolvedType = resolveInvoiceTypeByMode(invoiceMedium, invoiceKind);
  const invoiceType = BATCH_INVOICE_TYPES.includes(task.invoiceType)
    ? task.invoiceType
    : resolvedType;
  const item = firstItem(task);
  return {
    editorTask: {
      ...emptyEditor(),
      ...task,
      invoiceType,
      invoiceMedium,
      invoiceKind,
      businessScenario,
      scenarioFields,
      priceMode: normalizePriceMode(task.priceMode, task.includeTax !== false),
      includeTax: priceModeToIncludeTax(normalizePriceMode(task.priceMode, task.includeTax !== false)),
      special: task.special && typeof task.special === 'object' ? task.special : {},
      items: [{ ...item, taxRate: String(item.taxRate || '') }]
    },
    editorInvoiceTypeIndex: Math.max(BATCH_INVOICE_TYPES.indexOf(invoiceType), 0),
    editorSpecialFields: getSpecialFieldDefinitions(invoiceType),
    editorScenarioFields: getScenarioFieldDefinitions(businessScenario).map((field) => ({
      ...field,
      value: scenarioFields[field.key] || '',
      optionIndex: Math.max((field.options || []).indexOf(scenarioFields[field.key] || ''), 0)
    }))
  };
}

const batchEditorMethods = {
  openEditor(event) {
    const task = this.data.batch.tasks.find((item) => item.id === event.currentTarget.dataset.id);
    if (!task) return;
    this.setData({
      editorVisible: true,
      ...buildEditorState(task)
    });
  },

  closeEditor() {
    this.setData({ editorVisible: false });
  },

  updateEditorField(event) {
    const field = event.currentTarget.dataset.field;
    this.setData({ [`editorTask.${field}`]: event.detail.value });
  },

  updateEditorItem(event) {
    const field = event.currentTarget.dataset.field;
    this.setData({ [`editorTask.items[0].${field}`]: event.detail.value });
  },

  changeEditorInvoiceType(event) {
    const index = Number(event.detail.value);
    const invoiceType = BATCH_INVOICE_TYPES[index] || '增值税电子普通发票';
    this.setData({
      'editorTask.invoiceType': invoiceType,
      'editorTask.special': {},
      editorInvoiceTypeIndex: index,
      editorSpecialFields: getSpecialFieldDefinitions(invoiceType)
    });
  },

  selectEditorInvoiceMode(event) {
    const invoiceMedium = normalizeInvoiceMedium(event.currentTarget.dataset.medium || this.data.editorTask.invoiceMedium);
    const invoiceKind = normalizeInvoiceKind(event.currentTarget.dataset.kind || this.data.editorTask.invoiceKind);
    const invoiceType = resolveInvoiceTypeByMode(invoiceMedium, invoiceKind);
    this.setData({
      'editorTask.invoiceMedium': invoiceMedium,
      'editorTask.invoiceKind': invoiceKind,
      'editorTask.invoiceType': invoiceType,
      'editorTask.special': {},
      editorInvoiceTypeIndex: Math.max(BATCH_INVOICE_TYPES.indexOf(invoiceType), 0),
      editorSpecialFields: getSpecialFieldDefinitions(invoiceType)
    });
  },

  selectEditorBusinessScenario(event) {
    const businessScenario = normalizeBusinessScenario(event.currentTarget.dataset.key);
    const scenarioFields = {
      ...getScenarioDefaultFields(businessScenario),
      ...normalizeScenarioFields(this.data.editorTask.scenarioFields || {})
    };
    this.setData({
      'editorTask.businessScenario': businessScenario,
      'editorTask.scenarioFields': scenarioFields,
      editorScenarioFields: getScenarioFieldDefinitions(businessScenario).map((field) => ({
        ...field,
        value: scenarioFields[field.key] || '',
        optionIndex: Math.max((field.options || []).indexOf(scenarioFields[field.key] || ''), 0)
      }))
    });
  },

  setEditorScenarioFieldValue(field, value) {
    const scenarioFields = {
      ...(this.data.editorTask.scenarioFields || {}),
      [field]: value
    };
    this.setData({
      [`editorTask.scenarioFields.${field}`]: value,
      editorScenarioFields: getScenarioFieldDefinitions(this.data.editorTask.businessScenario).map((definition) => ({
        ...definition,
        value: scenarioFields[definition.key] || '',
        optionIndex: Math.max((definition.options || []).indexOf(scenarioFields[definition.key] || ''), 0)
      }))
    });
  },

  updateEditorScenarioField(event) {
    this.setEditorScenarioFieldValue(event.currentTarget.dataset.field, event.detail.value);
  },

  updateEditorScenarioPickerField(event) {
    const field = event.currentTarget.dataset.field;
    const definition = (this.data.editorScenarioFields || []).find((item) => item.key === field) || {};
    const value = definition.inputType === 'select'
      ? (definition.options || [])[Number(event.detail.value)] || ''
      : event.detail.value;
    this.setEditorScenarioFieldValue(field, value);
  },

  toggleEditorIncludeTax(event) {
    this.changeEditorPriceMode({
      currentTarget: { dataset: { mode: event.detail.value ? 'tax_included' : 'tax_excluded' } }
    });
  },

  changeEditorPriceMode(event) {
    const rawMode = event.currentTarget.dataset.mode || event.target.dataset.mode;
    if (!rawMode) return;
    const priceMode = normalizePriceMode(rawMode);
    const currentMode = this.data.editorTask.priceMode
      || (this.data.editorTask.includeTax === false ? 'tax_excluded' : 'tax_included');
    if (priceMode === currentMode) return;
    this.setData({
      'editorTask.priceMode': priceMode,
      'editorTask.includeTax': priceModeToIncludeTax(priceMode),
      'editorTask.items': convertItemsPriceMode(this.data.editorTask.items, priceMode, currentMode)
    });
  },

  updateEditorSpecialField(event) {
    const field = event.currentTarget.dataset.field;
    this.setData({ [`editorTask.special.${field}`]: event.detail.value });
  },

  updateEditorSpecialPickerField(event) {
    const field = event.currentTarget.dataset.field;
    const definition = (this.data.editorSpecialFields || []).find((item) => item.key === field) || {};
    const index = Number(event.detail.value);
    const value = (definition.optionValues || definition.options || [])[index] || '';
    this.setData({ [`editorTask.special.${field}`]: value });
  },

  findNextInvalidTask(batch, currentId) {
    const tasks = (batch && batch.tasks) || [];
    if (!tasks.length) return null;
    const currentIndex = Math.max(tasks.findIndex((task) => task.id === currentId), 0);
    const rotated = tasks.slice(currentIndex + 1).concat(tasks.slice(0, currentIndex + 1));
    return rotated.find((task) => task.status === 'invalid') || null;
  },

  async saveEditorTask(continueNext) {
    wx.showLoading({ title: '重新校验' });
    try {
      const result = await batchService.updateTask(
        this.data.batch.id,
        this.data.editorTask.id,
        this.data.editorTask
      );
      const nextTask = continueNext ? this.findNextInvalidTask(result.batch, this.data.editorTask.id) : null;
      if (nextTask) {
        this.setBatch(result.batch);
        this.setData({
          editorVisible: true,
          ...buildEditorState(nextTask)
        });
        wx.showToast({ title: '已跳到下一张', icon: 'success' });
        return;
      }
      this.setData({ editorVisible: false });
      this.setBatch(result.batch);
      wx.showToast({ title: '已更新', icon: 'success' });
    } catch (error) {
      wx.showModal({ title: '保存失败', content: error.message, showCancel: false });
    } finally {
      wx.hideLoading();
    }
  },

  async saveTask() {
    return this.saveEditorTask(false);
  },

  async saveTaskAndNext() {
    return this.saveEditorTask(true);
  }
};

module.exports = {
  BATCH_INVOICE_TYPES,
  BATCH_INVOICE_MEDIUM_OPTIONS,
  BATCH_INVOICE_KIND_OPTIONS,
  BATCH_BUSINESS_SCENARIO_OPTIONS,
  DEFAULT_EDITOR_SPECIAL_FIELDS,
  batchEditorMethods,
  buildEditorState,
  emptyEditor
};
