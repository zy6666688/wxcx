const XLSX = require('xlsx');
const { createBatch } = require('./batch-runtime');
const {
  getBusinessTagConfig,
  getBusinessTags,
  getAllTypeNames,
  getSpecialFieldDefinitions
} = require('../../utils/invoice-types-config');
const { normalizePriceMode, priceModeToIncludeTax } = require('../../utils/invoice-calculator');
const { parseTaxRate } = require('../../utils/tax-rate');
const {
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium,
  normalizeScenarioFields
} = require('../../utils/business-scenario-config');

const DEFAULT_INVOICE_TYPE = '增值税电子普通发票';
const REQUIRED_COLUMNS = ['buyerName', 'buyerTaxNumber', 'itemName'];

const BASE_COLUMN_ALIASES = {
  invoiceNo: ['发票序号', '发票编号', '序号', '单据号', 'invoiceNo', 'invoiceId', 'invoice'],
  buyerName: ['购买方全称', '购买方名称', '客户名称', '抬头', '公司名称', 'buyerName'],
  buyerTaxNumber: ['信用代码', '统一社会信用代码', '纳税人识别号', '税号', '购买方税号', 'buyerTaxNumber'],
  buyerAddress: ['地址', '注册地址', '购买方地址', 'buyerAddress'],
  buyerPhone: ['电话', '购买方电话', '联系电话', 'buyerPhone'],
  buyerBankName: ['开户行', '开户银行', '购买方开户行', 'buyerBankName'],
  buyerBankAccount: ['账号', '银行账号', '购买方账号', 'buyerBankAccount'],
  entryCode: ['客户入口码', '客户短码', '入口码', 'entryCode'],
  customerId: ['客户ID', '客户编号', 'customerId'],
  invoiceType: ['发票类型', '票据类型', '票种', 'invoiceType'],
  invoiceMedium: ['票据介质', '发票介质', 'invoiceMedium'],
  invoiceKind: ['发票种类', '专普票', 'invoiceKind'],
  businessScenario: ['业务场景', '业务类型', '场景', 'businessScenario'],
  taxMethod: ['计税方法', 'taxMethod'],
  includeTax: ['含税', '是否含税', '价税合计口径', 'includeTax'],
  priceMode: ['价格口径', '单价口径', 'priceMode'],
  businessTag: ['特定业务标签', '业务标签', 'businessTag'],
  itemName: ['项目名称', '商品名称', '商品服务名称', '服务名称', 'itemName'],
  specification: ['规格型号', '规格', '型号', 'specification'],
  unit: ['单位', 'unit'],
  quantity: ['数量', 'qty', 'quantity'],
  unitPrice: ['单价', '金额', 'unitPrice'],
  taxIncludedUnitPrice: ['含税单价', '含税金额'],
  taxExcludedUnitPrice: ['不含税单价', '未税单价', '不含税金额', '未税金额'],
  taxRate: ['税率', '征收率', 'taxRate'],
  taxTreatmentCode: ['税务状态编码', '税务处理编码', 'taxTreatmentCode'],
  taxTreatmentLabel: ['税务状态', '税务处理', 'taxTreatmentLabel'],
  taxTreatmentReason: ['税务状态说明', '税务处理说明', 'taxTreatmentReason'],
  remark: ['备注', '说明', 'remark'],
  'transport.vehicleType': ['运输工具种类', '运输工具类型', '车辆类型'],
  'transport.vehicleNumber': ['运输工具牌号', '运输工具号码', '车牌号', '车牌号码'],
  'transport.departure': ['起运地', '出发地'],
  'transport.destination': ['到达地', '目的地'],
  'transport.cargoName': ['运输货物名称', '货物名称'],
  'scenarioFields.constructionLocation': ['建筑服务发生地', '发生地'],
  'scenarioFields.constructionProjectName': ['建筑项目名称', '建筑工程名称'],
  'scenarioFields.transportVehicleType': ['场景运输工具种类'],
  'scenarioFields.transportVehicleNumber': ['场景运输工具牌号'],
  'scenarioFields.departurePlace': ['场景起运地'],
  'scenarioFields.arrivalPlace': ['场景到达地'],
  'scenarioFields.cargoName': ['场景运输货物名称'],
  'scenarioFields.realEstateAddress': ['不动产地址', '租赁不动产地址'],
  'scenarioFields.leaseStartDate': ['租赁期起', '租赁开始日期'],
  'scenarioFields.leaseEndDate': ['租赁期止', '租赁结束日期'],
  'scenarioFields.crossCityFlag': ['跨地市标志', '是否跨地市'],
  'scenarioFields.propertyCertificateNo': ['不动产权证号', '产权证书编号'],
  'scenarioFields.areaUnit': ['面积单位'],
  'scenarioFields.area': ['面积', '租赁面积'],
  'scenarioFields.taxServiceType': ['涉税服务类型', '服务类型'],
  'scenarioFields.servicePeriod': ['服务期间', '服务期限'],
  'scenarioFields.serviceMatter': ['服务事项说明', '涉税事项', '服务事项']
};

const SPECIAL_COLUMN_ALIASES = {
  'special.vin': ['车架号/VIN', '车辆识别代号', '车架号', 'VIN'],
  'special.trainNumber': ['车次'],
  'special.flightNumber': ['航班号'],
  'special.tollEntry': ['入口收费站'],
  'special.tollExit': ['出口收费站'],
  'special.passengerName': ['乘客姓名', '旅客姓名'],
  'special.idNumber': ['证件号码', '身份证号'],
  'special.departureStation': ['出发站'],
  'special.arrivalStation': ['到达站'],
  'special.departureAirport': ['出发机场'],
  'special.arrivalAirport': ['到达机场'],
  'special.departureTime': ['出发时间'],
  'special.vehiclePlateNumber': ['车牌号'],
  'special.vehicleModel': ['车辆型号'],
  'special.engineNumber': ['发动机号码'],
  'special.passDate': ['通行日期'],
  'special.taxiNumber': ['出租车号'],
  'special.date': ['乘车日期'],
  'special.fare': ['车费金额']
};

const TEMPLATE_COLUMNS = [
  '发票序号',
  '购买方全称',
  '信用代码',
  '地址',
  '电话',
  '开户行',
  '账号',
  '发票类型',
  '票据介质',
  '专普票',
  '业务场景',
  '价格口径',
  '项目名称',
  '规格型号',
  '单位',
  '数量',
  '含税单价',
  '不含税单价',
  '税率',
  '税务状态',
  '税务状态说明',
  '备注',
  '建筑服务发生地',
  '建筑项目名称',
  '起运地',
  '到达地',
  '运输货物名称',
  '不动产地址',
  '租赁期起',
  '租赁期止'
];

const TEMPLATE_EXAMPLE = [
  'INV-001',
  '苏州示例客户有限公司',
  '91320594MA21ABCD11',
  '苏州市示例路88号',
  '0512-88889999',
  '中国银行苏州支行',
  '6222000000000000000',
  '数电票（普通）',
  'digital',
  'normal',
  'normal',
  'tax_included',
  '*生产生活服务*咨询服务费',
  '标准服务',
  '项',
  '1',
  '1060',
  '',
  '6%',
  '正常征税',
  '示例为正常征税；免税/零税率/差额/简易计税需会计复核',
  '示例行，可删除后导入'
];

function buildImportTemplateWorkbook() {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    TEMPLATE_COLUMNS,
    TEMPLATE_EXAMPLE,
    ['说明：必填列为购买方全称、信用代码、项目名称、数量、单位、含税单价或不含税单价。税率会按政策库重新锁定。']
  ]);
  sheet['!cols'] = TEMPLATE_COLUMNS.map((header) => ({ wch: Math.max(12, header.length + 4) }));
  XLSX.utils.book_append_sheet(workbook, sheet, '批量开票模板');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

function text(value) {
  return String(value ?? '').trim();
}

function cleanHeader(value) {
  return text(value)
    .replace(/^\uFEFF/, '')
    .replace(/\s+/g, '')
    .replace(/[()（）:：]/g, '')
    .toLowerCase();
}

function addAlias(map, field, aliases = []) {
  aliases.forEach((alias) => {
    const key = cleanHeader(alias);
    if (key && !map.has(key)) map.set(key, field);
  });
}

function buildAliasMap() {
  const map = new Map();
  Object.entries(BASE_COLUMN_ALIASES).forEach(([field, aliases]) => addAlias(map, field, aliases));
  Object.entries(SPECIAL_COLUMN_ALIASES).forEach(([field, aliases]) => addAlias(map, field, aliases));
  getAllTypeNames().forEach((typeName) => {
    getSpecialFieldDefinitions(typeName).forEach((definition) => {
      addAlias(map, `special.${definition.key}`, [definition.label, definition.key]);
    });
  });
  return map;
}

function parseDelimited(textContent, delimiter) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const source = String(textContent || '').replace(/^\uFEFF/, '');
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    if (quoted) {
      if (char === '"' && next === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === delimiter) {
      row.push(cell);
      cell = '';
      continue;
    }
    if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      continue;
    }
    if (char === '\r') continue;
    cell += char;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

function parseWorkbook(buffer) {
  const workbook = XLSX.read(buffer, {
    type: 'buffer',
    cellDates: false,
    raw: false
  });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return [];
  return XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
    header: 1,
    defval: '',
    raw: false
  });
}

function parseRows(uploadInput) {
  const fileName = text(uploadInput.fileName || uploadInput.name);
  const lowerName = fileName.toLowerCase();
  if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
    return parseWorkbook(uploadInput.buffer);
  }
  if (lowerName.endsWith('.tsv')) {
    return parseDelimited(uploadInput.buffer.toString('utf8'), '\t');
  }
  if (lowerName.endsWith('.csv') || uploadInput.mimeType === 'text/csv') {
    return parseDelimited(uploadInput.buffer.toString('utf8'), ',');
  }
  const error = new Error('仅支持 .xlsx、.csv、.tsv 批量导入文件');
  error.statusCode = 400;
  throw error;
}

function isEmptyRow(row) {
  return !row.some((cell) => text(cell));
}

function findHeaderIndex(rows) {
  return rows.findIndex((row) => !isEmptyRow(row));
}

function buildColumnMappings(headers) {
  const aliasMap = buildAliasMap();
  return headers.map((header, index) => {
    const normalized = cleanHeader(header);
    const field = aliasMap.get(normalized) || '';
    return {
      index,
      originalHeader: text(header),
      field,
      status: field ? 'mapped' : 'unknown'
    };
  });
}

function assertRequiredColumns(columnMappings) {
  const mapped = new Set(columnMappings.map((item) => item.field).filter(Boolean));
  const missing = REQUIRED_COLUMNS.filter((field) => !mapped.has(field));
  const hasAnyUnitPrice = ['unitPrice', 'taxIncludedUnitPrice', 'taxExcludedUnitPrice']
    .some((field) => mapped.has(field));
  if (!hasAnyUnitPrice) missing.push('unitPrice');
  if (!missing.length) return;
  const labels = {
    buyerName: '购买方全称',
    buyerTaxNumber: '信用代码',
    itemName: '项目名称',
    unitPrice: '单价',
  };
  const error = new Error(`导入表缺少核心列：${missing.map((field) => labels[field] || field).join('、')}`);
  error.statusCode = 400;
  error.code = 'BATCH_IMPORT_COLUMNS_MISSING';
  throw error;
}

function parseIncludeTax(value) {
  const normalized = text(value).toLowerCase();
  if (!normalized) return true;
  return !['否', '不含税', 'false', '0', 'no', 'n'].includes(normalized);
}

function resolvePriceInput(values) {
  const explicitMode = text(values.priceMode)
    ? normalizePriceMode(values.priceMode)
    : (text(values.includeTax) ? normalizePriceMode(values.includeTax) : '');
  const hasIncludedPrice = Boolean(text(values.taxIncludedUnitPrice));
  const hasExcludedPrice = Boolean(text(values.taxExcludedUnitPrice));
  const priceMode = explicitMode
    || (hasExcludedPrice ? 'tax_excluded' : 'tax_included');
  return {
    priceMode,
    unitPrice: text(values.unitPrice)
      || text(values.taxIncludedUnitPrice)
      || text(values.taxExcludedUnitPrice),
    hasIncludedPrice,
    hasExcludedPrice
  };
}

function resolveBusinessTag(invoiceType, value, warnings) {
  const raw = text(value);
  if (!raw) return '';
  const tags = getBusinessTags(invoiceType);
  if (!tags.length) {
    warnings.push(`发票类型“${invoiceType}”不支持特定业务标签，已忽略“${raw}”`);
    return '';
  }
  const tag = getBusinessTagConfig(raw);
  if (!tag) {
    warnings.push(`特定业务标签“${raw}”不支持，已忽略`);
    return '';
  }
  return tag.key;
}

function createEmptyTask(rowNumber, groupKey) {
  return {
    rowNumbers: [rowNumber],
    groupKey,
    buyerName: '',
    buyerTaxNumber: '',
    buyerAddress: '',
    buyerPhone: '',
    buyerBankName: '',
    buyerBankAccount: '',
    invoiceType: '',
    invoiceMedium: '',
    invoiceKind: '',
    businessScenario: 'normal',
    scenarioFields: {},
    entryCode: '',
    customerId: '',
    taxMethod: '',
    includeTax: true,
    priceMode: 'tax_included',
    businessTag: '',
    remark: '',
    special: {},
    transport: {},
    customFields: [],
    items: [],
    importErrors: [],
    importWarnings: []
  };
}

function setIfEmpty(target, field, value) {
  if (!target[field] && text(value)) target[field] = text(value);
}

function assignPath(target, pathName, value) {
  if (!text(value)) return;
  const [scope, field] = pathName.split('.');
  if (!field) {
    target[pathName] = text(value);
    return;
  }
  if (!target[scope] || typeof target[scope] !== 'object') target[scope] = {};
  if (!target[scope][field]) target[scope][field] = text(value);
}

function rowValues(row, columnMappings) {
  const values = {};
  const unknownValues = [];
  columnMappings.forEach((mapping) => {
    const value = text(row[mapping.index]);
    if (!value) return;
    if (mapping.field) {
      values[mapping.field] = value;
      return;
    }
    if (mapping.originalHeader) {
      unknownValues.push({
        header: mapping.originalHeader,
        value
      });
    }
  });
  return { values, unknownValues };
}

function hasMappedBusinessValue(values) {
  return Object.keys(values).some(Boolean);
}

function resolveInvoiceType(value, warnings) {
  const invoiceType = text(value) || DEFAULT_INVOICE_TYPE;
  if (getAllTypeNames().includes(invoiceType)) return invoiceType;
  warnings.push(`发票类型“${invoiceType}”不支持，已按${DEFAULT_INVOICE_TYPE}导入`);
  return DEFAULT_INVOICE_TYPE;
}

function validateRow(rowNumber, values, warnings) {
  const errors = [];
  const priceInput = resolvePriceInput(values);
  if (!text(values.buyerName)) errors.push('购买方全称为空');
  if (!text(values.buyerTaxNumber)) errors.push('信用代码为空');
  if (!text(values.itemName)) errors.push('项目名称为空');
  if (!priceInput.unitPrice) errors.push('单价为空');
  if (priceInput.hasIncludedPrice && priceInput.hasExcludedPrice) {
    errors.push('同一行不能同时填写含税单价和不含税单价');
  }
  if (priceInput.hasIncludedPrice && priceInput.priceMode === 'tax_excluded') {
    errors.push('价格口径与含税单价冲突');
  }
  if (priceInput.hasExcludedPrice && priceInput.priceMode === 'tax_included' && (text(values.priceMode) || text(values.includeTax))) {
    errors.push('价格口径与不含税单价冲突');
  }
  if (text(values.taxRate)) {
    const rate = parseTaxRate(values.taxRate);
    if (!rate.valid) errors.push(rate.message || '税率格式不正确');
  }
  if (Number(values.quantity || 1) <= 0) warnings.push(`第 ${rowNumber} 行数量不是正数，已进入任务错误校验`);
  return errors;
}

function appendRemark(task, textValue) {
  const value = text(textValue);
  if (!value) return;
  task.remark = task.remark ? `${task.remark}；${value}` : value;
}

function addRowToTask(task, rowNumber, values, unknownValues) {
  const isFirstItem = task.items.length === 0;
  const priceInput = resolvePriceInput(values);
  task.rowNumbers = Array.from(new Set(task.rowNumbers.concat(rowNumber)));
  setIfEmpty(task, 'buyerName', values.buyerName);
  setIfEmpty(task, 'buyerTaxNumber', values.buyerTaxNumber);
  setIfEmpty(task, 'buyerAddress', values.buyerAddress);
  setIfEmpty(task, 'buyerPhone', values.buyerPhone);
  setIfEmpty(task, 'buyerBankName', values.buyerBankName);
  setIfEmpty(task, 'buyerBankAccount', values.buyerBankAccount);
  if (isFirstItem) {
    task.invoiceType = values.invoiceType || DEFAULT_INVOICE_TYPE;
    task.invoiceMedium = normalizeInvoiceMedium(values.invoiceMedium || task.invoiceMedium);
    task.invoiceKind = normalizeInvoiceKind(values.invoiceKind || task.invoiceKind);
    task.businessScenario = normalizeBusinessScenario(values.businessScenario || task.businessScenario);
    task.taxMethod = text(values.taxMethod || task.taxMethod);
    task.entryCode = text(values.entryCode || task.entryCode).toUpperCase();
    task.customerId = text(values.customerId || task.customerId);
    task.priceMode = priceInput.priceMode || normalizePriceMode(values.priceMode, parseIncludeTax(values.includeTax));
    task.includeTax = priceModeToIncludeTax(task.priceMode);
    task.businessTag = values.businessTag || '';
  }
  appendRemark(task, values.remark);
  Object.entries(values).forEach(([field, value]) => {
    if (field.startsWith('special.') || field.startsWith('transport.') || field.startsWith('scenarioFields.')) {
      assignPath(task, field, value);
    }
  });
  if (unknownValues.length) {
    const rowFields = unknownValues.map((item) => ({ ...item, rowNumber }));
    task.customFields = (task.customFields || []).concat(rowFields);
  }
  task.items.push({
    name: values.itemName || '',
    specification: values.specification || '',
    unit: values.unit || '项',
    quantity: values.quantity || '1',
    unitPrice: priceInput.unitPrice || '',
    taxRate: parseTaxRate(values.taxRate).normalized || values.taxRate || '',
    taxTreatmentCode: values.taxTreatmentCode || '',
    taxTreatmentLabel: values.taxTreatmentLabel || '',
    taxTreatmentReason: values.taxTreatmentReason || '',
    priceMode: priceInput.priceMode || task.priceMode,
    customFields: unknownValues.map((item) => ({ ...item, rowNumber }))
  });
}

function buildTasksFromRows(rows, columnMappings, firstDataRowNumber = 2) {
  const tasksByKey = new Map();
  const errorRows = [];
  const warningRows = [];
  let businessRows = 0;

  rows.forEach((row, index) => {
    const rowNumber = firstDataRowNumber + index;
    if (isEmptyRow(row)) return;
    const { values, unknownValues } = rowValues(row, columnMappings);
    if (!hasMappedBusinessValue(values)) return;

    businessRows += 1;
    const warnings = [];
    values.invoiceType = resolveInvoiceType(values.invoiceType, warnings);
    values.businessTag = resolveBusinessTag(values.invoiceType, values.businessTag, warnings);
    const errors = validateRow(rowNumber, values, warnings);
    const groupKey = values.invoiceNo || `row-${rowNumber}`;
    if (!tasksByKey.has(groupKey)) {
      tasksByKey.set(groupKey, createEmptyTask(rowNumber, groupKey));
    }
    const task = tasksByKey.get(groupKey);
    if (task.items.length && text(values.buyerName) && task.buyerName && task.buyerName !== text(values.buyerName)) {
      warnings.push(`第 ${rowNumber} 行与同一发票序号首行购买方不一致，已使用首行购买方`);
    }
    const priceInput = resolvePriceInput(values);
    if (task.items.length && priceInput.priceMode && priceInput.priceMode !== task.priceMode) {
      errors.push('价格口径与同一发票序号首行不一致');
    }
    addRowToTask(task, rowNumber, values, unknownValues);
    errors.forEach((message) => task.importErrors.push(`第 ${rowNumber} 行：${message}`));
    warnings.forEach((message) => task.importWarnings.push(message));
    if (errors.length) errorRows.push({ rowNumber, errors });
    if (warnings.length) warningRows.push({ rowNumber, warnings });
  });

  if (!businessRows) {
    const error = new Error('导入文件没有可解析的业务行');
    error.statusCode = 400;
    error.code = 'BATCH_IMPORT_EMPTY';
    throw error;
  }

  return {
    tasks: Array.from(tasksByKey.values()).map((task) => ({
      ...task,
      scenarioFields: normalizeScenarioFields(task.scenarioFields),
      importRowNumbers: task.rowNumbers,
      importErrors: Array.from(new Set(task.importErrors)),
      importWarnings: Array.from(new Set(task.importWarnings))
    })),
    totalRows: businessRows,
    errorRows,
    warningRows
  };
}

function parseImportFile(uploadInput = {}) {
  if (!uploadInput.buffer || !Buffer.isBuffer(uploadInput.buffer)) {
    const error = new Error('请上传 file 字段中的批量导入文件');
    error.statusCode = 400;
    throw error;
  }
  const rows = parseRows(uploadInput).filter((row) => Array.isArray(row));
  const headerIndex = findHeaderIndex(rows);
  if (headerIndex < 0) {
    const error = new Error('导入文件为空');
    error.statusCode = 400;
    error.code = 'BATCH_IMPORT_EMPTY';
    throw error;
  }
  const headers = rows[headerIndex];
  const columnMappings = buildColumnMappings(headers);
  assertRequiredColumns(columnMappings);
  const parsed = buildTasksFromRows(rows.slice(headerIndex + 1), columnMappings, headerIndex + 2);
  const unknownColumns = columnMappings
    .filter((mapping) => mapping.status === 'unknown' && mapping.originalHeader)
    .map((mapping) => mapping.originalHeader);
  const customColumns = unknownColumns.map((header) => ({ header, scope: 'item', preserved: true }));
  return {
    tasks: parsed.tasks,
    importReport: {
      fileName: text(uploadInput.fileName),
      totalRows: parsed.totalRows,
      createdInvoiceCount: parsed.tasks.length,
      errorRows: parsed.errorRows,
      warningRows: parsed.warningRows,
      columnMappings,
      unknownColumns,
      customColumns
    }
  };
}

async function importBatch(accountId, tenantId, uploadInput = {}) {
  const parsed = parseImportFile(uploadInput);
  const batch = await createBatch(accountId, tenantId, {
    name: uploadInput.batchName || uploadInput.name || `批量导入 ${new Date().toLocaleDateString('zh-CN')}`,
    tasks: parsed.tasks,
    importReport: parsed.importReport
  }, { source: 'import' });
  const importReport = {
    ...parsed.importReport,
    createdInvoiceCount: batch.taskCount
  };
  return { batch, importReport };
}

module.exports = {
  buildImportTemplateWorkbook,
  parseDelimited,
  parseImportFile,
  importBatch
};
