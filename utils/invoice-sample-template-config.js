'use strict';

const apiConfig = require('../config/api');
const { getAllTypes, getTypeTemplate } = require('./invoice-types-config');

const BASE_FIELDS = [
  ['form.companyName', '购买方', 8.3, 26.0, 36.2, 3.2],
  ['form.taxNumber', '税号', 15.1, 30.9, 29.0, 3.2],
  ['items.0.name', '项目', 3.8, 53.8, 20.0, 3.8],
  ['items.0.specification', '规格', 21.7, 53.8, 10.8, 3.8, 'center'],
  ['items.0.unit', '单位', 34.0, 53.8, 5.8, 3.8, 'center'],
  ['items.0.quantity', '数量', 42.4, 53.8, 6.8, 3.8, 'right', 'digit'],
  ['items.0.unitPrice', '单价', 52.0, 53.8, 9.6, 3.8, 'right', 'digit'],
  ['form.remark', '备注', 8.6, 84.8, 87.0, 5.2]
];

const TEMPLATES = {
  digital: {
    image: '/assets/invoice-sample-template.png',
    fields: BASE_FIELDS,
    multiLineItems: { startY: 53.8, stepY: 4.2, maxRows: 3 }
  },
  electronic: {
    image: '/assets/invoice-sample-template.png',
    fields: BASE_FIELDS,
    multiLineItems: { startY: 53.8, stepY: 4.2, maxRows: 3 }
  },
  special: {
    image: '/assets/invoice-sample-template.png',
    fields: BASE_FIELDS,
    multiLineItems: { startY: 53.8, stepY: 4.2, maxRows: 3 }
  },
  rail: {
    image: '/assets/invoice-samples/rail.png',
    fields: [
      ['form.special.passengerName', '旅客', 12, 61, 22, 5],
      ['form.special.idNumber', '证件', 12, 70, 34, 5],
      ['form.special.departureStation', '出发站', 10, 33, 24, 7, 'center'],
      ['form.special.arrivalStation', '到达站', 66, 33, 24, 7, 'center'],
      ['form.special.trainNumber', '车次', 39, 32, 22, 5, 'center'],
      ['form.special.departureTime', '时间', 39, 41, 22, 5, 'center'],
      ['form.special.seatClass', '席别', 55, 61, 18, 5],
      ['items.0.unitPrice', '票价', 72, 75, 16, 5, 'right', 'digit']
    ]
  },
  air: {
    image: '/assets/invoice-samples/air.png',
    fields: [
      ['form.special.passengerName', '旅客', 13, 25, 24, 5],
      ['form.special.idNumber', '证件', 56, 25, 30, 5],
      ['form.special.departureAirport', '始发地', 9, 50, 25, 7, 'center'],
      ['form.special.arrivalAirport', '目的地', 66, 50, 25, 7, 'center'],
      ['form.special.flightNumber', '航班', 38, 45, 24, 5, 'center'],
      ['form.special.departureTime', '时间', 38, 55, 24, 5, 'center'],
      ['form.special.seatClass', '舱位', 40, 65, 20, 5, 'center'],
      ['items.0.unitPrice', '金额', 76, 78, 15, 5, 'right', 'digit']
    ]
  },
  taxi: {
    image: '/assets/invoice-samples/taxi.png',
    fields: [
      ['form.special.date', '日期', 62, 17, 20, 5],
      ['form.special.taxiNumber', '车辆编号', 48, 36, 28, 6],
      ['form.special.startMileage', '起始里程', 48, 47, 28, 6, '', 'digit'],
      ['form.special.endMileage', '结束里程', 48, 58, 28, 6, '', 'digit'],
      ['form.special.fare', '车费', 48, 69, 28, 6, '', 'digit']
    ]
  },
  vehicle: {
    image: '/assets/invoice-samples/vehicle.png',
    fields: [
      ['form.companyName', '购买方', 20, 25, 28, 5],
      ['form.special.buyerIdNumber', '证件/税号', 68, 25, 25, 5],
      ['form.special.vehicleModel', '车辆型号', 20, 39, 28, 5],
      ['form.special.vin', 'VIN', 68, 39, 25, 5],
      ['form.special.engineNumber', '发动机号', 20, 53, 28, 5],
      ['form.special.vehiclePlateNumber', '车牌号', 68, 53, 25, 5],
      ['items.0.unitPrice', '金额', 76, 73, 17, 5, 'right', 'digit']
    ]
  },
  toll: {
    image: '/assets/invoice-samples/toll.png',
    fields: [
      ['form.special.tollEntry', '入口', 12, 42, 25, 6, 'center'],
      ['form.special.tollExit', '出口', 64, 42, 25, 6, 'center'],
      ['form.special.passDate', '日期', 18, 66, 25, 5],
      ['transport.vehicleNumber', '车辆', 58, 66, 25, 5],
      ['form.companyName', '购买方', 18, 75, 35, 5],
      ['items.0.unitPrice', '金额', 70, 75, 16, 5, 'right', 'digit']
    ]
  },
  roll: {
    image: '/assets/invoice-samples/roll.png',
    fields: [
      ['items.0.name', '项目', 16, 36, 36, 5],
      ['items.0.quantity', '数量', 53, 36, 13, 5, 'center', 'digit'],
      ['items.0.unitPrice', '单价', 67, 36, 16, 5, 'right', 'digit'],
      ['items.0.amount', '金额', 67, 48, 16, 5, 'right', 'digit'],
      ['items.0.taxAmount', '税额', 67, 60, 16, 5, 'right', 'digit'],
      ['form.drawer', '开票人', 42, 82, 25, 5]
    ],
    multiLineItems: { startY: 36, stepY: 9, maxRows: 3, fields: ['name', 'quantity', 'unitPrice'] }
  }
};

function field(path, label, x, y, w, h, align, inputType) {
  return { fieldPath: path, label, x, y, w, h, align: align || '', inputType: inputType || 'text' };
}

function readValue(preview, fieldPath) {
  const parts = fieldPath.split('.');
  if (parts[0] === 'form') {
    if (parts[1] === 'special') return preview.special && preview.special[parts[2]] || '';
    if (parts[1] === 'scenarioFields') return preview.scenarioFields && preview.scenarioFields[parts[2]] || '';
    if (parts[1] === 'companyName') return preview.buyer && preview.buyer.companyName || '';
    if (parts[1] === 'taxNumber') return preview.buyer && preview.buyer.taxNumber || '';
    if (parts[1] === 'remark') return preview.buyer && preview.buyer.remark || '';
    return preview[parts[1]] || '';
  }
  if (parts[0] === 'items') {
    const item = (preview.items || [])[Number(parts[1])] || {};
    return item[parts[2]] || '';
  }
  if (parts[0] === 'transport') {
    return preview.transport && preview.transport[parts[1]] || '';
  }
  return '';
}

function normalizeTemplateField(input) {
  return Array.isArray(input) ? field(...input) : { ...input };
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
  return preview.layoutTemplate || getTypeTemplate(preview.invoiceType) || 'digital';
}

function getSampleTemplate(preview = {}) {
  const key = getTemplateKey(preview);
  const template = TEMPLATES[key] || TEMPLATES.digital;
  return {
    key,
    imageUrl: `${apiConfig.baseUrl}${template.image}`,
    imagePath: template.image,
    fields: expandItemFields(template, preview).map((item) => {
      return { ...item, value: readValue(preview, item.fieldPath) };
    })
  };
}

function listSampleTemplateReport() {
  return Object.entries(TEMPLATES).map(([key, template]) => ({
    key,
    imagePath: template.image,
    multiLineItems: template.multiLineItems || null,
    fields: (template.fields || []).map(normalizeTemplateField)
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
      if (!/^(form\.(companyName|taxNumber|remark|drawer|special\.[A-Za-z0-9]+|scenarioFields\.[A-Za-z0-9]+)|items\.\d+\.[A-Za-z0-9]+|transport\.[A-Za-z0-9]+)$/.test(item.fieldPath)) {
        issues.push(`invalid fieldPath: ${key}.${item.fieldPath}`);
      }
    });
  });
  return issues;
}

module.exports = {
  getSampleTemplate,
  listSampleTemplateReport,
  listSampleTemplateIssues
};
