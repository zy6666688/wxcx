'use strict';
const { getAllTypes, getTypeConfig, getTypeTemplate } = require('./invoice-types-config');
const {
  coordinateFor: generatedVisualCoordinateFor
} = require('./generated-sample-coordinate-contract');

function millimeterFields(rows) {
  return rows.map(([fieldPath, x, y, w, h, align = '', inputType = 'text']) => {
    const parts = fieldPath.split('.');
    return {
      fieldPath,
      label: parts[parts.length - 1],
      coordinateUnit: 'mm',
      coordinateReviewStatus: 'agent_candidate',
      x,
      y,
      w,
      h,
      align,
      inputType
    };
  });
}

function replaceTemplateFields(base, replacements) {
  const paths = new Set(replacements.map((item) => item.fieldPath));
  return [
    ...base.filter((item) => !paths.has(Array.isArray(item) ? item[0] : item.fieldPath)),
    ...replacements
  ];
}

const OFFICIAL_BASIC_FIELD_PATHS = [
  'form.invoiceName',
  'form.invoiceNumber',
  'form.invoiceDate',
  'form.companyName',
  'form.taxNumber',
  'seller.companyName',
  'seller.taxNumber',
  'items.0.name',
  'items.0.specification',
  'items.0.unit',
  'items.0.quantity',
  'items.0.unitPrice',
  'items.0.amount',
  'items.0.taxRate',
  'items.0.taxAmount',
  'totals.amountWithoutTax',
  'totals.taxAmount',
  'totals.amountWithTax',
  'form.remark',
  'form.drawer'
];

const BASE_FIELDS = [
  ['form.invoiceName', '发票名称', 37.0, 6.8, 26.0, 3.2, 'center'],
  ['form.invoiceNumber', '发票号码', 78.0, 12.0, 18.0, 2.8],
  ['form.invoiceDate', '开票日期', 78.0, 17.0, 18.0, 2.8],
  ['form.companyName', '购买方', 8.3, 26.0, 36.2, 3.2],
  ['form.taxNumber', '税号', 15.1, 30.9, 29.0, 3.2],
  ['seller.companyName', '销售方名称', 58.8, 26.0, 35.0, 3.2],
  ['seller.taxNumber', '销售方税号', 64.0, 30.9, 29.0, 3.2],
  ['seller.addressPhone', '销售方地址电话', 61.5, 35.8, 32.0, 3.2],
  ['seller.bankAccount', '销售方开户行账号', 64.2, 40.6, 30.0, 3.2],
  ['items.0.name', '项目', 3.8, 53.8, 17.5, 3.8],
  ['items.0.specification', '规格', 21.7, 53.8, 10.8, 3.8, 'center'],
  ['items.0.unit', '单位', 34.0, 53.8, 5.8, 3.8, 'center'],
  ['items.0.quantity', '数量', 42.4, 53.8, 6.8, 3.8, 'right', 'digit'],
  ['items.0.unitPrice', '单价', 52.0, 53.8, 9.6, 3.8, 'right', 'digit'],
  ['items.0.amount', '金额', 65.0, 53.8, 9.6, 3.8, 'right', 'digit'],
  ['items.0.taxRate', '税率/征收率', 76.7, 53.8, 5.8, 3.8, 'center'],
  ['items.0.taxAmount', '税额', 88.0, 53.8, 9.0, 3.8, 'right', 'digit'],
  ['totals.amountWithoutTax', '合计金额', 19.8, 70.0, 13.8, 2.8, 'right', 'digit'],
  ['totals.taxAmount', '合计税额', 61.8, 70.0, 13.8, 2.8, 'right', 'digit'],
  ['totals.uppercaseAmount', '价税合计大写', 19.0, 75.6, 34.0, 2.8],
  ['totals.amountWithTax', '价税合计', 61.8, 75.6, 13.8, 2.8, 'right', 'digit'],
  ['form.remark', '备注', 8.6, 84.8, 87.0, 5.2],
  ['form.drawer', '开票人', 71.0, 95.4, 15.0, 2.4]
];

// 增值税专用发票的购方地址电话、开户行及账号是阻断字段。
// 这里仅补齐已有专票版式中的组合行映射；其他票种/场景坐标必须由官方证据提供。
const SPECIAL_BUYER_FIELDS = [
  ['form.address', '购买方注册地址', 15.1, 35.8, 18.0, 3.2],
  ['form.phone', '购买方电话', 33.1, 35.8, 11.0, 3.2],
  ['form.bankName', '购买方开户银行', 15.1, 40.6, 18.0, 3.2],
  ['form.bankAccount', '购买方银行账号', 33.1, 40.6, 11.0, 3.2]
];

// These millimeter boxes are runtime candidates measured from the official sample pages.
// Formal release still requires the separate human annotation/review evidence bundle.
const TOLL_REQUIRED_FIELDS_MM = millimeterFields([
  ['form.taxNumber', 31.710, 30.591, 60.900, 3.168],
  ['seller.companyName', 123.480, 25.740, 73.500, 3.168],
  ['seller.taxNumber', 134.400, 30.591, 60.900, 3.168],
  ['items.0.name', 7.980, 53.262, 42.000, 3.762],
  ['items.0.taxRate', 161.070, 53.262, 12.180, 3.762, 'center'],
  ['items.0.taxAmount', 184.800, 53.262, 18.900, 3.762, 'right', 'digit'],
  ['totals.amountWithTax', 129.780, 74.862, 28.980, 2.772, 'right', 'digit']
]);

const DIGITAL_VEHICLE_REQUIRED_FIELDS_MM = millimeterFields([
  ['form.taxNumber', 31.710, 32.445, 60.900, 3.360],
  ['seller.companyName', 123.480, 27.300, 73.500, 3.360],
  ['seller.taxNumber', 134.400, 32.445, 60.900, 3.360],
  ['items.0.taxRate', 161.070, 56.490, 12.180, 3.990, 'center'],
  ['totals.amountWithTax', 129.780, 79.380, 28.980, 2.940, 'right', 'digit']
]);

const MOTOR_VEHICLE_REQUIRED_FIELDS_MM = millimeterFields([
  ['form.taxNumber', 163.880, 44.450, 60.250, 8.890],
  ['seller.companyName', 48.200, 110.236, 120.500, 8.890],
  ['seller.taxNumber', 48.200, 120.904, 120.500, 8.890],
  ['items.0.taxRate', 48.200, 138.684, 48.200, 8.890, 'center'],
  ['totals.amountWithTax', 48.200, 104.000, 175.930, 5.000, 'right', 'digit']
]);

const USED_VEHICLE_REQUIRED_FIELDS_MM = millimeterFields([
  ['form.taxNumber', 163.880, 44.450, 60.250, 8.890],
  ['seller.companyName', 48.200, 110.236, 120.500, 8.890],
  ['seller.taxNumber', 48.200, 120.904, 120.500, 8.890],
  ['totals.amountWithTax', 48.200, 104.000, 175.930, 5.000, 'right', 'digit']
]);

const ROLL_REQUIRED_FIELDS_MM = millimeterFields([
  ['form.companyName', 7.600, 25.000, 60.800, 7.000],
  ['form.taxNumber', 7.600, 33.000, 60.800, 7.000],
  ['seller.companyName', 7.600, 42.000, 60.800, 7.000],
  ['seller.taxNumber', 7.600, 50.000, 60.800, 7.000],
  ['totals.amountWithTax', 42.000, 120.000, 25.000, 8.000, 'right', 'digit']
]);

const LEASE_REMARK_FIELD_MM = millimeterFields([
  ['form.remark', 18.060, 82.800, 178.000, 4.500]
])[0];

const DIGITAL_SCENARIO_FIELDS_MM = {
  construction: millimeterFields([
    ['form.scenarioFields.constructionLocation', 56.651, 46.395, 40.291, 4.395],
    ['form.scenarioFields.constructionProjectName', 101.581, 46.395, 35.407, 4.395],
    ['form.scenarioFields.constructionCrossRegionFlag', 43.709, 97.186, 34.186, 4.395]
  ]).map((item) => ({ ...item, coordinateReviewStatus: 'agent_reviewed_candidate' })),
  cargo_transport: millimeterFields([
    ['form.scenarioFields.transportVehicleType', 21.977, 66.663, 31.256, 4.395],
    ['form.scenarioFields.transportVehicleNumber', 57.384, 66.663, 28.081, 4.395],
    ['form.scenarioFields.departurePlace', 89.128, 66.663, 25.640, 4.395],
    ['form.scenarioFields.arrivalPlace', 118.430, 66.663, 25.640, 4.395],
    ['form.scenarioFields.cargoName', 147.733, 66.663, 50.058, 4.395]
  ]),
  real_estate_lease: millimeterFields([
    ['form.scenarioFields.propertyCertificateNo', 40.291, 45.907, 40.291, 4.395],
    ['form.scenarioFields.areaUnit', 84.244, 45.907, 23.198, 4.395],
    ['form.scenarioFields.area', 111.105, 45.907, 12.209, 4.395],
    ['form.scenarioFields.realEstateAddress', 37.849, 90.349, 56.163, 4.395],
    ['form.scenarioFields.leaseStartDate', 98.000, 90.349, 25.000, 4.395],
    ['form.scenarioFields.leaseEndDate', 126.000, 90.349, 25.000, 4.395],
    ['form.scenarioFields.crossCityFlag', 37.849, 96.453, 29.302, 4.395]
  ]),
  agricultural_purchase: [],
  vehicle: [],
  used_vehicle: []
};

const MOTOR_VEHICLE_FIELDS = [
  ['form.companyName', '购买方名称', 20, 25, 28, 5],
  ['form.special.vehicleModel', '车辆型号', 20, 39, 28, 5],
  ['form.special.vin', 'VIN', 68, 39, 25, 5],
  ['form.special.engineNumber', '发动机号', 20, 53, 28, 5],
  ['form.special.vehiclePlateNumber', '车牌号', 68, 53, 25, 5],
  ['items.0.unitPrice', '金额', 76, 73, 17, 5, 'right', 'digit'],
  ...MOTOR_VEHICLE_REQUIRED_FIELDS_MM
];

const USED_VEHICLE_FIELDS = [
  ['form.companyName', '买方名称', 20, 25, 28, 5],
  ['form.special.vehicleModel', '车辆型号', 20, 39, 28, 5],
  ['form.special.vin', 'VIN', 68, 39, 25, 5],
  ['form.special.vehiclePlateNumber', '车牌号', 68, 53, 25, 5],
  ...USED_VEHICLE_REQUIRED_FIELDS_MM
];

const TEMPLATES = {
  digital: {
    image: '/assets/invoice-samples/generated/digital-normal.png',
    backgroundStatus: 'generated_visual_only',
    backgroundReasons: ['GENERATED_VISUAL_NOT_OFFICIAL_EVIDENCE'],
    fields: BASE_FIELDS,
    multiLineItems: { startY: 53.8, stepY: 4.2, maxRows: 3 }
  },
  electronic: {
    image: '/assets/invoice-samples/generated/electronic-normal.png',
    backgroundStatus: 'generated_visual_only',
    backgroundReasons: ['GENERATED_VISUAL_NOT_OFFICIAL_EVIDENCE'],
    fields: BASE_FIELDS,
    multiLineItems: { startY: 53.8, stepY: 4.2, maxRows: 3 }
  },
  special: {
    image: '/assets/invoice-samples/generated/paper-special.png',
    backgroundStatus: 'generated_visual_only',
    backgroundReasons: ['GENERATED_VISUAL_NOT_OFFICIAL_EVIDENCE'],
    fields: [...BASE_FIELDS, ...SPECIAL_BUYER_FIELDS],
    multiLineItems: { startY: 53.8, stepY: 4.2, maxRows: 3 }
  },
  rail: {
    image: '/assets/invoice-samples/generated/rail.png',
    backgroundStatus: 'generated_visual_only',
    backgroundReasons: ['GENERATED_VISUAL_NOT_OFFICIAL_EVIDENCE'],
    fields: [
      ['form.special.passengerName', '旅客', 12, 61, 22, 5],
      ['form.special.idNumber', '证件', 12, 70, 34, 5],
      ['form.special.departureStation', '出发站', 10, 33, 24, 7, 'center'],
      ['form.special.arrivalStation', '到达站', 66, 33, 24, 7, 'center'],
      ['form.special.trainNumber', '车次', 39, 32, 22, 5, 'center'],
      ['form.special.departureTime', '时间', 39, 41, 22, 5, 'center'],
      ['form.special.seatClass', '席别', 55, 61, 18, 5],
      ['form.special.fare', '票价', 72, 75, 16, 5, 'right', 'digit']
    ]
  },
  air: {
    image: '/assets/invoice-samples/generated/air.png',
    backgroundStatus: 'generated_visual_only',
    backgroundReasons: ['GENERATED_VISUAL_NOT_OFFICIAL_EVIDENCE'],
    fields: [
      ['form.special.passengerName', '旅客', 13, 25, 24, 5],
      ['form.special.idNumber', '证件', 56, 25, 30, 5],
      ['form.special.departureAirport', '始发地', 9, 50, 25, 7, 'center'],
      ['form.special.arrivalAirport', '目的地', 66, 50, 25, 7, 'center'],
      ['form.special.flightNumber', '航班', 38, 45, 24, 5, 'center'],
      ['form.special.departureTime', '时间', 38, 55, 24, 5, 'center'],
      ['form.special.seatClass', '舱位', 40, 65, 20, 5, 'center'],
      ['form.special.fare', '金额', 76, 78, 15, 5, 'right', 'digit']
    ]
  },
  taxi: {
    image: '/assets/invoice-samples/generated/taxi-cn-32.png',
    backgroundStatus: 'generated_visual_only',
    backgroundReasons: ['GENERATED_VISUAL_NOT_OFFICIAL_EVIDENCE'],
    fields: [
      ['form.special.date', '日期', 62, 17, 20, 5],
      ['form.special.taxiNumber', '车辆编号', 48, 36, 28, 6],
      ['form.special.startMileage', '起始里程', 48, 47, 28, 6, '', 'digit'],
      ['form.special.endMileage', '结束里程', 48, 58, 28, 6, '', 'digit'],
      ['form.special.fare', '车费', 48, 69, 28, 6, '', 'digit']
    ]
  },
  vehicle: {
    image: '/assets/invoice-samples/generated/digital-vehicle.png',
    backgroundStatus: 'generated_visual_only',
    backgroundReasons: ['GENERATED_VISUAL_NOT_OFFICIAL_EVIDENCE'],
    fields: MOTOR_VEHICLE_FIELDS
  },
  toll: {
    image: '/assets/invoice-samples/generated/digital-toll-taxed.png',
    backgroundStatus: 'generated_visual_only',
    backgroundReasons: ['GENERATED_VISUAL_NOT_OFFICIAL_EVIDENCE'],
    fields: [
      ['transport.vehicleType', '车型', 12, 42, 25, 6, 'center'],
      ['transport.vehicleNumber', '车牌号', 64, 42, 25, 6, 'center'],
      ['form.special.passDateStart', '通行日期起', 18, 66, 25, 5],
      ['form.special.passDateEnd', '通行日期止', 45, 66, 25, 5],
      ['form.companyName', '购买方', 18, 75, 35, 5],
      ...millimeterFields([
        ['items.0.amount', 136.500, 53.262, 20.160, 3.762, 'right', 'digit']
      ]),
      ...TOLL_REQUIRED_FIELDS_MM
    ]
  },
  roll: {
    image: '/assets/invoice-samples/generated/roll-76mm.png',
    backgroundStatus: 'generated_visual_only',
    backgroundReasons: ['GENERATED_VISUAL_NOT_OFFICIAL_EVIDENCE'],
    fields: [
      ['items.0.name', '项目', 16, 36, 36, 5],
      ['items.0.quantity', '数量', 53, 36, 13, 5, 'center', 'digit'],
      ['items.0.unitPrice', '单价', 67, 36, 16, 5, 'right', 'digit'],
      ['items.0.amount', '金额', 67, 48, 16, 5, 'right', 'digit'],
      ['items.0.taxAmount', '税额', 67, 60, 16, 5, 'right', 'digit'],
      ...ROLL_REQUIRED_FIELDS_MM,
      ['form.drawer', '开票人', 42, 82, 25, 5]
    ],
    multiLineItems: { startY: 36, stepY: 9, maxRows: 3, fields: ['name', 'quantity', 'unitPrice'] }
  }
};

// 变体只覆盖确有独立合同语义的部分。正式底图和坐标仍须由外部证据提供，
// 不在这里用推测值补齐。
const TEMPLATE_VARIANTS = {
  digital: {
    '数电票（专用）::normal': {
      image: '/assets/invoice-samples/generated/digital-special.png'
    },
    '数电票（普通）::normal': {
      image: '/assets/invoice-samples/generated/digital-normal.png'
    },
    '增值税电子专用发票::normal': {
      image: '/assets/invoice-samples/generated/electronic-special.png'
    },
    '数电票（普通）::construction': {
      image: '/assets/invoice-samples/generated/digital-construction.png',
      fields: [...BASE_FIELDS, ...DIGITAL_SCENARIO_FIELDS_MM.construction]
    },
    '数电票（普通）::cargo_transport': {
      image: '/assets/invoice-samples/generated/digital-cargo-transport.png',
      fields: [...BASE_FIELDS, ...DIGITAL_SCENARIO_FIELDS_MM.cargo_transport],
      fieldAliases: {
        'form.scenarioFields.noVehicleCarrierFlag': 'form.remark',
        'form.scenarioFields.actualCarrierName': 'form.remark',
        'form.scenarioFields.waybillNo': 'form.remark'
      },
      remarkMetadata: {
        scenarioLabel: '货物运输服务',
        fields: [
          { fieldPath: 'form.scenarioFields.noVehicleCarrierFlag', label: '无运输工具承运标志' },
          { fieldPath: 'form.scenarioFields.actualCarrierName', label: '实际承运人' },
          { fieldPath: 'form.scenarioFields.waybillNo', label: '运单号' }
        ]
      }
    },
    '数电票（普通）::real_estate_lease': {
      image: '/assets/invoice-samples/generated/digital-real-estate-lease.png',
      fields: replaceTemplateFields(BASE_FIELDS, [
        LEASE_REMARK_FIELD_MM,
        ...DIGITAL_SCENARIO_FIELDS_MM.real_estate_lease
      ]),
      fieldAliases: {
        'form.scenarioFields.advanceRentAmount': 'form.remark',
        'form.scenarioFields.depositAmount': 'form.remark'
      },
      remarkMetadata: {
        scenarioLabel: '不动产经营租赁',
        fields: [
          { fieldPath: 'form.scenarioFields.advanceRentAmount', label: '预收租金' },
          { fieldPath: 'form.scenarioFields.depositAmount', label: '押金' }
        ]
      }
    },
    '数电票（普通）::tax_service': {
      image: '/assets/invoice-samples/generated/digital-normal.png',
      fieldAliases: {
        'form.scenarioFields.taxServiceType': 'form.remark',
        'form.scenarioFields.servicePeriod': 'form.remark',
        'form.scenarioFields.serviceMatter': 'form.remark'
      },
      remarkMetadata: {
        scenarioLabel: '涉税服务',
        fields: [
          { fieldPath: 'form.scenarioFields.taxServiceType', label: '服务类型' },
          { fieldPath: 'form.scenarioFields.servicePeriod', label: '服务期间' },
          { fieldPath: 'form.scenarioFields.serviceMatter', label: '服务事项' }
        ]
      }
    },
    '数电票（普通）::special': {
      image: '/assets/invoice-samples/generated/digital-normal.png',
      remarkMetadata: {
        scenarioLabel: '特殊业务',
        fields: []
      }
    },
    '数电票（普通）::agricultural_purchase': {
      image: '/assets/invoice-samples/generated/digital-agricultural-purchase.png',
      fields: BASE_FIELDS.filter(([fieldPath]) => ![
        'seller.addressPhone',
        'seller.bankAccount'
      ].includes(fieldPath)),
      partyRoleMode: 'reverse_purchase',
      fieldAliases: {
        'seller.companyName': 'form.companyName',
        'seller.taxNumber': 'form.taxNumber',
        'form.scenarioFields.agriculturalSellerName': 'seller.companyName',
        'form.scenarioFields.agriculturalSellerIdNumber': 'seller.taxNumber',
        'form.scenarioFields.agriculturalProductName': 'items.0.name',
        'form.scenarioFields.agriculturalUnit': 'items.0.unit',
        'form.scenarioFields.agriculturalQuantity': 'items.0.quantity',
        'form.scenarioFields.agriculturalUnitPrice': 'items.0.unitPrice',
        'form.scenarioFields.agriculturalTotalAmount': 'items.0.amount'
      }
    },
    '数电票（普通）::refined_oil': { image: '/assets/invoice-samples/generated/digital-refined-oil.png' },
    '数电票（普通）::recycled_product_purchase': { image: '/assets/invoice-samples/generated/digital-recycled-product-purchase.png' },
    '数电票（普通）::passenger_transport': { image: '/assets/invoice-samples/generated/digital-passenger-transport.png' },
    '数电票（普通）::real_estate_sale': { image: '/assets/invoice-samples/generated/digital-real-estate-sale.png' },
    '数电票（普通）::photovoltaic_purchase': { image: '/assets/invoice-samples/generated/digital-photovoltaic-purchase.png' },
    '数电票（普通）::vehicle_vessel_tax': { image: '/assets/invoice-samples/generated/digital-vehicle-vessel-tax.png' },
    '数电票（普通）::self_produced_agricultural_sale': { image: '/assets/invoice-samples/generated/digital-self-produced-agricultural-sale.png' },
    '数电票（普通）::differential_taxation': { image: '/assets/invoice-samples/generated/digital-differential-taxation.png' },
    '数电票（普通）::vehicle': {
      image: '/assets/invoice-samples/generated/digital-vehicle.png',
      fields: BASE_FIELDS,
      fieldAliases: {
        'form.scenarioFields.vin': 'items.0.specification',
        'form.scenarioFields.vehicleModel': 'items.0.name',
        'form.scenarioFields.engineNumber': 'form.remark',
        'form.scenarioFields.buyerIdNumber': 'form.taxNumber'
      },
      remarkMetadata: {
        scenarioLabel: '机动车',
        fields: [
          { fieldPath: 'form.scenarioFields.engineNumber', label: '发动机号' }
        ]
      }
    },
    '数电票（普通）::used_vehicle': {
      image: '/assets/invoice-samples/generated/digital-used-vehicle.png',
      fields: BASE_FIELDS,
      fieldAliases: {
        'form.scenarioFields.vin': 'items.0.specification',
        'form.scenarioFields.vehicleModel': 'items.0.name',
        'form.scenarioFields.buyerIdNumber': 'form.taxNumber'
      }
    },
    '数电票（普通）::agency_invoice': { image: '/assets/invoice-samples/generated/digital-agency-invoice.png' },
    '数电票（普通）::toll': { image: '/assets/invoice-samples/generated/digital-toll.png' },
    '数电票（普通）::medical_service': { image: '/assets/invoice-samples/generated/digital-medical-service.png' },
    '数电票（普通）::tractor_harvester': { image: '/assets/invoice-samples/generated/digital-tractor-harvester.png' },
    '数电票（普通）::rare_earth': { image: '/assets/invoice-samples/generated/digital-rare-earth.png' }
  },
  special: {
    '增值税专用发票::normal': { image: '/assets/invoice-samples/generated/paper-special.png' },
    '增值税普通发票::normal': { image: '/assets/invoice-samples/generated/paper-normal.png' }
  },
  toll: {
    'digital-toll-taxed': { image: '/assets/invoice-samples/generated/digital-toll-taxed.png' },
    'digital-toll-non-taxed': {
      image: '/assets/invoice-samples/generated/digital-toll-non-taxed.png',
      fixedValues: { 'items.0.taxRate': '不征税' }
    }
  },
  vehicle: {
    'digital-vehicle': {
      image: '/assets/invoice-samples/generated/digital-vehicle.png',
      page: { width: 210, height: 105 },
      fields: replaceTemplateFields(BASE_FIELDS, DIGITAL_VEHICLE_REQUIRED_FIELDS_MM),
      fieldAliases: {
        'form.special.vehicleModel': 'items.0.name',
        'form.special.vin': 'items.0.specification',
        'form.special.engineNumber': 'form.remark'
      },
      remarkMetadata: {
        scenarioLabel: '机动车',
        fields: [
          { fieldPath: 'form.special.engineNumber', label: '发动机号' }
        ]
      },
      fixedValues: {
        'items.0.unit': '辆',
        'items.0.quantity': '1'
      },
      valueSources: {
        'items.0.amount': 'totals.amountWithoutTax'
      },
      projectionRules: [
        {
          targetPath: 'items.0.name',
          sourcePath: 'form.special.vehicleModel',
          acceptedCurrentValues: ['*机动车*机动车']
        },
        { targetPath: 'items.0.specification', sourcePath: 'form.special.vin' },
        { targetPath: 'items.0.unit', fixedValue: '辆' },
        { targetPath: 'items.0.quantity', fixedValue: '1' },
        { targetPath: 'items.0.amount', sourcePath: 'totals.amountWithoutTax' }
      ]
    },
    'motor-vehicle-uniform': {
      image: '/assets/invoice-samples/generated/motor-vehicle-uniform.png',
      page: { width: 241, height: 177.8 },
      fields: MOTOR_VEHICLE_FIELDS,
      fieldAliases: {
        'form.special.buyerIdNumber': 'form.taxNumber'
      },
      projectionRules: [{ targetPath: 'form.taxNumber', sourcePath: 'form.special.buyerIdNumber' }]
    },
    'used-vehicle-uniform': {
      image: '/assets/invoice-samples/generated/used-vehicle-uniform.png',
      page: { width: 241, height: 178 },
      fields: USED_VEHICLE_FIELDS,
      fieldAliases: {
        'form.special.buyerIdNumber': 'form.taxNumber'
      },
      projectionRules: [{ targetPath: 'form.taxNumber', sourcePath: 'form.special.buyerIdNumber' }]
    }
  }
};

const TEMPLATE_PAGE_MM = {
  digital: { width: 210, height: 105 },
  electronic: { width: 210, height: 105 },
  special: { width: 240, height: 140 },
  rail: { width: 210, height: 99 },
  air: { width: 210, height: 105 },
  taxi: { width: 127, height: 44 },
  vehicle: { width: 241, height: 177.8 },
  toll: { width: 210, height: 99 },
  roll: { width: 76, height: 177.8 }
};

function field(path, label, x, y, w, h, align, inputType) {
  return { fieldPath: path, label, x, y, w, h, align: align || '', inputType: inputType || 'text' };
}

function isEditableFieldPath(fieldPath = '') {
  if (['form.companyName', 'form.taxNumber', 'form.remark'].includes(fieldPath)) return true;
  if (/^(form\.special|form\.scenarioFields|transport)\./.test(fieldPath)) return true;
  return /^items\.\d+\.(name|specification|unit|quantity|unitPrice)$/.test(fieldPath);
}

function readValue(preview, fieldPath) {
  const parts = fieldPath.split('.');
  if (parts[0] === 'form') {
    if (parts[1] === 'special') return preview.special && preview.special[parts[2]] || '';
    if (parts[1] === 'scenarioFields') return preview.scenarioFields && preview.scenarioFields[parts[2]] || '';
    if (parts[1] === 'invoiceName') return preview.invoiceType || '';
    if (parts[1] === 'invoiceNumber') return preview.isFormal === true ? (preview.formalInvoiceNumber || '') : '不可用';
    if (parts[1] === 'invoiceDate') return preview.invoiceDate || (preview.createdAt ? String(preview.createdAt).slice(0, 10) : '');
    if (parts[1] === 'companyName') return preview.buyer && preview.buyer.companyName || '';
    if (parts[1] === 'taxNumber') return preview.buyer && preview.buyer.taxNumber || '';
    if (parts[1] === 'address') return preview.buyer && preview.buyer.address || '';
    if (parts[1] === 'phone') return preview.buyer && preview.buyer.phone || '';
    if (parts[1] === 'bankName') return preview.buyer && preview.buyer.bankName || '';
    if (parts[1] === 'bankAccount') return preview.buyer && preview.buyer.bankAccount || '';
    if (parts[1] === 'remark') return preview.remark || preview.buyer && preview.buyer.remark || '';
    if (parts[1] === 'drawer') return preview.drawer || preview.seller && preview.seller.drawer || '';
    return preview[parts[1]] || '';
  }
  if (parts[0] === 'seller') {
    const seller = preview.seller || {};
    if (parts[1] === 'addressPhone') return [seller.address, seller.phone].filter(Boolean).join(' ');
    if (parts[1] === 'bankAccount') return [seller.bankName, seller.bankAccount].filter(Boolean).join(' ');
    return seller[parts[1]] || '';
  }
  if (parts[0] === 'items') {
    const item = (preview.items || [])[Number(parts[1])] || {};
    return item[parts[2]] || '';
  }
  if (parts[0] === 'totals') {
    const aliases = {
      amountWithoutTax: 'totalWithoutTax',
      taxAmount: 'totalTax',
      amountWithTax: 'totalAmount',
      uppercaseAmount: 'totalUppercase'
    };
    return preview[aliases[parts[1]] || parts[1]] || '';
  }
  if (parts[0] === 'transport') {
    return preview.transport && preview.transport[parts[1]] || '';
  }
  return '';
}

function hasValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function sameProjectionValue(left, right) {
  const leftText = String(left).trim();
  const rightText = String(right).trim();
  const leftPercent = leftText.match(/^(-?\d+(?:\.\d+)?)%$/);
  const rightPercent = rightText.match(/^(-?\d+(?:\.\d+)?)%$/);
  if (leftPercent && rightPercent) return Number(leftPercent[1]) === Number(rightPercent[1]);
  const leftNumber = Number(leftText);
  const rightNumber = Number(rightText);
  return Number.isFinite(leftNumber) && Number.isFinite(rightNumber)
    ? leftNumber === rightNumber
    : leftText === rightText;
}

function buildProjectionIssues(preview, rules = []) {
  return rules.flatMap((rule) => {
    const current = readValue(preview, rule.targetPath);
    const projected = Object.prototype.hasOwnProperty.call(rule, 'fixedValue')
      ? rule.fixedValue
      : readValue(preview, rule.sourcePath);
    if (!hasValue(current) || !hasValue(projected)) return [];
    const accepted = [...(rule.acceptedCurrentValues || []), projected];
    if (accepted.some((value) => sameProjectionValue(current, value))) return [];
    return [{
      code: 'SAMPLE_FIELD_PROJECTION_CONFLICT',
      targetPath: rule.targetPath,
      sourcePath: rule.sourcePath || '',
      currentValue: String(current),
      projectedValue: String(projected),
      blocking: true
    }];
  });
}

function buildVariantRemark(preview, metadata) {
  const base = String(preview.remark || preview.buyer && preview.buyer.remark || '').trim();
  if (!metadata || !metadata.scenarioLabel) return base;
  const parts = [`业务场景：${metadata.scenarioLabel}`];
  (metadata.fields || []).forEach(({ fieldPath, label }) => {
    const value = String(readValue(preview, fieldPath) || '').trim();
    if (value) parts.push(`${label}：${value}`);
  });
  if (base) parts.push(`补充备注：${base}`);
  return parts.join('；');
}

function normalizeTemplateField(input) {
  return Array.isArray(input) ? field(...input) : { ...input };
}

function roundMillimeter(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function canonicalMillimeterField(input, page) {
  const source = normalizeTemplateField(input);
  const millimeterSource = source.coordinateUnit === 'mm';
  const reviewStatus = String(source.coordinateReviewStatus || '').trim();
  const millimeters = {
    x: roundMillimeter(millimeterSource ? source.x : (Number(source.x) / 100) * page.width),
    y: roundMillimeter(millimeterSource ? source.y : (Number(source.y) / 100) * page.height),
    w: roundMillimeter(millimeterSource ? source.w : (Number(source.w) / 100) * page.width),
    h: roundMillimeter(millimeterSource ? source.h : (Number(source.h) / 100) * page.height)
  };
  const layoutPercent = {
    x: roundMillimeter((millimeters.x / page.width) * 100),
    y: roundMillimeter((millimeters.y / page.height) * 100),
    w: roundMillimeter((millimeters.w / page.width) * 100),
    h: roundMillimeter((millimeters.h / page.height) * 100)
  };
  return {
    ...source,
    editable: isEditableFieldPath(source.fieldPath),
    coordinateUnit: 'mm',
    coordinateSource: millimeterSource
      ? (reviewStatus && reviewStatus !== 'human_approved' ? reviewStatus : 'millimeter_contract')
      : 'legacy_percent',
    ...millimeters,
    layoutPercent
  };
}

function applyGeneratedVisualCoordinate(input, { templateKey, variantKey, imagePath, page }) {
  const source = normalizeTemplateField(input);
  const coordinate = generatedVisualCoordinateFor({
    templateKey,
    variantKey,
    imagePath,
    fieldPath: source.fieldPath,
    page
  });
  if (!coordinate) {
    throw new Error(`generated visual coordinate missing: ${templateKey}::${variantKey}::${source.fieldPath}`);
  }
  return { ...source, ...coordinate };
}

function expandItemFields(template, preview = {}) {
  const itemCount = Math.max(1, Math.min((preview.items || []).length || 1, template.multiLineItems?.maxRows || 1));
  const baseFields = (template.fields || []).map(normalizeTemplateField);
  if (!template.multiLineItems || itemCount <= 1) return baseFields;
  const expanded = [];
  baseFields.forEach((item) => {
    const match = item.fieldPath.match(/^items\.0\.(.+)$/);
    if (!match) {
      expanded.push(item);
      return;
    }
    if (template.multiLineItems.fields && !template.multiLineItems.fields.includes(match[1])) {
      expanded.push(item);
      return;
    }
    for (let index = 0; index < itemCount; index += 1) {
      expanded.push({
        ...item,
        fieldPath: `items.${index}.${match[1]}`,
        y: template.multiLineItems.startY + (index * template.multiLineItems.stepY)
      });
    }
  });
  return expanded;
}

function getTemplateKey(preview = {}) {
  const configured = getTypeConfig(preview.invoiceType);
  if (configured) return configured.group;
  return TEMPLATES[preview.layoutTemplate] ? preview.layoutTemplate : 'digital';
}

function getSampleTemplateVariantKey(preview = {}) {
  const key = getTemplateKey(preview);
  const invoiceType = String(preview.invoiceType || getTemplateKey(preview)).trim();
  const businessScenario = String(preview.businessScenario || 'normal').trim() || 'normal';
  if (key === 'toll' && invoiceType === '数电票（通行费）') {
    const treatment = String(
      preview.businessData?.tollTaxTreatment
        || preview.special?.tollTaxTreatment
        || preview.scenarioFields?.tollTaxTreatment
        || ''
    ).trim();
    if (treatment === 'taxed') return 'digital-toll-taxed';
    if (treatment === 'non_taxed') return 'digital-toll-non-taxed';
    return 'digital-toll-unselected';
  }
  if (key === 'taxi') return 'taxi-cn-32';
  if (key === 'vehicle') {
    return {
      '数电票（机动车）': 'digital-vehicle',
      '机动车销售统一发票': 'motor-vehicle-uniform',
      '二手车销售统一发票': 'used-vehicle-uniform'
    }[invoiceType] || `${invoiceType}::${businessScenario}`;
  }
  return `${invoiceType}::${businessScenario}`;
}

function normalizeRegionKey(preview = {}) {
  const value = String(
    preview.regionKey
      || preview.seller?.regionKey
      || preview.seller?.taxRegion
      || preview.seller?.address
      || ''
  ).trim();
  if (/^CN-32$/i.test(value) || /^32\d{4}$/.test(value) || /江苏/.test(value)) return 'CN-32';
  return /^CN-\d{2}$/i.test(value) ? value.toUpperCase() : '';
}

function getSampleTemplateSelection(preview = {}) {
  const key = getTemplateKey(preview);
  const variantKey = getSampleTemplateVariantKey(preview);
  const regionKey = normalizeRegionKey(preview);
  if (key === 'toll' && variantKey === 'digital-toll-unselected') {
    return {
      variantKey,
      regionKey,
      available: false,
      selectionRequired: true,
      unavailableReason: 'TOLL_TAX_TREATMENT_REQUIRED'
    };
  }
  if (key === 'taxi' && regionKey !== 'CN-32') {
    return {
      variantKey,
      regionKey,
      available: false,
      selectionRequired: false,
      unavailableReason: 'SAMPLE_VARIANT_REGION_UNAVAILABLE'
    };
  }
  if (key === 'vehicle' && String(preview.invoiceType || '').trim() === '二手车销售统一发票') {
    const tradeMode = String(
      preview.special?.usedVehicleTradeMode
        || preview.businessData?.usedVehicleTradeMode
        || 'dealer_self_sale'
    ).trim();
    if (tradeMode !== 'dealer_self_sale') {
      return {
        variantKey,
        regionKey,
        usedVehicleTradeMode: tradeMode,
        available: false,
        selectionRequired: false,
        unavailableReason: 'USED_VEHICLE_TRADE_MODE_UNAVAILABLE'
      };
    }
    return {
      variantKey,
      regionKey,
      usedVehicleTradeMode: tradeMode,
      available: true,
      selectionRequired: false,
      unavailableReason: ''
    };
  }
  return { variantKey, regionKey, available: true, selectionRequired: false, unavailableReason: '' };
}

function getSampleTemplate(preview = {}) {
  const key = getTemplateKey(preview);
  const selection = getSampleTemplateSelection(preview);
  const { variantKey } = selection;
  const base = TEMPLATES[key] || TEMPLATES.digital;
  const override = TEMPLATE_VARIANTS[key] && TEMPLATE_VARIANTS[key][variantKey] || {};
  const template = { ...base, ...override, fields: override.fields || base.fields };
  const page = override.page || TEMPLATE_PAGE_MM[key] || TEMPLATE_PAGE_MM.digital;
  const remarkValue = buildVariantRemark(preview, template.remarkMetadata);
  const projectionIssues = buildProjectionIssues(preview, template.projectionRules);
  const available = selection.available && projectionIssues.length === 0;
  const aliasedValueSources = {};
  Object.entries(template.fieldAliases || {}).forEach(([sourcePath, targetPath]) => {
    if (targetPath !== 'form.remark' && !aliasedValueSources[targetPath]) {
      aliasedValueSources[targetPath] = sourcePath;
    }
  });
  return {
    key,
    variantKey,
    regionKey: selection.regionKey,
    available,
    selectionRequired: selection.selectionRequired,
    unavailableReason: selection.unavailableReason || (projectionIssues.length ? 'SAMPLE_FIELD_PROJECTION_CONFLICT' : ''),
    usedVehicleTradeMode: selection.usedVehicleTradeMode || '',
    partyRoleMode: template.partyRoleMode || 'standard_sale',
    projectionIssues,
    coordinateUnit: 'mm',
    page: { ...page, unit: 'mm' },
    imageUrl: template.image,
    imagePath: template.image,
    backgroundStatus: template.backgroundStatus || 'unverified',
    backgroundReasons: [...(template.backgroundReasons || [])],
    fieldAliases: { ...(template.fieldAliases || {}) },
    fixedValues: { ...(template.fixedValues || {}) },
    valueSources: { ...(template.valueSources || {}) },
    projectionRules: (template.projectionRules || []).map((rule) => ({
      ...rule,
      acceptedCurrentValues: [...(rule.acceptedCurrentValues || [])]
    })),
    remarkMetadata: template.remarkMetadata ? {
      scenarioLabel: template.remarkMetadata.scenarioLabel,
      fields: (template.remarkMetadata.fields || []).map((item) => ({ ...item }))
    } : null,
    fields: expandItemFields(template, preview)
      .map((item) => applyGeneratedVisualCoordinate(item, {
        templateKey: key,
        variantKey,
        imagePath: template.image,
        page
      }))
      .map((item) => canonicalMillimeterField(item, page)).map((item) => {
      return {
        ...item,
        value: item.fieldPath === 'form.remark'
          ? remarkValue
          : Object.prototype.hasOwnProperty.call(template.fixedValues || {}, item.fieldPath)
            ? template.fixedValues[item.fieldPath]
            : (() => {
              const projected = readValue(
                preview,
                template.valueSources?.[item.fieldPath] || aliasedValueSources[item.fieldPath] || ''
              );
              return hasValue(projected) ? projected : readValue(preview, item.fieldPath);
            })()
      };
    })
  };
}

function listSampleTemplateReport() {
  return Object.entries(TEMPLATES).map(([key, template]) => ({
    key,
    coordinateUnit: 'mm',
    page: { ...(TEMPLATE_PAGE_MM[key] || TEMPLATE_PAGE_MM.digital), unit: 'mm' },
    imagePath: template.image,
    backgroundStatus: template.backgroundStatus || 'unverified',
    backgroundReasons: [...(template.backgroundReasons || [])],
    multiLineItems: template.multiLineItems || null,
    fields: (template.fields || []).map((item) => {
      const page = TEMPLATE_PAGE_MM[key] || TEMPLATE_PAGE_MM.digital;
      return canonicalMillimeterField(applyGeneratedVisualCoordinate(item, {
        templateKey: key,
        variantKey: '',
        imagePath: template.image,
        page
      }), page);
    })
  }));
}

function listSampleTemplateIssues() {
  const known = new Set(Object.keys(TEMPLATES));
  const issues = [];
  getAllTypes().forEach((type) => {
    const key = getTypeTemplate(type.key);
    if (!known.has(key)) issues.push(`missing template: ${type.key} -> ${key}`);
  });
  Object.entries(TEMPLATES).forEach(([key, template]) => {
    (template.fields || []).forEach((args) => {
      const item = normalizeTemplateField(args);
      if (!/^(form\.(invoiceName|invoiceNumber|invoiceDate|companyName|taxNumber|address|phone|bankName|bankAccount|remark|drawer|special\.[A-Za-z0-9]+|scenarioFields\.[A-Za-z0-9]+)|seller\.[A-Za-z0-9]+|totals\.[A-Za-z0-9]+|items\.\d+\.[A-Za-z0-9]+|transport\.[A-Za-z0-9]+)$/.test(item.fieldPath)) {
        issues.push(`invalid fieldPath: ${key}.${item.fieldPath}`);
      }
    });
  });
  return issues;
}

module.exports = {
  OFFICIAL_BASIC_FIELD_PATHS,
  TEMPLATE_PAGE_MM,
  canonicalMillimeterField,
  getSampleTemplate,
  getSampleTemplateVariantKey,
  listSampleTemplateReport,
  listSampleTemplateIssues
};
