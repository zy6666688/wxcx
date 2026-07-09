/**
 * 统一票据类型配置
 * 所有票据类型的元数据集中管理，是整个项目的单一数据源（Single Source of Truth）
 *
 * 数据结构说明：
 * - group: 版式分组（决定预览页布局、颜色、密码区等视觉差异）
 * - category: 票据大类（数电票/税控发票/特殊行业/通用票据）
 * - canDeduct: 是否可抵扣进项税
 * - hasPasswordArea: 是否有密码区（专用发票特有）
 * - hasQRCode: 是否有二维码（电子普票特有）
 * - taxRates: 支持的税率数组
 * - requiredExtraFields: 额外必填字段（相对于基础必填）
 * - previewTemplate: 对应 preview-service 中的版式模板
 */

'use strict';

/**
 * 版式分组定义（决定预览页视觉布局）
 */
const LAYOUT_GROUPS = {
  special: {
    key: 'special',
    template: 'special',
    name: '专用发票版式',
    titleColor: '#c23928',
    titleBg: '#fff0f0',
    borderColor: '#c23928',
    partyLayout: 'grid',
    showPasswordArea: true,
    showQRCode: false,
    invoiceCodePosition: 'top-left',
    invoiceCodeLabel: '发票代码：',
    invoiceNumberLabel: '发票号码：',
    showIssuerRow: true,
    issuerRowFields: ['payee', 'reviewer', 'drawer'],
    remarkLabelText: '备  注',
    transportSupported: true,
    icon: 'red'
  },
  electronic: {
    key: 'electronic',
    template: 'electronic',
    name: '电子普通发票版式',
    titleColor: '#1f6fd3',
    titleBg: '#f0f7ff',
    borderColor: '#1f6fd3',
    partyLayout: 'stack',
    showPasswordArea: false,
    showQRCode: true,
    invoiceCodePosition: 'top-right',
    invoiceCodeLabel: '发票代码：',
    invoiceNumberLabel: '发票号码：',
    showIssuerRow: true,
    issuerRowFields: ['drawer'],
    remarkLabelText: '备  注',
    transportSupported: false,
    icon: 'blue'
  },
  vehicle: {
    key: 'vehicle',
    template: 'vehicle',
    name: '机动车/二手车统一发票版式',
    titleColor: '#6a4c93',
    titleBg: '#f5f0ff',
    borderColor: '#6a4c93',
    partyLayout: 'stack',
    showPasswordArea: false,
    showQRCode: false,
    invoiceCodePosition: 'top-left',
    invoiceCodeLabel: '发票代码：',
    invoiceNumberLabel: '发票号码：',
    showIssuerRow: true,
    issuerRowFields: ['drawer'],
    remarkLabelText: '备  注',
    transportSupported: false,
    icon: 'purple'
  },
  toll: {
    key: 'toll',
    template: 'toll',
    name: '通行费电子发票版式',
    titleColor: '#4a9c6d',
    titleBg: '#f0fff4',
    borderColor: '#4a9c6d',
    partyLayout: 'stack',
    showPasswordArea: false,
    showQRCode: false,
    invoiceCodePosition: 'top-right',
    invoiceCodeLabel: '发票代码：',
    invoiceNumberLabel: '发票号码：',
    showIssuerRow: true,
    issuerRowFields: ['drawer'],
    remarkLabelText: '备  注',
    transportSupported: false,
    icon: 'green'
  },
  // 卷式发票与电子普票版式接近，但有特殊尺寸处理
  roll: {
    key: 'roll',
    template: 'roll',
    name: '卷式普通发票版式',
    titleColor: '#1f6fd3',
    titleBg: '#f0f7ff',
    borderColor: '#1f6fd3',
    partyLayout: 'stack',
    showPasswordArea: false,
    showQRCode: true,
    invoiceCodePosition: 'top-right',
    invoiceCodeLabel: '发票代码：',
    invoiceNumberLabel: '发票号码：',
    showIssuerRow: true,
    issuerRowFields: ['drawer'],
    remarkLabelText: '备  注',
    transportSupported: false,
    icon: 'blue'
  },
  // 数电票与电子普票视觉一致，标签不同
  digital: {
    key: 'digital',
    template: 'digital',
    name: '数电发票版式',
    titleColor: '#1f6fd3',
    titleBg: '#f0f7ff',
    borderColor: '#1f6fd3',
    partyLayout: 'stack',
    showPasswordArea: false,
    showQRCode: true,
    invoiceCodePosition: 'top-right',
    invoiceCodeLabel: '发票代码：',
    invoiceNumberLabel: '发票号码：',
    showIssuerRow: true,
    issuerRowFields: ['drawer'],
    remarkLabelText: '备  注',
    transportSupported: false,
    icon: 'blue'
  },
  rail: {
    key: 'rail',
    template: 'rail',
    name: '铁路客票版式',
    titleColor: '#2c5f87',
    titleBg: '#eef7fb',
    borderColor: '#2c5f87',
    partyLayout: 'none',
    showPasswordArea: false,
    showQRCode: true,
    showIssuerRow: false,
    icon: 'rail'
  },
  air: {
    key: 'air',
    template: 'air',
    name: '航空行程单版式',
    titleColor: '#316b9b',
    titleBg: '#edf6ff',
    borderColor: '#316b9b',
    partyLayout: 'none',
    showPasswordArea: false,
    showQRCode: false,
    showIssuerRow: false,
    icon: 'air'
  },
  taxi: {
    key: 'taxi',
    template: 'taxi',
    name: '出租车票版式',
    titleColor: '#525252',
    titleBg: '#f3f3f3',
    borderColor: '#525252',
    partyLayout: 'none',
    showPasswordArea: false,
    showQRCode: false,
    showIssuerRow: false,
    icon: 'taxi'
  }
};

const SPECIAL_FIELD_DEFINITIONS = {
  vehiclePlateNumber: { label: '车牌号', placeholder: '例如：苏E12345' },
  vehicleModel: { label: '车辆型号', placeholder: '请输入厂牌型号' },
  vin: { label: '车辆识别代号/VIN', placeholder: '17 位车辆识别代号' },
  engineNumber: { label: '发动机号码', placeholder: '请输入发动机号码' },
  buyerIdNumber: { label: '购买方证件号码', placeholder: '身份证或组织机构代码' },
  buyerPhone: { label: '购买方电话', placeholder: '请输入联系电话' },
  passengerName: { label: '旅客姓名', placeholder: '请输入旅客姓名' },
  idNumber: { label: '证件号码', placeholder: '请输入证件号码' },
  trainNumber: { label: '车次', placeholder: '例如：G1234' },
  flightNumber: { label: '航班号', placeholder: '例如：MU5101' },
  seatClass: { label: '席别/舱位', placeholder: '例如：二等座、经济舱' },
  departureStation: { label: '出发站', placeholder: '请输入出发站' },
  arrivalStation: { label: '到达站', placeholder: '请输入到达站' },
  departureAirport: { label: '出发机场', placeholder: '请输入出发机场' },
  arrivalAirport: { label: '到达机场', placeholder: '请输入到达机场' },
  departureTime: { label: '出发时间', placeholder: '例如：2026-06-12 09:30' },
  taxiNumber: { label: '出租车号', placeholder: '请输入车辆编号或车牌号' },
  date: { label: '乘车日期', placeholder: '例如：2026-06-12' },
  startMileage: { label: '起始里程', placeholder: '请输入起始里程' },
  endMileage: { label: '结束里程', placeholder: '请输入结束里程' },
  fare: { label: '车费金额', placeholder: '请输入车费金额' },
  tollTaxTreatment: {
    label: '通行费税务处理',
    placeholder: '请选择征税或不征税',
    inputType: 'select',
    options: ['征税', '不征税'],
    optionValues: ['taxed', 'non_taxed'],
    required: true
  },
  tollEntry: { label: '入口收费站', placeholder: '请输入入口收费站', sampleVisibility: 'workflow_only' },
  tollExit: { label: '出口收费站', placeholder: '请输入出口收费站', sampleVisibility: 'workflow_only' },
  passDate: { label: '通行日期', placeholder: '例如：2026-06-12' },
  passDateStart: { label: '通行日期起', placeholder: '例如：2026-06-01' },
  passDateEnd: { label: '通行日期止', placeholder: '例如：2026-06-30' },
  usedVehicleTradeMode: {
    label: '二手车交易模式',
    placeholder: '首期仅支持经销企业自营销售',
    inputType: 'select',
    options: ['经销企业自营销售'],
    optionValues: ['dealer_self_sale'],
    sampleVisibility: 'variant_selector'
  }
};

const BUSINESS_TAGS = [
  { key: 'rare_earth', label: '稀土' },
  { key: 'building_service', label: '建筑服务' },
  { key: 'passenger_transport', label: '旅客运输服务' },
  { key: 'cargo_transport', label: '货物运输服务' },
  { key: 'real_estate_sale', label: '不动产销售' },
  { key: 'real_estate_lease', label: '不动产经营租赁服务' },
  { key: 'agricultural_purchase', label: '农产品收购' },
  { key: 'photovoltaic_purchase', label: '光伏收购' },
  { key: 'vehicle_vessel_tax', label: '代收车船税' },
  { key: 'self_produced_agricultural', label: '自产农产品销售' },
  { key: 'difference_tax', label: '差额征税电子发票（差额开票）' },
  { key: 'difference_full', label: '差额征税电子发票（全额开票）' },
  { key: 'refined_oil', label: '成品油' }
];

/**
 * 统一票据类型完整枚举
 * key: 票据类型的显示名称（用户看到的标签）
 */
const INVOICE_TYPES = {
  // ═══════════════════════════════════════════════════════════════
  // 一、数电发票（2024年12月起全国推广，全面数字化）
  // 官方数电票票面基本内容仅列“购买方信息”等票面要素；
  // 不把传统税控专票的购买方地址电话、开户行账号强制套到电子专票。
  // ═══════════════════════════════════════════════════════════════
  '数电票（专用）': {
    group: 'digital',
    category: 'digital',
    categoryName: '数电发票',
    canDeduct: true,
    hasPasswordArea: false,   // 数电票无密码区，改用动态赋码
    hasQRCode: true,
    taxRates: ['13%', '9%', '6%', '5%', '3%', '1%', '0%'],
    requiredExtraFields: [],
    description: '全面数字化电子发票（专用），全国统一赋码，无需税控设备',
    keywords: ['数电票', '电子发票（增值税专用发票）', '数电专用', '全电发票（专用）', '全电专用'],
    defaultTaxRate: '13%',
    showTransport: false
  },
  '数电票（普通）': {
    group: 'digital',
    category: 'digital',
    categoryName: '数电发票',
    canDeduct: false,
    hasPasswordArea: false,
    hasQRCode: true,
    taxRates: ['13%', '9%', '6%', '5%', '3%', '1%', '0%'],
    requiredExtraFields: [],
    description: '全面数字化电子发票（普通），全国统一赋码，不可抵扣',
    keywords: ['数电票', '电子发票（普通发票）', '数电普票', '全电发票（普通）', '全电普票'],
    defaultTaxRate: '6%',
    showTransport: false
  },
  '数电票（通行费）': {
    group: 'toll',
    category: 'digital',
    categoryName: '数电发票',
    canDeduct: false,
    hasPasswordArea: false,
    hasQRCode: false,
    taxRates: ['3%', '1%', '0%'],
    requiredExtraFields: [],
    description: '数电发票通行费特定业务标签，适用于收费公路通行费',
    keywords: ['数电票通行费', '通行费', '公路通行费', '通行费电子发票'],
    defaultTaxRate: '3%',
    showTransport: true,
    transportFields: ['vehicleType', 'vehicleNumber'],
    specialFields: ['tollTaxTreatment', 'passDateStart', 'passDateEnd', 'tollEntry', 'tollExit'],
    requiredSpecialFields: ['tollTaxTreatment', 'passDateStart', 'passDateEnd']
  },
  '数电票（机动车）': {
    group: 'vehicle',
    category: 'digital',
    categoryName: '数电发票',
    canDeduct: false,
    hasPasswordArea: false,
    hasQRCode: false,
    taxRates: ['13%', '9%'],
    requiredExtraFields: [],
    description: '数电发票机动车特定业务标签，适用于机动车销售',
    keywords: ['数电票机动车', '机动车'],
    defaultTaxRate: '13%',
    showTransport: false,
    specialFields: ['vehiclePlateNumber', 'vehicleModel', 'vin', 'engineNumber', 'buyerIdNumber', 'buyerPhone'],
    requiredSpecialFields: ['vehicleModel', 'vin', 'engineNumber']
  },

  // ═══════════════════════════════════════════════════════════════
  // 二、传统税控发票
  // ═══════════════════════════════════════════════════════════════
  '增值税专用发票': {
    group: 'special',
    category: 'taxControl',
    categoryName: '增值税专用发票',
    canDeduct: true,
    hasPasswordArea: true,
    hasQRCode: false,
    taxRates: ['13%', '9%', '6%', '5%', '3%', '1%', '0%'],
    requiredExtraFields: ['address', 'phone', 'bankName', 'bankAccount'],
    description: '增值税专用发票（纸票），可抵扣进项税，有密码区',
    keywords: ['增值税专用发票', '专用发票', '增值税专用'],
    defaultTaxRate: '13%',
    showTransport: true,
    transportFields: ['vehicleType', 'vehicleNumber', 'departure', 'destination', 'cargoName']
  },
  '增值税电子专用发票': {
    group: 'digital',
    category: 'taxControl',
    categoryName: '增值税专用发票',
    canDeduct: true,
    hasPasswordArea: false,
    hasQRCode: true,
    taxRates: ['13%', '9%', '6%', '5%', '3%', '1%', '0%'],
    requiredExtraFields: [],
    description: '增值税电子专用发票（PDF），可抵扣进项税，有动态二维码',
    keywords: ['增值税电子专用发票', '电子专票', '电子专用发票'],
    defaultTaxRate: '13%',
    showTransport: false
  },
  '增值税电子普通发票': {
    group: 'electronic',
    category: 'taxControl',
    categoryName: '增值税普通发票',
    canDeduct: false,
    hasPasswordArea: false,
    hasQRCode: true,
    taxRates: ['13%', '9%', '6%', '5%', '3%', '1%', '0%'],
    requiredExtraFields: [],
    description: '增值税电子普通发票（PDF），不可抵扣，有二维码',
    keywords: ['增值税电子普通发票', '电子普通发票', '电子普票', '增值税普通发票'],
    defaultTaxRate: '6%',
    showTransport: false
  },
  '增值税普通发票': {
    group: 'special',
    category: 'taxControl',
    categoryName: '增值税普通发票',
    canDeduct: false,
    hasPasswordArea: true,
    hasQRCode: false,
    taxRates: ['13%', '9%', '6%', '5%', '3%', '1%', '0%'],
    requiredExtraFields: [],
    description: '增值税普通发票（纸票），不可抵扣，保留传统税控票面',
    keywords: ['增值税普通发票', '纸质普通发票', '纸质普票'],
    defaultTaxRate: '6%',
    showTransport: true,
    transportFields: ['vehicleType', 'vehicleNumber', 'departure', 'destination', 'cargoName']
  },
  '增值税普通发票（卷式）': {
    group: 'roll',
    category: 'taxControl',
    categoryName: '增值税普通发票',
    canDeduct: false,
    hasPasswordArea: false,
    hasQRCode: true,
    taxRates: ['3%', '1%', '0%'],
    requiredExtraFields: [],
    description: '增值税普通发票（卷票），首期仅支持 76mm×177.8mm 热敏纸卷式，单联',
    keywords: ['增值税普通发票（卷票）', '卷票', '卷式发票', '增值税卷票'],
    defaultTaxRate: '3%',
    showTransport: false
  },

  // ═══════════════════════════════════════════════════════════════
  // 三、特殊行业统一发票
  // ═══════════════════════════════════════════════════════════════
  '机动车销售统一发票': {
    group: 'vehicle',
    category: 'vehicle',
    categoryName: '机动车销售统一发票',
    canDeduct: false,
    hasPasswordArea: false,
    hasQRCode: false,
    taxRates: ['13%', '9%'],
    requiredExtraFields: [],
    description: '机动车销售统一发票，用于新车零售，上牌必需，不可抵扣',
    keywords: ['机动车销售统一发票', '机动车统一发票', '机动车发票', '新车发票'],
    defaultTaxRate: '13%',
    showTransport: false,
    specialFields: ['vehiclePlateNumber', 'vehicleModel', 'vin', 'engineNumber', 'buyerIdNumber', 'buyerPhone'],
    requiredSpecialFields: ['vehicleModel', 'vin', 'engineNumber']
  },
  '二手车销售统一发票': {
    group: 'vehicle',
    category: 'vehicle',
    categoryName: '二手车销售统一发票',
    canDeduct: false,
    hasPasswordArea: false,
    hasQRCode: false,
    taxRates: ['3%', '2%', '1%', '0.5%', '0%'],
    requiredExtraFields: [],
    description: '二手车销售统一发票，首期仅支持经销企业自营销售，不可抵扣',
    keywords: ['二手车销售统一发票', '二手车统一发票', '二手车发票'],
    defaultTaxRate: '2%',
    showTransport: false,
    specialFields: ['usedVehicleTradeMode', 'vehiclePlateNumber', 'vehicleModel', 'vin', 'buyerIdNumber'],
    requiredSpecialFields: ['usedVehicleTradeMode', 'vehicleModel', 'vin']
  },

  // ═══════════════════════════════════════════════════════════════
  // 四、非增值税但常见票据
  // ═══════════════════════════════════════════════════════════════
  '火车票': {
    group: 'rail',
    category: 'transport',
    categoryName: '运输客票',
    canDeduct: false,
    hasPasswordArea: false,
    hasQRCode: false,
    taxRates: ['9%'],
    requiredExtraFields: [],
    description: '铁路旅客运输客票，行程单，实名制，可按规定抵扣',
    keywords: ['火车票', '铁路客票', '动车票', '高铁票'],
    defaultTaxRate: '9%',
    showTransport: false,
    specialFields: ['passengerName', 'idNumber', 'trainNumber', 'seatClass', 'departureStation', 'arrivalStation', 'departureTime', 'fare'],
    requiredSpecialFields: ['passengerName', 'trainNumber', 'departureStation', 'arrivalStation', 'departureTime', 'fare']
  },
  '航空运输电子客票行程单': {
    group: 'air',
    category: 'transport',
    categoryName: '运输客票',
    canDeduct: false,
    hasPasswordArea: false,
    hasQRCode: false,
    taxRates: ['9%', '6%'],
    requiredExtraFields: [],
    description: '航空运输电子客票行程单，可按规定抵扣（国内旅客运输服务）',
    keywords: ['行程单', '飞机票', '航空电子客票', '机票', '航空行程单'],
    defaultTaxRate: '9%',
    showTransport: false,
    specialFields: ['passengerName', 'idNumber', 'flightNumber', 'seatClass', 'departureAirport', 'arrivalAirport', 'departureTime', 'fare'],
    requiredSpecialFields: ['passengerName', 'flightNumber', 'departureAirport', 'arrivalAirport', 'departureTime', 'fare']
  },
  '出租车发票': {
    group: 'taxi',
    category: 'transport',
    categoryName: '运输客票',
    canDeduct: false,
    hasPasswordArea: false,
    hasQRCode: false,
    taxRates: ['1.5%'],
    requiredExtraFields: [],
    description: '出租车发票，通用机打或定额，不可抵扣',
    keywords: ['出租车发票', '打车票', '出租汽车发票'],
    defaultTaxRate: '1.5%',
    showTransport: false,
    specialFields: ['taxiNumber', 'date', 'startMileage', 'endMileage', 'fare'],
    requiredSpecialFields: ['taxiNumber', 'date', 'fare']
  }
};

/**
 * 按版式分组获取所有票据类型
 * @param {string} group - 版式分组 key
 * @returns {Array} 该分组下的票据类型列表
 */
function getTypesByGroup(group) {
  const result = [];
  for (const [key, cfg] of Object.entries(INVOICE_TYPES)) {
    if (cfg.group === group) {
      result.push({ key, ...cfg });
    }
  }
  return result;
}

/**
 * 按票据大类获取所有票据类型
 * @param {string} category - 票据大类 key
 * @returns {Array} 该大类下的票据类型列表
 */
function getTypesByCategory(category) {
  const result = [];
  for (const [key, cfg] of Object.entries(INVOICE_TYPES)) {
    if (cfg.category === category) {
      result.push({ key, ...cfg });
    }
  }
  return result;
}

/**
 * 根据票据类型名称获取配置
 * @param {string} typeName - 票据类型显示名称
 * @returns {Object} 票据类型配置
 */
function getTypeConfig(typeName) {
  return INVOICE_TYPES[typeName] || null;
}

/**
 * 根据关键词识别票据类型
 * @param {string} text - OCR 识别的原始文字
 * @returns {string|null} 匹配的票据类型名称
 */
function identifyTypeByKeyword(text) {
  if (!text) return null;
  let bestMatch = null;
  let bestScore = 0;

  for (const [typeName, cfg] of Object.entries(INVOICE_TYPES)) {
    const keywords = cfg.keywords || [];
    for (const kw of keywords) {
      if (text.includes(kw)) {
        const score = kw.length;
        if (score > bestScore) {
          bestScore = score;
          bestMatch = typeName;
        }
      }
    }
  }
  return bestMatch;
}

/**
 * 获取版式分组配置
 * @param {string} groupKey - 版式分组 key
 * @returns {Object} 版式分组配置
 */
function getLayoutGroup(groupKey) {
  return LAYOUT_GROUPS[groupKey] || LAYOUT_GROUPS.electronic;
}

/**
 * 获取某票据类型的版式配置（兼容旧接口）
 * @param {string} typeName - 票据类型名称
 * @returns {Object} 版式配置
 */
function getTypeLayout(typeName) {
  const typeConfig = getTypeConfig(typeName);
  if (!typeConfig) return getLayoutGroup('electronic');
  return getLayoutGroup(typeConfig.group);
}

/**
 * 获取票据类型的版式 key（兼容旧接口）
 * @param {string} typeName
 * @returns {string}
 */
function getTypeTemplate(typeName) {
  const typeConfig = getTypeConfig(typeName);
  return typeConfig ? typeConfig.group : 'electronic';
}

/**
 * 获取所有票据类型名称列表（兼容旧接口）
 * @returns {Array}
 */
function getAllTypeNames() {
  return Object.keys(INVOICE_TYPES);
}

/**
 * 获取所有票据类型列表（带完整配置）
 * @returns {Array}
 */
function getAllTypes() {
  return Object.entries(INVOICE_TYPES).map(([key, cfg]) => ({ key, ...cfg }));
}

/**
 * 获取票据类型选择器数据（分组展示）
 * 用于前端 picker 或选择器分组展示
 * @returns {Array} [{category, types: [{name, label}]}]
 */
function getTypeSelectorData() {
  const categoryMap = {};
  for (const [name, cfg] of Object.entries(INVOICE_TYPES)) {
    const cat = cfg.categoryName || '其他';
    if (!categoryMap[cat]) {
      categoryMap[cat] = [];
    }
    categoryMap[cat].push({ name, label: cfg.description.split('，')[0] || name });
  }
  return Object.entries(categoryMap).map(([category, types]) => ({ category, types }));
}

/**
 * 常用票据类型（小程序主界面快速选择）
 * @returns {Array}
 */
function getCommonTypes() {
  return [
    '数电票（专用）',
    '数电票（普通）',
    '增值税专用发票',
    '增值税普通发票'
  ];
}

function getSpecialFieldDefinitions(typeName) {
  const config = getTypeConfig(typeName);
  if (!config) return [];
  const required = new Set(config.requiredSpecialFields || []);
  return (config.specialFields || []).map((key) => ({
    key,
    required: required.has(key),
    ...(SPECIAL_FIELD_DEFINITIONS[key] || { label: key, placeholder: '' })
  }));
}

function isDigitalInvoiceType(typeName) {
  const config = getTypeConfig(typeName);
  return Boolean(config && config.category === 'digital');
}

function getBusinessTags(typeName) {
  return isDigitalInvoiceType(typeName) ? BUSINESS_TAGS : [];
}

function getBusinessTagConfig(keyOrLabel) {
  const value = String(keyOrLabel || '').trim();
  if (!value) return null;
  return BUSINESS_TAGS.find((item) => item.key === value || item.label === value) || null;
}

module.exports = {
  BUSINESS_TAGS,
  INVOICE_TYPES,
  LAYOUT_GROUPS,
  SPECIAL_FIELD_DEFINITIONS,
  getTypesByGroup,
  getTypesByCategory,
  getTypeConfig,
  identifyTypeByKeyword,
  getLayoutGroup,
  getTypeLayout,
  getTypeTemplate,
  getAllTypeNames,
  getAllTypes,
  getTypeSelectorData,
  getCommonTypes,
  getSpecialFieldDefinitions,
  getBusinessTags,
  getBusinessTagConfig,
  isDigitalInvoiceType
};
