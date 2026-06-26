'use strict';

const taxStandardSources = {
  sat_digital_invoice_2024_11: {
    id: 'sat_digital_invoice_2024_11',
    keywords: '\u5168\u9762\u6570\u5b57\u5316\u7535\u5b50\u53d1\u7968 \u6570\u7535\u7968 \u7279\u5b9a\u4e1a\u52a1 \u5f00\u7968\u4fe1\u606f',
    title: '国家税务总局关于推广应用全面数字化电子发票的公告及解读',
    issuer: '国家税务总局',
    sourceType: 'policy',
    url: 'https://fgk.chinatax.gov.cn/zcfgk/c100015/c5236070/content.html',
    effectiveDate: '2024-12-01'
  },
  sat_discount_2010_56: {
    id: 'sat_discount_2010_56',
    keywords: '\u6298\u6263\u989d \u62b5\u51cf \u589e\u503c\u7a0e \u5e94\u7a0e\u9500\u552e\u989d \u540c\u7968\u91d1\u989d\u680f',
    title: '国家税务总局关于折扣额抵减增值税应税销售额问题通知',
    issuer: '国家税务总局',
    sourceType: 'policy',
    documentNo: '国税函〔2010〕56号',
    url: 'https://guangdong.chinatax.gov.cn/gdsw/zjfg/2011-02/23/content_25f6505d09764e69bba8e11ba85b7adf.shtml',
    effectiveDate: '2010-02-08'
  },
  sat_red_letter_digital_invoice_2024: {
    id: 'sat_red_letter_digital_invoice_2024',
    keywords: '\u7ea2\u5b57\u6570\u7535\u7968 \u7ea2\u5b57\u4fe1\u606f\u786e\u8ba4\u5355 \u5168\u989d\u7ea2\u51b2 \u90e8\u5206\u7ea2\u51b2',
    title: '红字数电发票开具规则',
    issuer: '国家税务总局',
    sourceType: 'operation',
    url: 'https://guangdong.chinatax.gov.cn/gdsw/zssw_rdwd/2024-12/18/content_ccde4e21fb844df5acf7f8ef549124cd.shtml',
    effectiveDate: '2024-12-01'
  },
  tax_bureau_invoice_void_rule: {
    id: 'tax_bureau_invoice_void_rule',
    keywords: '\u7535\u5b50\u53d1\u7968 \u6570\u7535\u7968 \u4e0d\u80fd\u4f5c\u5e9f \u7ea2\u5b57\u53d1\u7968\u6d41\u7a0b',
    title: '电子发票、机动车发票和成品油专用发票不能作废，只能开具红字发票',
    issuer: '税务机关公开问答',
    sourceType: 'operation',
    url: 'https://tianjin.chinatax.gov.cn/nsrxt/11200000000/0500/050001/20250916144905808.shtml',
    effectiveDate: '2025-09-16'
  },
  sat_agricultural_purchase_2024: {
    id: 'sat_agricultural_purchase_2024',
    keywords: '\u519c\u4ea7\u54c1\u6536\u8d2d\u53d1\u7968 \u6536\u8d2d\u53d1\u7968\u767b\u8bb0 \u81ea\u4ea7\u519c\u4ea7\u54c1 \u9010\u7b14\u5f00\u5177 \u539f\u59cb\u51ed\u8bc1',
    title: '农产品收购发票登记归类、自产业务和逐笔开具要求',
    issuer: '国家税务总局广东省税务局',
    sourceType: 'training',
    url: 'https://guangdong.chinatax.gov.cn/gdsw/zssw_nsrwkt_sphg_zbsp/2024-05/08/ef4396149d0c4a16923a10bca1fee1d5/files/9334937a133145f583ff9ae1d9bb212f.pdf',
    effectiveDate: '2024-05-08'
  },
  sat_red_letter_digital_invoice_2025: {
    id: 'sat_red_letter_digital_invoice_2025',
    keywords: '\u6570\u7535\u7968 \u7ea2\u51b2\u9650\u5236 \u90e8\u5206\u7ea2\u51b2 \u8d2d\u4e70\u65b9\u7528\u9014\u786e\u8ba4 \u5165\u8d26\u786e\u8ba4',
    title: '数电票红冲限制和部分红冲条件',
    issuer: '国家税务总局广东省税务局',
    sourceType: 'operation',
    url: 'https://guangdong.chinatax.gov.cn/gdsw/fssw_nsrxt_kjxz/2025-10/09/content_fb2ec0506f59456ca3fe62a5462d2bb2.shtml',
    effectiveDate: '2025-10-09'
  }
};

const invoiceFieldCatalog = {
  'buyer.companyName': {
    key: 'buyer.companyName',
    label: '购买方名称',
    group: 'buyer',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '企业或个人抬头均需采集'
  },
  'buyer.taxNumber': {
    key: 'buyer.taxNumber',
    label: '购买方纳税人识别号',
    group: 'buyer',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '企业抬头'
  },
  'item.name': {
    key: 'item.name',
    label: '商品或服务名称',
    group: 'item',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '所有开票场景'
  },
  'item.amount': {
    key: 'item.amount',
    label: '金额',
    group: 'item',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '所有开票场景'
  },
  constructionLocation: {
    key: 'constructionLocation',
    label: '建筑服务发生地',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '建筑服务'
  },
  constructionProjectName: {
    key: 'constructionProjectName',
    label: '建筑项目名称',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '建筑服务'
  },
  constructionCrossRegionFlag: {
    key: 'constructionCrossRegionFlag',
    label: '是否跨区域涉税',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '建筑服务风险提示'
  },
  constructionPrepaidTaxInfo: {
    key: 'constructionPrepaidTaxInfo',
    label: '预缴税款/完税凭证信息',
    group: 'issuerConfirm',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '建筑服务会计确认'
  },
  constructionSimpleTaxBasis: {
    key: 'constructionSimpleTaxBasis',
    label: '清包工/甲供/老项目简易计税依据',
    group: 'issuerConfirm',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '建筑服务会计确认'
  },
  constructionSubcontractDeduction: {
    key: 'constructionSubcontractDeduction',
    label: '分包扣除资料',
    group: 'issuerConfirm',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '建筑服务会计确认'
  },
  transportVehicleType: {
    key: 'transportVehicleType',
    label: '运输工具种类',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '货物运输服务'
  },
  transportVehicleNumber: {
    key: 'transportVehicleNumber',
    label: '运输工具牌号',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '货物运输服务'
  },
  departurePlace: {
    key: 'departurePlace',
    label: '起运地',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '货物运输服务'
  },
  arrivalPlace: {
    key: 'arrivalPlace',
    label: '到达地',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '货物运输服务'
  },
  cargoName: {
    key: 'cargoName',
    label: '运输货物名称',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '货物运输服务'
  },
  noVehicleCarrierFlag: {
    key: 'noVehicleCarrierFlag',
    label: '是否无运输工具承运',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '货物运输服务风险提示'
  },
  actualCarrierName: {
    key: 'actualCarrierName',
    label: '实际承运人',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '货物运输服务'
  },
  waybillNo: {
    key: 'waybillNo',
    label: '运单号',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '货物运输服务'
  },
  realEstateAddress: {
    key: 'realEstateAddress',
    label: '不动产地址',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '不动产经营租赁'
  },
  leaseStartDate: {
    key: 'leaseStartDate',
    label: '租赁期起',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '不动产经营租赁'
  },
  leaseEndDate: {
    key: 'leaseEndDate',
    label: '租赁期止',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '不动产经营租赁'
  },
  crossCityFlag: {
    key: 'crossCityFlag',
    label: '跨地（市）标志',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '不动产经营租赁'
  },
  propertyCertificateNo: {
    key: 'propertyCertificateNo',
    label: '不动产权证号',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '不动产经营租赁'
  },
  areaUnit: {
    key: 'areaUnit',
    label: '面积单位',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '不动产经营租赁'
  },
  area: {
    key: 'area',
    label: '面积/数量',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '不动产经营租赁'
  },
  advanceRentAmount: {
    key: 'advanceRentAmount',
    label: '预收租金金额',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '不动产经营租赁风险提示'
  },
  depositAmount: {
    key: 'depositAmount',
    label: '押金金额',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '不动产经营租赁风险提示'
  },
  leaseSimpleTaxBasis: {
    key: 'leaseSimpleTaxBasis',
    label: '简易计税适用条件',
    group: 'issuerConfirm',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '不动产经营租赁会计确认'
  },
  agriculturalSellerName: {
    key: 'agriculturalSellerName',
    label: '农产品销售方/农户姓名',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11', 'sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购'
  },
  agriculturalSellerIdNumber: {
    key: 'agriculturalSellerIdNumber',
    label: '农产品销售方证件号码',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11', 'sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购'
  },
  agriculturalProductName: {
    key: 'agriculturalProductName',
    label: '农产品名称',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11', 'sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购'
  },
  agriculturalSelfProducedFlag: {
    key: 'agriculturalSelfProducedFlag',
    label: '是否自产农产品',
    group: 'specialScenario',
    sourceIds: ['sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购'
  },
  agriculturalInvoiceRegistrationFlag: {
    key: 'agriculturalInvoiceRegistrationFlag',
    label: '收购方是否完成农产品发票登记',
    group: 'specialScenario',
    sourceIds: ['sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购'
  },
  agriculturalLocalIssueFlag: {
    key: 'agriculturalLocalIssueFlag',
    label: '是否本地开具',
    group: 'specialScenario',
    sourceIds: ['sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购'
  },
  agriculturalSellerPhone: {
    key: 'agriculturalSellerPhone',
    label: '农产品销售方联系方式',
    group: 'specialScenario',
    sourceIds: ['sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购'
  },
  agriculturalQuantity: {
    key: 'agriculturalQuantity',
    label: '农产品数量',
    group: 'specialScenario',
    sourceIds: ['sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购'
  },
  agriculturalUnit: {
    key: 'agriculturalUnit',
    label: '农产品单位',
    group: 'specialScenario',
    sourceIds: ['sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购'
  },
  agriculturalUnitPrice: {
    key: 'agriculturalUnitPrice',
    label: '农产品单价',
    group: 'specialScenario',
    sourceIds: ['sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购'
  },
  agriculturalTotalAmount: {
    key: 'agriculturalTotalAmount',
    label: '农产品总价',
    group: 'specialScenario',
    sourceIds: ['sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购'
  },
  agriculturalSummaryIssueFlag: {
    key: 'agriculturalSummaryIssueFlag',
    label: '是否汇总开具',
    group: 'specialScenario',
    sourceIds: ['sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购'
  },
  agriculturalPurchaseListEvidence: {
    key: 'agriculturalPurchaseListEvidence',
    label: '购货清单',
    group: 'evidence',
    sourceIds: ['sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购附件提醒'
  },
  agriculturalPaymentEvidence: {
    key: 'agriculturalPaymentEvidence',
    label: '付款凭证',
    group: 'evidence',
    sourceIds: ['sat_agricultural_purchase_2024'],
    requiredWhen: '农产品收购附件提醒'
  },
  taxServiceType: {
    key: 'taxServiceType',
    label: '涉税服务类型',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '涉税服务'
  },
  servicePeriod: {
    key: 'servicePeriod',
    label: '服务期间',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '涉税服务'
  },
  serviceMatter: {
    key: 'serviceMatter',
    label: '服务事项说明',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '涉税服务'
  },
  vin: {
    key: 'vin',
    label: '车辆识别代号/VIN',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '机动车发票'
  },
  vehicleModel: {
    key: 'vehicleModel',
    label: '车辆型号',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '机动车发票'
  },
  engineNumber: {
    key: 'engineNumber',
    label: '发动机号',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '机动车发票'
  },
  buyerIdNumber: {
    key: 'buyerIdNumber',
    label: '购买方证件号码',
    group: 'specialScenario',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '机动车/二手车发票'
  },
  vehicleCertificateNo: {
    key: 'vehicleCertificateNo',
    label: '合格证/登记证编号',
    group: 'evidence',
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiredWhen: '机动车/二手车发票附件提醒'
  },
  discountAmount: {
    key: 'discountAmount',
    label: '折扣金额',
    group: 'adjustment',
    sourceIds: ['sat_discount_2010_56'],
    requiredWhen: '发生商业折扣且需要抵减销售额'
  },
  redLetterReason: {
    key: 'redLetterReason',
    label: '红冲原因',
    group: 'lifecycle',
    sourceIds: ['sat_red_letter_digital_invoice_2024'],
    requiredWhen: '开具红字发票'
  },
  lifecycleMode: {
    key: 'lifecycleMode',
    label: '全额/部分处理',
    group: 'lifecycle',
    sourceIds: ['sat_red_letter_digital_invoice_2024'],
    requiredWhen: '红冲或作废处理'
  },
  sourceBlueInvoiceId: {
    key: 'sourceBlueInvoiceId',
    label: '蓝字发票记录 ID',
    group: 'lifecycle',
    sourceIds: ['sat_red_letter_digital_invoice_2024', 'sat_red_letter_digital_invoice_2025'],
    requiredWhen: '红冲、作废、重开'
  },
  blueInvoiceNumber: {
    key: 'blueInvoiceNumber',
    label: '蓝字发票号码',
    group: 'lifecycle',
    sourceIds: ['sat_red_letter_digital_invoice_2024', 'sat_red_letter_digital_invoice_2025'],
    requiredWhen: '红冲、作废、重开'
  },
  redConfirmationNo: {
    key: 'redConfirmationNo',
    label: '红字信息确认单编号',
    group: 'lifecycle',
    sourceIds: ['sat_red_letter_digital_invoice_2024', 'sat_red_letter_digital_invoice_2025'],
    requiredWhen: '红字发票'
  },
  buyerUsageConfirmed: {
    key: 'buyerUsageConfirmed',
    label: '购买方是否用途确认',
    group: 'lifecycle',
    sourceIds: ['sat_red_letter_digital_invoice_2024', 'sat_red_letter_digital_invoice_2025'],
    requiredWhen: '红字发票'
  },
  buyerBooked: {
    key: 'buyerBooked',
    label: '购买方是否入账确认',
    group: 'lifecycle',
    sourceIds: ['sat_red_letter_digital_invoice_2024', 'sat_red_letter_digital_invoice_2025'],
    requiredWhen: '红字发票'
  },
  redInvoiceNumber: {
    key: 'redInvoiceNumber',
    label: '红字发票号码',
    group: 'lifecycle',
    sourceIds: ['sat_red_letter_digital_invoice_2024', 'sat_red_letter_digital_invoice_2025'],
    requiredWhen: '红字发票开具后'
  },
  reissueRequestId: {
    key: 'reissueRequestId',
    label: '重开关联申请',
    group: 'lifecycle',
    sourceIds: ['sat_red_letter_digital_invoice_2024', 'sat_red_letter_digital_invoice_2025'],
    requiredWhen: '重开'
  },
  cancelConfirmationAllowed: {
    key: 'cancelConfirmationAllowed',
    label: '确认单是否可撤销',
    group: 'lifecycle',
    sourceIds: ['sat_red_letter_digital_invoice_2024', 'sat_red_letter_digital_invoice_2025'],
    requiredWhen: '红字确认单未开具红字发票前'
  }
};

const specialScenarioRegistry = {
  construction: {
    key: 'construction',
    label: '建筑服务',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'building_service',
    fieldKeys: ['constructionLocation', 'constructionProjectName', 'constructionCrossRegionFlag'],
    bossRequiredFields: ['constructionLocation', 'constructionProjectName', 'constructionCrossRegionFlag'],
    issuerConfirmFields: ['constructionPrepaidTaxInfo', 'constructionSimpleTaxBasis', 'constructionSubcontractDeduction'],
    requiredEvidence: ['施工合同', '项目资料', '结算单或工程确认单', '跨区域/预缴/分包资料如有请上传'],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  cargo_transport: {
    key: 'cargo_transport',
    label: '货物运输服务',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'cargo_transport',
    fieldKeys: [
      'transportVehicleType',
      'transportVehicleNumber',
      'departurePlace',
      'arrivalPlace',
      'cargoName',
      'noVehicleCarrierFlag',
      'actualCarrierName',
      'waybillNo'
    ],
    bossRequiredFields: [
      'transportVehicleType',
      'transportVehicleNumber',
      'departurePlace',
      'arrivalPlace',
      'cargoName',
      'noVehicleCarrierFlag',
      'actualCarrierName',
      'waybillNo'
    ],
    issuerConfirmFields: [],
    requiredEvidence: ['运单', '车辆或船舶资料', '起运到达信息', '货物明细'],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  real_estate_lease: {
    key: 'real_estate_lease',
    label: '不动产经营租赁服务',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'real_estate_lease',
    fieldKeys: [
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
    bossRequiredFields: [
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
    issuerConfirmFields: ['leaseSimpleTaxBasis'],
    requiredEvidence: ['租赁合同', '产权证或无证说明', '租期和面积资料', '预收租金/押金说明如有请上传'],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  agricultural_purchase: {
    key: 'agricultural_purchase',
    label: '农产品收购',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'agricultural_purchase',
    fieldKeys: [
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
    bossRequiredFields: [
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
    issuerConfirmFields: ['agriculturalPurchaseListEvidence', 'agriculturalPaymentEvidence'],
    requiredEvidence: ['自产自销证明或收购说明', '购货清单', '付款凭证', '农户身份证/联系方式资料'],
    sourceIds: ['sat_digital_invoice_2024_11', 'sat_agricultural_purchase_2024'],
    requiresIssuerConfirmation: true
  },
  tax_service: {
    key: 'tax_service',
    label: '涉税服务',
    status: 'active',
    riskLevel: 'medium',
    businessTag: '',
    fieldKeys: ['taxServiceType', 'servicePeriod', 'serviceMatter'],
    bossRequiredFields: ['taxServiceType', 'servicePeriod', 'serviceMatter'],
    issuerConfirmFields: [],
    requiredEvidence: ['服务合同', '服务期间说明', '服务事项或成果资料'],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  vehicle: {
    key: 'vehicle',
    label: '机动车',
    status: 'active',
    riskLevel: 'high',
    businessTag: '',
    fieldKeys: ['vin', 'vehicleModel', 'engineNumber', 'buyerIdNumber', 'vehicleCertificateNo'],
    bossRequiredFields: ['vin', 'vehicleModel', 'engineNumber', 'buyerIdNumber'],
    issuerConfirmFields: ['vehicleCertificateNo'],
    requiredEvidence: ['车辆合格证或登记证', '购方证件资料', '车辆销售合同'],
    sourceIds: ['sat_digital_invoice_2024_11'],
    requiresIssuerConfirmation: true
  },
  refined_oil: {
    key: 'refined_oil',
    label: '成品油',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'refined_oil',
    fieldKeys: [],
    bossRequiredFields: [],
    issuerConfirmFields: [],
    requiredEvidence: [],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  recycled_product_purchase: {
    key: 'recycled_product_purchase',
    label: '报废产品收购',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'recycled_product_purchase',
    fieldKeys: [],
    bossRequiredFields: [],
    issuerConfirmFields: [],
    requiredEvidence: [],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  passenger_transport: {
    key: 'passenger_transport',
    label: '旅客运输服务',
    status: 'active',
    riskLevel: 'medium',
    businessTag: 'passenger_transport',
    fieldKeys: [],
    bossRequiredFields: [],
    issuerConfirmFields: [],
    requiredEvidence: [],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  real_estate_sale: {
    key: 'real_estate_sale',
    label: '不动产销售',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'real_estate_sale',
    fieldKeys: [],
    bossRequiredFields: [],
    issuerConfirmFields: [],
    requiredEvidence: [],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  photovoltaic_purchase: {
    key: 'photovoltaic_purchase',
    label: '光伏收购',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'photovoltaic_purchase',
    fieldKeys: [],
    bossRequiredFields: [],
    issuerConfirmFields: [],
    requiredEvidence: [],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  vehicle_vessel_tax: {
    key: 'vehicle_vessel_tax',
    label: '代收车船税',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'vehicle_vessel_tax',
    fieldKeys: [],
    bossRequiredFields: [],
    issuerConfirmFields: [],
    requiredEvidence: [],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  self_produced_agricultural_sale: {
    key: 'self_produced_agricultural_sale',
    label: '自产农产品销售',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'self_produced_agricultural_sale',
    fieldKeys: [],
    bossRequiredFields: [],
    issuerConfirmFields: [],
    requiredEvidence: [],
    sourceIds: ['sat_digital_invoice_2024_11', 'sat_agricultural_purchase_2024']
  },
  differential_taxation: {
    key: 'differential_taxation',
    label: '差额征税',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'differential_taxation',
    fieldKeys: [],
    bossRequiredFields: [],
    issuerConfirmFields: [],
    requiredEvidence: [],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  used_vehicle: {
    key: 'used_vehicle',
    label: '二手车',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'used_vehicle',
    fieldKeys: ['vin', 'vehicleModel', 'buyerIdNumber'],
    bossRequiredFields: ['vin', 'vehicleModel', 'buyerIdNumber'],
    issuerConfirmFields: ['vin', 'vehicleModel', 'buyerIdNumber', 'vehicleCertificateNo'],
    requiredEvidence: ['机动车登记证书', '二手车交易资料'],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  agency_invoice: {
    key: 'agency_invoice',
    label: '代开发票',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'agency_invoice',
    fieldKeys: [],
    bossRequiredFields: [],
    issuerConfirmFields: [],
    requiredEvidence: [],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  toll: {
    key: 'toll',
    label: '通行费',
    status: 'active',
    riskLevel: 'medium',
    businessTag: 'toll',
    fieldKeys: [],
    bossRequiredFields: [],
    issuerConfirmFields: [],
    requiredEvidence: [],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  medical_service: {
    key: 'medical_service',
    label: '医疗服务',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'medical_service',
    fieldKeys: [],
    bossRequiredFields: [],
    issuerConfirmFields: [],
    requiredEvidence: [],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  tractor_harvester: {
    key: 'tractor_harvester',
    label: '拖拉机和联合收割机',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'tractor_harvester',
    fieldKeys: [],
    bossRequiredFields: [],
    issuerConfirmFields: [],
    requiredEvidence: [],
    sourceIds: ['sat_digital_invoice_2024_11']
  },
  rare_earth: {
    key: 'rare_earth',
    label: '稀土',
    status: 'active',
    riskLevel: 'high',
    businessTag: 'rare_earth',
    fieldKeys: [],
    bossRequiredFields: [],
    issuerConfirmFields: [],
    requiredEvidence: [],
    sourceIds: ['sat_digital_invoice_2024_11']
  }
};

const invoiceAdjustmentDefinitions = {
  commercial_discount: {
    key: 'commercial_discount',
    label: '商业折扣',
    timing: 'before_preview',
    sourceIds: ['sat_discount_2010_56'],
    fieldKeys: ['discountAmount'],
    supportsLineAllocation: true,
    requireSameInvoiceAmountColumn: true,
    disallowRemarkOnly: true
  }
};

const invoiceLifecycleActionDefinitions = {
  red_letter: {
    key: 'red_letter',
    label: '红字发票',
    sourceIds: ['sat_red_letter_digital_invoice_2024', 'sat_red_letter_digital_invoice_2025'],
    fieldKeys: [
      'sourceBlueInvoiceId',
      'blueInvoiceNumber',
      'redConfirmationNo',
      'buyerUsageConfirmed',
      'buyerBooked',
      'redInvoiceNumber',
      'cancelConfirmationAllowed'
    ],
    reasons: ['invoice_error', 'sales_return', 'service_stop', 'sales_allowance'],
    modes: ['full', 'partial'],
    requiresBlueInvoiceLink: true,
    requiresConfirmationForm: true,
    requiresIssuedInvoice: true
  },
  void: {
    key: 'void',
    label: '作废',
    sourceIds: ['tax_bureau_invoice_void_rule'],
    fieldKeys: ['sourceBlueInvoiceId', 'blueInvoiceNumber'],
    modes: ['full'],
    requiresIssuedInvoice: true,
    forbiddenInvoiceTypePattern: '数电|电子|机动车|成品油'
  },
  reissue: {
    key: 'reissue',
    label: '重开',
    sourceIds: ['sat_red_letter_digital_invoice_2024', 'tax_bureau_invoice_void_rule'],
    fieldKeys: ['sourceBlueInvoiceId', 'blueInvoiceNumber', 'reissueRequestId'],
    modes: ['full'],
    requiresSourceLifecycleAction: true
  }
};

function getTaxStandardSnapshot() {
  return {
    sources: taxStandardSources,
    fieldCatalog: invoiceFieldCatalog,
    specialScenarios: specialScenarioRegistry,
    adjustments: invoiceAdjustmentDefinitions,
    lifecycleActions: invoiceLifecycleActionDefinitions
  };
}

function assertSourceIds(sourceIds, ownerKey) {
  (sourceIds || []).forEach((sourceId) => {
    if (!taxStandardSources[sourceId]) {
      throw new Error(`${ownerKey} 引用了不存在的税务标准来源：${sourceId}`);
    }
  });
}

function validateTaxStandardConfig() {
  Object.values(invoiceFieldCatalog).forEach((field) => assertSourceIds(field.sourceIds, field.key));
  Object.values(specialScenarioRegistry).forEach((scenario) => {
    assertSourceIds(scenario.sourceIds, scenario.key);
    if (!['active', 'reserved'].includes(scenario.status)) {
      throw new Error(`${scenario.key} 状态必须是 active 或 reserved`);
    }
    [...(scenario.fieldKeys || []), ...(scenario.bossRequiredFields || []), ...(scenario.issuerConfirmFields || [])].forEach((fieldKey) => {
      if (!invoiceFieldCatalog[fieldKey]) throw new Error(`${scenario.key} 引用了不存在的字段目录：${fieldKey}`);
    });
    if (!Array.isArray(scenario.requiredEvidence)) {
      throw new Error(`${scenario.key} requiredEvidence 必须是数组`);
    }
  });
  Object.values(invoiceAdjustmentDefinitions).forEach((definition) => {
    assertSourceIds(definition.sourceIds, definition.key);
    (definition.fieldKeys || []).forEach((fieldKey) => {
      if (!invoiceFieldCatalog[fieldKey]) throw new Error(`${definition.key} 引用了不存在的字段目录：${fieldKey}`);
    });
  });
  Object.values(invoiceLifecycleActionDefinitions).forEach((definition) => {
    assertSourceIds(definition.sourceIds, definition.key);
    (definition.fieldKeys || []).forEach((fieldKey) => {
      if (!invoiceFieldCatalog[fieldKey]) throw new Error(`${definition.key} 引用了不存在的字段目录：${fieldKey}`);
    });
  });
  return true;
}

module.exports = {
  invoiceAdjustmentDefinitions,
  invoiceFieldCatalog,
  invoiceLifecycleActionDefinitions,
  specialScenarioRegistry,
  taxStandardSources,
  assertSourceIds,
  getTaxStandardSnapshot,
  validateTaxStandardConfig
};
