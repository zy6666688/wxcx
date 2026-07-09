'use strict';

const { identifyTypeByKeyword } = require('../utils/invoice-types-config');

function identifyInvoiceType(blocks) {
  if (!blocks || blocks.length === 0) return null;

  const headerBlocks = blocks.filter((block) => {
    const y = (block.pos?.left_top || block.corners?.[0] || { y: 0 }).y;
    return y < 200;
  });
  const allText = blocks.map((block) => block.text).join(' ');
  const headerText = headerBlocks.map((block) => block.text).join(' ');
  return identifyTypeByKeyword(headerText) || identifyTypeByKeyword(allText);
}

function getAreaByY(y) {
  if (y < 160) return 'header';
  if (y < 330) return 'buyer';
  if (y < 500) return 'seller';
  if (y < 760) return 'item';
  if (y < 890) return 'total';
  return 'footer';
}

const KEYWORD_FIELD_MAP = [
  { keywords: ['发票代码'], field: 'invoiceCode', type: 'raw' },
  { keywords: ['发票号码'], field: 'invoiceNumber', type: 'raw' },
  { keywords: ['开票日期', '开票日'], field: 'invoiceDate', type: 'date' },
  { keywords: ['增值税专用发票'], field: 'invoiceType', type: 'literal', value: '增值税专用发票' },
  { keywords: ['增值税电子专用发票', '电子专票'], field: 'invoiceType', type: 'literal', value: '增值税电子专用发票' },
  { keywords: ['电子发票（增值税专用发票）', '数电专用'], field: 'invoiceType', type: 'literal', value: '数电票（专用）' },
  {
    keywords: ['电子发票（普通发票）', '电子普通发票', '数电普票', '全电发票', '数电票'],
    field: 'invoiceType',
    type: 'literal',
    value: '数电票（普通）'
  },
  { keywords: ['增值税电子普通发票'], field: 'invoiceType', type: 'literal', value: '增值税电子普通发票' },
  { keywords: ['增值税普通发票（卷票）', '卷票', '卷式发票'], field: 'invoiceType', type: 'literal', value: '增值税普通发票（卷式）' },
  { keywords: ['通行费电子发票', '通行费'], field: 'invoiceType', type: 'literal', value: '数电票（通行费）' },
  { keywords: ['机动车'], field: 'invoiceType', type: 'literal', value: '数电票（机动车）' },
  { keywords: ['机动车销售统一发票', '机动车统一发票'], field: 'invoiceType', type: 'literal', value: '机动车销售统一发票' },
  { keywords: ['二手车销售统一发票', '二手车统一发票', '二手车发票'], field: 'invoiceType', type: 'literal', value: '二手车销售统一发票' },
  { keywords: ['火车票', '铁路旅客运输票', '铁路客票'], field: 'invoiceType', type: 'literal', value: '火车票' },
  { keywords: ['航空运输电子客票行程单', '行程单', '航空电子客票', '机票'], field: 'invoiceType', type: 'literal', value: '航空运输电子客票行程单' },
  { keywords: ['出租车发票', '出租汽车发票', '打车票'], field: 'invoiceType', type: 'literal', value: '出租车发票' },
  { keywords: ['购买方名称', '购货单位', '购方名称', '抬头', '受票方名称'], field: 'buyer.companyName', type: 'afterColon' },
  { keywords: ['购买方纳税人识别号', '购方税号', '统一社会信用代码', '税号', '纳税人识别号'], field: 'buyer.taxNumber', type: 'taxNumber' },
  { keywords: ['购买方地址、电话', '购方地址', '地址电话', '地址、电', '注册地址'], field: 'buyer.addressPhone', type: 'addressPhone' },
  { keywords: ['购买方开户行、账号', '购方开户行', '开户行账号', '开户银行'], field: 'buyer.bank', type: 'bank' },
  { keywords: ['销售方名称', '销货单位', '销方名称', '开票单位', '销方'], field: 'seller.companyName', type: 'afterColon' },
  { keywords: ['销售方纳税人识别号', '销方税号'], field: 'seller.taxNumber', type: 'taxNumber' },
  { keywords: ['销售方地址、电话', '销方地址'], field: 'seller.addressPhone', type: 'addressPhone' },
  { keywords: ['销售方开户行、账号', '销方开户行'], field: 'seller.bank', type: 'bank' },
  { keywords: ['车辆型号', '车型'], field: 'special.vehicleModel', type: 'afterColon' },
  { keywords: ['车架号', 'VIN', '车辆识别代号'], field: 'special.vin', type: 'afterColon' },
  { keywords: ['车牌号', '号牌', '牌照'], field: 'special.vehiclePlateNumber', type: 'afterColon' },
  { keywords: ['发动机号'], field: 'special.engineNumber', type: 'afterColon' },
  { keywords: ['车次'], field: 'special.trainNumber', type: 'afterColon' },
  { keywords: ['出发站', '始发站'], field: 'special.departureStation', type: 'afterColon' },
  { keywords: ['到达站', '终点站'], field: 'special.arrivalStation', type: 'afterColon' },
  { keywords: ['出发时间', '乘车时间', '开车时间'], field: 'special.departureTime', type: 'afterColon' },
  { keywords: ['座位号', '席位'], field: 'special.seatClass', type: 'afterColon' },
  { keywords: ['乘客姓名', '旅客姓名', '姓名'], field: 'special.passengerName', type: 'afterColon' },
  { keywords: ['航班号'], field: 'special.flightNumber', type: 'afterColon' },
  { keywords: ['出发机场', '始发机场', '出发地'], field: 'special.departureAirport', type: 'afterColon' },
  { keywords: ['到达机场', '目的地'], field: 'special.arrivalAirport', type: 'afterColon' },
  { keywords: ['出发时间', '航班日期', '乘机日期'], field: 'special.departureTime', type: 'afterColon' },
  { keywords: ['舱位', '座位等级'], field: 'special.seatClass', type: 'afterColon' },
  { keywords: ['车号', '出租车号', '车牌号'], field: 'special.taxiNumber', type: 'afterColon' },
  { keywords: ['日期', '时间'], field: 'special.date', type: 'date' },
  { keywords: ['货物或应税劳务', '应税劳务', '服务名称', '商品名称', '项目名称', '明细'], field: 'item.name', type: 'afterColon' },
  { keywords: ['规格型号', '规格'], field: 'item.specification', type: 'afterColon' },
  { keywords: ['单位'], field: 'item.unit', type: 'afterColon' },
  { keywords: ['数量'], field: 'item.quantity', type: 'afterColon' },
  { keywords: ['单价'], field: 'item.unitPrice', type: 'afterColon' },
  { keywords: ['金额'], field: 'item.amount', type: 'afterColon' },
  { keywords: ['税率'], field: 'item.taxRate', type: 'taxRate' },
  { keywords: ['税额'], field: 'item.taxAmount', type: 'afterColon' },
  { keywords: ['价税合计'], field: 'totalAmount', type: 'money' },
  { keywords: ['合计税额', '税额合计'], field: 'totalTax', type: 'money' },
  { keywords: ['不含税金额', '金额合计', '合计金额'], field: 'totalWithoutTax', type: 'money' },
  { keywords: ['运输工具种类', '运输工具'], field: 'transport.vehicleType', type: 'afterColon' },
  { keywords: ['运输工具牌号', '车牌号'], field: 'transport.vehicleNumber', type: 'afterColon' },
  { keywords: ['起运地', '起运地点'], field: 'transport.departure', type: 'afterColon' },
  { keywords: ['到达地', '到达地点'], field: 'transport.destination', type: 'afterColon' },
  { keywords: ['运输货物名称', '货物名称'], field: 'transport.cargoName', type: 'afterColon' }
];

function extractValue(text, strategy) {
  const raw = text.trim();
  switch (strategy.type || strategy) {
    case 'raw':
      return raw;
    case 'literal':
      return strategy.value;
    case 'afterColon': {
      const colonIdx = raw.indexOf('：');
      const spaceIdx = raw.indexOf(' ');
      const split = colonIdx !== -1 ? colonIdx : spaceIdx;
      return split !== -1 ? raw.slice(split + 1).trim() : raw;
    }
    case 'taxNumber': {
      const match = raw.match(/([0-9A-Z]{17}[0-9X]|[0-9A-Z]{18}|[0-9A-Z]{15})/i);
      return match ? match[1].toUpperCase() : raw;
    }
    case 'addressPhone': {
      const phoneMatch = raw.match(/(1[3-9]\d{9})/);
      const address = phoneMatch
        ? raw.replace(phoneMatch[0], '').replace(/[购买方地址、电话购方地址电话地址、电：\s]/g, '').trim()
        : raw.replace(/[购买方地址、电话购方地址电话地址、电：\s]/g, '').trim();
      return { address, phone: phoneMatch ? phoneMatch[1] : '' };
    }
    case 'bank': {
      const colonIdx = raw.indexOf('：');
      const rest = colonIdx !== -1 ? raw.slice(colonIdx + 1) : raw;
      const accountMatch = rest.match(/(\d{10,24})/);
      return {
        bankName: accountMatch ? rest.replace(accountMatch[0], '').trim() : rest,
        bankAccount: accountMatch ? accountMatch[1] : ''
      };
    }
    case 'taxRate': {
      const rateMatch = raw.match(/(0|1|3|5|6|9|13)(?:\.\d+)?%?/);
      if (!rateMatch) return raw;
      return rateMatch[0].includes('%') ? rateMatch[0] : `${rateMatch[0]}%`;
    }
    case 'money': {
      const moneyMatch = raw.match(/¥?\s*([\d,]+\.?\d*)/);
      return moneyMatch ? moneyMatch[1].replace(/,/g, '') : '';
    }
    case 'date': {
      const dateMatch = raw.match(/(\d{4})\D*(\d{1,2})\D*(\d{1,2})/);
      return dateMatch ? `${dateMatch[1]}年${dateMatch[2]}月${dateMatch[3]}日` : raw;
    }
    default:
      return raw;
  }
}

function applyField(result, field, value) {
  if (field.startsWith('buyer.') || field.startsWith('seller.')) {
    const prefix = field.split('.')[0];
    const subField = field.split('.')[1];
    const target = prefix === 'buyer' ? result.buyer : result.seller;
    if (subField === 'bank') {
      if (value.bankName) target.bankName = value.bankName;
      if (value.bankAccount) target.bankAccount = value.bankAccount;
    } else if (subField === 'addressPhone') {
      if (value.address) target.address = value.address;
      if (value.phone) target.phone = value.phone;
    } else {
      target[subField] = typeof value === 'object' ? JSON.stringify(value) : value;
    }
    return;
  }
  if (field.startsWith('special.')) {
    const subField = field.replace('special.', '');
    result.special = result.special || {};
    result.special[subField] = typeof value === 'object' ? JSON.stringify(value) : value;
    return;
  }
  if (field.startsWith('transport.')) {
    const subField = field.replace('transport.', '');
    result.transport = result.transport || {};
    result.transport[subField] = typeof value === 'object' ? JSON.stringify(value) : value;
    return;
  }
  result[field] = typeof value === 'object' ? JSON.stringify(value) : value;
}

function parseItemLine(text, x, currentItem) {
  if (!text) return currentItem;
  const item = Object.assign({}, currentItem || {});
  const cleanText = text.trim();
  if (cleanText.length < 2 && !/^\d+$/.test(cleanText)) return currentItem;
  const moneyMatch = cleanText.match(/([\d,]+(?:\.\d*)?)/);
  const moneyValue = moneyMatch ? moneyMatch[1].replace(/,/g, '') : '';
  const rateMatch = cleanText.match(/(0|1|3|5|6|9|13)(?:\.\d+)?%?/);
  const rateValue = rateMatch ? (rateMatch[0].includes('%') ? rateMatch[0] : `${rateMatch[0]}%`) : '';

  if (x < 200) {
    item.name = cleanText.replace(/[\d,]+\.?\d*/g, '').trim() || cleanText;
    if (moneyValue && !item.amount) item.amount = moneyValue;
    if (rateValue) item.taxRate = rateValue;
  } else if (x < 350) {
    item.specification = cleanText;
  } else if (x < 420) {
    item.unit = cleanText;
  } else if (x < 500) {
    const qty = parseFloat(moneyValue);
    if (qty > 0) item.quantity = String(qty);
  } else if (x < 620) {
    if (moneyValue) item.unitPrice = moneyValue;
  } else if (x < 720) {
    if (moneyValue) item.amount = moneyValue;
  } else if (x < 800) {
    if (rateValue) item.taxRate = rateValue;
  } else if (moneyValue) {
    item.taxAmount = moneyValue;
  }

  return item;
}

function blockPoint(block) {
  return block.pos?.left_top || block.corners?.[0] || { x: 0, y: 0 };
}

function parseInvoiceFields(blocks) {
  if (!blocks || blocks.length === 0) {
    return { success: false, error: '未识别到文字，请确保图片清晰' };
  }

  const sorted = [...blocks].sort((a, b) => blockPoint(a).y - blockPoint(b).y);
  const result = {
    invoiceType: '',
    invoiceCode: '',
    invoiceNumber: '',
    invoiceDate: '',
    buyer: { companyName: '', taxNumber: '', address: '', phone: '', bankName: '', bankAccount: '' },
    seller: { companyName: '', taxNumber: '', address: '', phone: '', bankName: '', bankAccount: '' },
    items: [],
    totalAmount: '',
    totalTax: '',
    totalWithoutTax: '',
    special: {},
    transport: {},
    confidence: 'low'
  };

  let currentArea = 'header';
  let currentItem = null;

  sorted.forEach((block) => {
    const text = block.text;
    if (!text || text.trim() === '') return;
    const point = blockPoint(block);
    const area = getAreaByY(point.y);

    if (area !== currentArea) {
      currentArea = area;
      if (area === 'item' && currentItem && (currentItem.name || currentItem.quantity)) {
        result.items.push(Object.assign({ id: `item-${Date.now()}-${result.items.length}` }, currentItem));
        currentItem = null;
      }
    }

    let matched = false;
    for (const mapping of KEYWORD_FIELD_MAP) {
      if (mapping.keywords.some((keyword) => text.includes(keyword))) {
        const value = mapping.type === 'literal'
          ? extractValue(text, mapping)
          : extractValue(text, mapping.type === 'literal' ? mapping : mapping.type);
        applyField(result, mapping.field, value);
        matched = true;
        break;
      }
    }

    if (area === 'item' && !matched) {
      const isLabel = KEYWORD_FIELD_MAP.some((mapping) => mapping.keywords.some((keyword) => text.includes(keyword)));
      if (!isLabel && (text.trim().length > 2 || /^\d+$/.test(text.trim()) || /^\d+(?:\.\d+)?%$/.test(text.trim()))) {
        currentItem = parseItemLine(text, point.x, currentItem);
      }
    }
  });

  if (currentItem && (currentItem.name || currentItem.quantity)) {
    result.items.push(Object.assign({ id: `item-${Date.now()}-${result.items.length}` }, currentItem));
  }
  if (!result.invoiceType) result.invoiceType = identifyInvoiceType(sorted) || '';

  const filledFields = [
    result.buyer.companyName,
    result.buyer.taxNumber,
    result.items.length > 0 ? result.items[0].name : '',
    result.totalAmount
  ].filter(Boolean).length;
  result.confidence = filledFields >= 4 ? 'high' : filledFields >= 2 ? 'medium' : 'low';
  result.success = result.confidence !== 'low';
  return result;
}

module.exports = {
  KEYWORD_FIELD_MAP,
  getAreaByY,
  identifyInvoiceType,
  parseInvoiceFields
};
