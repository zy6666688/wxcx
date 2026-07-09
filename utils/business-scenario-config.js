'use strict';

const BUSINESS_SCENARIOS = {
  normal: {
    key: 'normal',
    label: '正常',
    businessTag: '',
    defaultItemName: '*生产生活服务*服务费',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  construction: {
    key: 'construction',
    label: '建筑',
    businessTag: 'building_service',
    defaultItemName: '*建筑服务*工程服务费',
    requiredScenarioFields: ['constructionLocation', 'constructionProjectName', 'constructionCrossRegionFlag'],
    itemColumns: ['name', 'amount', 'taxRate', 'taxAmount']
  },
  cargo_transport: {
    key: 'cargo_transport',
    label: '货物',
    businessTag: 'cargo_transport',
    defaultItemName: '*交通运输服务*货物运输服务',
    requiredScenarioFields: [
      'transportVehicleType',
      'transportVehicleNumber',
      'departurePlace',
      'arrivalPlace',
      'cargoName',
      'noVehicleCarrierFlag',
      'actualCarrierName',
      'waybillNo'
    ],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  real_estate_lease: {
    key: 'real_estate_lease',
    label: '租赁',
    businessTag: 'real_estate_lease',
    defaultItemName: '*经营租赁*不动产租赁服务',
    defaultScenarioFields: { crossCityFlag: '否', areaUnit: '平方米', advanceRentAmount: '0', depositAmount: '0' },
    requiredScenarioFields: [
      'realEstateAddress',
      'leaseStartDate',
      'leaseEndDate',
      'crossCityFlag',
      'propertyCertificateNo',
      'areaUnit',
      'area',
      'advanceRentAmount',
      'depositAmount'
    ],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  tax_service: {
    key: 'tax_service',
    label: '涉税',
    businessTag: '',
    defaultItemName: '*生产生活服务*涉税服务费',
    requiredScenarioFields: ['taxServiceType', 'servicePeriod', 'serviceMatter'],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  agricultural_purchase: {
    key: 'agricultural_purchase',
    label: '农产品收购',
    businessTag: 'agricultural_purchase',
    partyRoleMode: 'reverse_purchase',
    defaultItemName: '*农产品*农产品收购',
    defaultScenarioFields: {
      agriculturalSelfProducedFlag: '是',
      agriculturalInvoiceRegistrationFlag: '是',
      agriculturalLocalIssueFlag: '是',
      agriculturalSummaryIssueFlag: '否'
    },
    requiredScenarioFields: [
      'agriculturalSellerName',
      'agriculturalSellerIdNumber',
      'agriculturalSellerPhone',
      'agriculturalProductName',
      'agriculturalSelfProducedFlag',
      'agriculturalInvoiceRegistrationFlag',
      'agriculturalLocalIssueFlag',
      'agriculturalQuantity',
      'agriculturalUnit',
      'agriculturalUnitPrice',
      'agriculturalTotalAmount',
      'agriculturalSummaryIssueFlag'
    ],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  refined_oil: {
    key: 'refined_oil',
    label: '成品油',
    businessTag: 'refined_oil',
    defaultItemName: '*成品油*成品油',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  recycled_product_purchase: {
    key: 'recycled_product_purchase',
    label: '报废产品收购',
    businessTag: 'recycled_product_purchase',
    defaultItemName: '*报废产品*报废产品收购',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  passenger_transport: {
    key: 'passenger_transport',
    label: '旅客运输',
    businessTag: 'passenger_transport',
    defaultItemName: '*交通运输服务*旅客运输服务',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  real_estate_sale: {
    key: 'real_estate_sale',
    label: '不动产销售',
    businessTag: 'real_estate_sale',
    defaultItemName: '*销售不动产*不动产销售',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  photovoltaic_purchase: {
    key: 'photovoltaic_purchase',
    label: '光伏收购',
    businessTag: 'photovoltaic_purchase',
    defaultItemName: '*光伏收购*光伏收购',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  vehicle_vessel_tax: {
    key: 'vehicle_vessel_tax',
    label: '代收车船税',
    businessTag: 'vehicle_vessel_tax',
    defaultItemName: '*保险服务*代收车船税',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  self_produced_agricultural_sale: {
    key: 'self_produced_agricultural_sale',
    label: '自产农产品销售',
    businessTag: 'self_produced_agricultural_sale',
    defaultItemName: '*农产品*自产农产品销售',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  differential_taxation: {
    key: 'differential_taxation',
    label: '差额征税',
    businessTag: 'differential_taxation',
    defaultItemName: '*生产生活服务*差额征税项目',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  vehicle: {
    key: 'vehicle',
    label: '机动车',
    businessTag: '',
    defaultItemName: '*机动车*机动车',
    requiredScenarioFields: ['vin', 'vehicleModel', 'engineNumber', 'buyerIdNumber'],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  used_vehicle: {
    key: 'used_vehicle',
    label: '二手车',
    businessTag: 'used_vehicle',
    defaultItemName: '*二手车*二手车销售',
    requiredScenarioFields: ['vin', 'vehicleModel', 'buyerIdNumber'],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  agency_invoice: {
    key: 'agency_invoice',
    label: '代开发票',
    businessTag: 'agency_invoice',
    defaultItemName: '*生产生活服务*代开发票业务',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  toll: {
    key: 'toll',
    label: '通行费',
    businessTag: 'toll',
    defaultItemName: '*交通运输服务*通行费',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  medical_service: {
    key: 'medical_service',
    label: '医疗服务',
    businessTag: 'medical_service',
    defaultItemName: '*医疗服务*医疗服务',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  tractor_harvester: {
    key: 'tractor_harvester',
    label: '拖拉机/收割机',
    businessTag: 'tractor_harvester',
    defaultItemName: '*拖拉机和联合收割机*拖拉机和联合收割机',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  rare_earth: {
    key: 'rare_earth',
    label: '稀土',
    businessTag: 'rare_earth',
    defaultItemName: '*稀土*稀土',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  },
  special: {
    key: 'special',
    label: '特殊',
    businessTag: '',
    defaultItemName: '*生产生活服务*特殊服务费',
    requiredScenarioFields: [],
    itemColumns: ['name', 'unit', 'quantity', 'unitPrice', 'amount', 'taxRate', 'taxAmount']
  }
};

const BOSS_BUSINESS_SCENARIO_KEYS = [
  'normal',
  'tax_service',
  'construction',
  'cargo_transport',
  'real_estate_lease',
  'agricultural_purchase',
  'refined_oil',
  'recycled_product_purchase',
  'passenger_transport',
  'real_estate_sale',
  'photovoltaic_purchase',
  'vehicle_vessel_tax',
  'self_produced_agricultural_sale',
  'differential_taxation',
  'vehicle',
  'used_vehicle',
  'agency_invoice',
  'toll',
  'medical_service',
  'tractor_harvester',
  'rare_earth'
];

const SCENARIO_FIELD_DEFINITIONS = {
  tollTaxTreatment: {
    label: '通行费税务处理',
    placeholder: '请选择征税或不征税',
    inputType: 'select',
    options: ['taxed', 'non_taxed']
  },
  constructionLocation: { label: '建筑服务发生地', placeholder: '县（市、区）名称' },
  constructionProjectName: { label: '建筑项目名称', placeholder: '请输入建筑项目名称' },
  constructionCrossRegionFlag: { label: '是否跨区域涉税', placeholder: '请选择', inputType: 'select', options: ['否', '是'] },
  transportVehicleType: { label: '运输工具种类', placeholder: '请选择', inputType: 'select', options: ['公路运输', '水路运输', '铁路运输', '航空运输', '其他'] },
  transportVehicleNumber: { label: '运输工具牌号', placeholder: '例如：苏E12345' },
  departurePlace: { label: '起运地', placeholder: '请输入起运地' },
  arrivalPlace: { label: '到达地', placeholder: '请输入到达地' },
  cargoName: { label: '运输货物名称', placeholder: '请输入货物名称' },
  noVehicleCarrierFlag: { label: '是否无运输工具承运', placeholder: '请选择', inputType: 'select', options: ['否', '是'], sampleVisibility: 'remark' },
  actualCarrierName: { label: '实际承运人', placeholder: '请输入实际承运人', sampleVisibility: 'remark' },
  waybillNo: { label: '运单号', placeholder: '请输入运单号', sampleVisibility: 'remark' },
  realEstateAddress: { label: '不动产地址', placeholder: '请输入不动产详细地址' },
  leaseStartDate: { label: '租赁期起', placeholder: '请选择日期', inputType: 'date' },
  leaseEndDate: { label: '租赁期止', placeholder: '请选择日期', inputType: 'date' },
  crossCityFlag: { label: '跨地（市）标志', placeholder: '请选择', inputType: 'select', options: ['否', '是'] },
  propertyCertificateNo: { label: '不动产权证号', placeholder: '无证可填“无”' },
  areaUnit: { label: '面积单位', placeholder: '请选择', inputType: 'select', options: ['平方米', '亩', '其他'] },
  area: { label: '面积/数量', placeholder: '请输入面积', inputType: 'number' },
  advanceRentAmount: { label: '预收租金金额', placeholder: '没有请填 0', inputType: 'amount', sampleVisibility: 'remark' },
  depositAmount: { label: '押金金额', placeholder: '没有请填 0', inputType: 'amount', sampleVisibility: 'remark' },
  taxServiceType: { label: '涉税服务类型', placeholder: '请选择', inputType: 'select', options: ['纳税申报', '税务咨询', '代理记账', '其他'] },
  servicePeriod: { label: '服务期间', placeholder: '例如：2026年6月或2026-01至2026-12' },
  serviceMatter: { label: '服务事项说明', placeholder: '请输入具体服务事项' },
  agriculturalSellerName: { label: '农产品销售方/农户姓名', placeholder: '请输入销售方姓名' },
  agriculturalSellerIdNumber: { label: '农产品销售方证件号码', placeholder: '请输入身份证或其他证件号码' },
  agriculturalSellerPhone: { label: '农产品销售方联系方式', placeholder: '请输入手机号或联系电话', sampleVisibility: 'workflow_only' },
  agriculturalProductName: { label: '农产品名称', placeholder: '例如：白萝卜' },
  agriculturalSelfProducedFlag: { label: '是否自产农产品', placeholder: '请选择', inputType: 'select', options: ['是', '否'], sampleVisibility: 'workflow_only' },
  agriculturalInvoiceRegistrationFlag: { label: '收购方是否完成农产品发票登记', placeholder: '请选择', inputType: 'select', options: ['是', '否'], sampleVisibility: 'workflow_only' },
  agriculturalLocalIssueFlag: { label: '是否本地开具', placeholder: '请选择', inputType: 'select', options: ['是', '否'], sampleVisibility: 'workflow_only' },
  agriculturalQuantity: { label: '数量', placeholder: '例如：42.5', inputType: 'number' },
  agriculturalUnit: { label: '单位', placeholder: '请选择', inputType: 'select', options: ['斤', '公斤', '吨', '箱', '其他'] },
  agriculturalUnitPrice: { label: '单价', placeholder: '例如：1.70', inputType: 'amount' },
  agriculturalTotalAmount: { label: '总价', placeholder: '例如：72.25', inputType: 'amount' },
  agriculturalSummaryIssueFlag: { label: '是否汇总开具', placeholder: '请选择', inputType: 'select', options: ['否', '是'], sampleVisibility: 'workflow_only' },
  vin: { label: '车辆识别代号/VIN', placeholder: '请输入车架号码' },
  vehicleModel: { label: '车辆型号', placeholder: '请输入车辆型号' },
  engineNumber: { label: '发动机号', placeholder: '请输入发动机号' },
  buyerIdNumber: { label: '购方证件号码', placeholder: '请输入购方证件号码' }
};

const INVOICE_TYPE_BY_MODE = {
  digital_special: '数电票（专用）',
  digital_normal: '数电票（普通）',
  paper_special: '增值税专用发票',
  paper_normal: '增值税普通发票'
};

const SCENARIO_ALIASES = {
  正常: 'normal',
  普通: 'normal',
  建筑: 'construction',
  建筑服务: 'construction',
  施工: 'construction',
  工程: 'construction',
  运输: 'cargo_transport',
  货物运输: 'cargo_transport',
  货运: 'cargo_transport',
  不动产租赁: 'real_estate_lease',
  房屋租赁: 'real_estate_lease',
  租赁: 'real_estate_lease',
  涉税: 'tax_service',
  涉税服务: 'tax_service',
  财税服务: 'tax_service',
  农产品: 'agricultural_purchase',
  农产品收购: 'agricultural_purchase',
  收购: 'agricultural_purchase',
  成品油: 'refined_oil',
  报废产品收购: 'recycled_product_purchase',
  旅客运输: 'passenger_transport',
  不动产销售: 'real_estate_sale',
  光伏收购: 'photovoltaic_purchase',
  代收车船税: 'vehicle_vessel_tax',
  自产农产品销售: 'self_produced_agricultural_sale',
  差额征税: 'differential_taxation',
  机动车: 'vehicle',
  二手车: 'used_vehicle',
  代开发票: 'agency_invoice',
  通行费: 'toll',
  医疗服务: 'medical_service',
  拖拉机: 'tractor_harvester',
  联合收割机: 'tractor_harvester',
  稀土: 'rare_earth',
  特殊: 'special'
};

function cleanKey(value, fallback) {
  const key = String(value || '').trim();
  return key || fallback;
}

function normalizeBusinessScenario(value) {
  const key = cleanKey(value, 'normal');
  if (BUSINESS_SCENARIOS[key]) return key;
  return SCENARIO_ALIASES[key] || 'normal';
}

function getBusinessScenarioConfig(value) {
  return BUSINESS_SCENARIOS[normalizeBusinessScenario(value)];
}

function getScenarioFieldDefinitions(value) {
  const scenario = getBusinessScenarioConfig(value);
  const required = new Set(scenario.requiredScenarioFields || []);
  return Object.entries(SCENARIO_FIELD_DEFINITIONS)
    .filter(([key]) => required.has(key))
    .map(([key, config]) => ({ key, required: true, ...config }));
}

function getScenarioDefaultFields(value) {
  return { ...(getBusinessScenarioConfig(value).defaultScenarioFields || {}) };
}

function normalizeInvoiceMedium(value, invoiceType = '') {
  const text = String(value || '').trim();
  if (['paper', '纸质', '纸票'].includes(text)) return 'paper';
  if (['digital', '数电', '电子', '全电'].includes(text)) return 'digital';
  if (/数电|电子|全电/.test(String(invoiceType || ''))) return 'digital';
  return /纸质|增值税专用发票$|增值税普通发票$/.test(String(invoiceType || '')) ? 'paper' : 'digital';
}

function normalizeInvoiceKind(value, invoiceType = '') {
  const text = String(value || '').trim();
  if (['special', '专票', '专用', '增值税专用发票'].includes(text)) return 'special';
  if (['normal', '普票', '普通', '增值税普通发票'].includes(text)) return 'normal';
  return /专用|专票/.test(String(invoiceType || '')) ? 'special' : 'normal';
}

function resolveInvoiceTypeByMode(medium, kind) {
  return INVOICE_TYPE_BY_MODE[`${normalizeInvoiceMedium(medium)}_${normalizeInvoiceKind(kind)}`]
    || INVOICE_TYPE_BY_MODE.digital_normal;
}

function normalizeScenarioFields(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  return Object.entries(SCENARIO_FIELD_DEFINITIONS).reduce((result, [key]) => {
    if (source[key] !== undefined) result[key] = String(source[key] || '').trim();
    return result;
  }, {});
}

function missingScenarioFields(businessScenario, scenarioFields = {}) {
  const scenario = getBusinessScenarioConfig(businessScenario);
  return (scenario.requiredScenarioFields || [])
    .filter((key) => !String(scenarioFields[key] || '').trim())
    .map((key) => ({ key, ...(SCENARIO_FIELD_DEFINITIONS[key] || { label: key, placeholder: '' }) }));
}

function toMoneyNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round((number + Number.EPSILON) * 100) / 100 : 0;
}

function validateScenarioFieldValues(businessScenario, scenarioFields = {}) {
  const scenarioKey = normalizeBusinessScenario(businessScenario);
  const fields = normalizeScenarioFields(scenarioFields);
  const issues = [];
  if (scenarioKey === 'real_estate_lease'
    && fields.leaseStartDate
    && fields.leaseEndDate
    && fields.leaseEndDate < fields.leaseStartDate) {
    issues.push({
      key: 'lease_period',
      title: '租赁期',
      status: 'blocked',
      detail: '租赁期止不能早于租赁期起。',
      code: 'LEASE_PERIOD_INVALID',
      blocking: true
    });
  }
  if (scenarioKey === 'agricultural_purchase') {
    const quantity = toMoneyNumber(fields.agriculturalQuantity);
    const unitPrice = toMoneyNumber(fields.agriculturalUnitPrice);
    const total = toMoneyNumber(fields.agriculturalTotalAmount);
    if (quantity > 0 && unitPrice > 0 && total > 0) {
      const expected = toMoneyNumber(quantity * unitPrice);
      if (Math.abs(expected - total) > 0.01) {
        issues.push({
          key: 'agricultural_amount_match',
          title: '农产品金额核对',
          status: 'warning',
          detail: `数量 × 单价 = ${expected.toFixed(2)}，与总价 ${total.toFixed(2)} 不一致，请会计复核。`,
          code: 'AGRICULTURAL_TOTAL_MISMATCH',
          blocking: false
        });
      }
    }
    [
      ['agriculturalSelfProducedFlag', '不是自产农产品，请会计确认是否适用农产品收购发票。'],
      ['agriculturalInvoiceRegistrationFlag', '收购方未完成农产品发票登记，请会计确认开具资格。'],
      ['agriculturalLocalIssueFlag', '非本地开具，请会计确认地域限制和资料留存。']
    ].forEach(([key, detail]) => {
      if (fields[key] && fields[key] !== '是') {
        issues.push({
          key,
          title: '农产品资格核对',
          status: 'warning',
          detail,
          code: 'AGRICULTURAL_QUALIFICATION_REVIEW',
          blocking: false
        });
      }
    });
    if (fields.agriculturalSummaryIssueFlag === '是') {
      issues.push({
        key: 'agriculturalSummaryIssueFlag',
        title: '农产品清单核对',
        status: 'warning',
        detail: '汇总开具时需要保存购货清单和付款凭证。',
        code: 'AGRICULTURAL_SUMMARY_EVIDENCE',
        blocking: false
      });
    }
  }
  return issues;
}

module.exports = {
  BOSS_BUSINESS_SCENARIO_KEYS,
  BUSINESS_SCENARIOS,
  SCENARIO_FIELD_DEFINITIONS,
  getBusinessScenarioConfig,
  getScenarioDefaultFields,
  getScenarioFieldDefinitions,
  missingScenarioFields,
  normalizeBusinessScenario,
  normalizeInvoiceKind,
  normalizeInvoiceMedium,
  normalizeScenarioFields,
  resolveInvoiceTypeByMode,
  validateScenarioFieldValues
};
