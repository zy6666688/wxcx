/**
 * 发票 OCR 服务
 * 使用微信内置 VisionKit OCR，免费、不上传图片、自建字段解析
 *
 * 票据类型现已统一从 invoice-types-config.js 读取关键词
 */

'use strict';

const { INVOICE_TYPES, identifyTypeByKeyword } = require('../utils/invoice-types-config');

// ── VisionKit OCR ─────────────────────────────────────────────────────────────

let _session = null;

/**
 * 获取或创建 VisionKit 会话
 */
function getSession() {
  if (_session && _session._destroyed) {
    _session = null;
  }
  if (_session) return Promise.resolve(_session);

  return new Promise((resolve, reject) => {
    const session = wx.createVKSession({ mode: 'ocr', lang: 'zh_Hans' });

    session.on('init', () => resolve(session));
    session.on('error', (e) => {
      if (_session === session) _session = null;
      reject(new Error(`VisionKit 初始化失败: ${e.message}`));
    });

    session.start({});

    setTimeout(() => {
      if (_session === null) _session = session;
    }, 50);
  });
}

/**
 * 识别图片中的文字
 * @param {string} filePath - 微信临时文件路径
 * @returns {Promise<Array>} 文字块列表 [{text, pos}]
 */
function runOcr(filePath) {
  return new Promise((resolve, reject) => {
    getSession()
      .then((session) => {
        const listenTimer = setTimeout(() => {
          reject(new Error('OCR 识别超时，请重试'));
        }, 15000);

        session.on('detect', (result) => {
          clearTimeout(listenTimer);
          const blocks = (result.result || []).map((item) => ({
            text: (item.text || '').trim(),
            pos: item.pos || {},
            corners: item.corners || []
          }));
          resolve(blocks);
        });

        session.on('error', (e) => {
          clearTimeout(listenTimer);
          reject(new Error(`识别失败: ${e.message}`));
        });

        session.runOCRAction({ argument: { image: { path: filePath } } });
      })
      .catch(reject);
  });
}

// ── 票据类型识别 ────────────────────────────────────────────────────────────

/**
 * 从 OCR 识别的文字块中识别票据类型
 * @param {Array} blocks - 文字块列表
 * @returns {string|null} 识别的票据类型名称
 */
function identifyInvoiceType(blocks) {
  if (!blocks || blocks.length === 0) return null;

  // 优先在标题区域（Y < 160）的文字块中查找
  const headerBlocks = blocks.filter(b => {
    const y = (b.pos?.left_top || b.corners?.[0] || { y: 0 }).y;
    return y < 200;
  });

  // 合并所有文字用于关键词匹配
  const allText = blocks.map(b => b.text).join(' ');
  const headerText = headerBlocks.map(b => b.text).join(' ');

  // 先用标题区文字匹配（更精确）
  let type = identifyTypeByKeyword(headerText);
  if (type) return type;

  // 再用全文匹配
  return identifyTypeByKeyword(allText);
}

// ── 字段解析器 ─────────────────────────────────────────────────────────────

/**
 * 根据 Y 坐标确定字段所在区域
 */
function getAreaByY(y) {
  if (y < 160) return 'header';
  if (y < 330) return 'buyer';
  if (y < 500) return 'seller';
  if (y < 760) return 'item';
  if (y < 890) return 'total';
  return 'footer';
}

/**
 * 关键词 → 字段名 映射（覆盖所有票据类型）
 * 由 invoice-types-config.js 的 keywords 驱动
 */
const KEYWORD_FIELD_MAP = [
  // ── 票据基本信息 ────────────────────────────────────────────
  // 发票代码/号码（通用）
  { keywords: ['发票代码'], field: 'invoiceCode', type: 'raw' },
  { keywords: ['发票号码'], field: 'invoiceNumber', type: 'raw' },
  { keywords: ['开票日期', '开票日'], field: 'invoiceDate', type: 'date' },

  // ── 票据类型识别 ────────────────────────────────────────────
  // 专用发票类
  { keywords: ['增值税专用发票'], field: 'invoiceType', type: 'literal', value: '增值税专用发票' },
  { keywords: ['增值税电子专用发票', '电子专票'], field: 'invoiceType', type: 'literal', value: '增值税电子专用发票' },
  // 数电票专用
  { keywords: ['电子发票（增值税专用发票）', '数电专用'], field: 'invoiceType', type: 'literal', value: '数电票（专用）' },
  // 数电票普通
  {
    keywords: ['电子发票（普通发票）', '电子普通发票', '数电普票', '全电发票', '数电票'],
    field: 'invoiceType', type: 'literal', value: '数电票（普通）'
  },
  // 传统电子普通发票
  { keywords: ['增值税电子普通发票'], field: 'invoiceType', type: 'literal', value: '增值税电子普通发票' },
  // 卷式
  { keywords: ['增值税普通发票（卷票）', '卷票', '卷式发票'], field: 'invoiceType', type: 'literal', value: '增值税普通发票（卷式）' },
  // 数电票通行费
  { keywords: ['通行费电子发票', '通行费'], field: 'invoiceType', type: 'literal', value: '数电票（通行费）' },
  // 数电票机动车
  { keywords: ['机动车'], field: 'invoiceType', type: 'literal', value: '数电票（机动车）' },
  // 机动车
  { keywords: ['机动车销售统一发票', '机动车统一发票'], field: 'invoiceType', type: 'literal', value: '机动车销售统一发票' },
  // 二手车
  { keywords: ['二手车销售统一发票', '二手车统一发票', '二手车发票'], field: 'invoiceType', type: 'literal', value: '二手车销售统一发票' },
  // 火车票
  { keywords: ['火车票', '铁路旅客运输票', '铁路客票'], field: 'invoiceType', type: 'literal', value: '火车票' },
  // 机票/行程单
  { keywords: ['航空运输电子客票行程单', '行程单', '航空电子客票', '机票'], field: 'invoiceType', type: 'literal', value: '航空运输电子客票行程单' },
  // 出租车
  { keywords: ['出租车发票', '出租汽车发票', '打车票'], field: 'invoiceType', type: 'literal', value: '出租车发票' },

  // ── 购买方 ─────────────────────────────────────────────────
  { keywords: ['购买方名称', '购货单位', '购方名称', '抬头', '受票方名称'], field: 'buyer.companyName', type: 'afterColon' },
  { keywords: ['购买方纳税人识别号', '购方税号', '统一社会信用代码', '税号', '纳税人识别号'], field: 'buyer.taxNumber', type: 'taxNumber' },
  { keywords: ['购买方地址、电话', '购方地址', '地址电话', '地址、电', '注册地址'], field: 'buyer.addressPhone', type: 'addressPhone' },
  { keywords: ['购买方开户行、账号', '购方开户行', '开户行账号', '开户银行'], field: 'buyer.bank', type: 'bank' },

  // ── 销售方 ─────────────────────────────────────────────────
  { keywords: ['销售方名称', '销货单位', '销方名称', '开票单位', '销方'], field: 'seller.companyName', type: 'afterColon' },
  { keywords: ['销售方纳税人识别号', '销方税号'], field: 'seller.taxNumber', type: 'taxNumber' },
  { keywords: ['销售方地址、电话', '销方地址'], field: 'seller.addressPhone', type: 'addressPhone' },
  { keywords: ['销售方开户行、账号', '销方开户行'], field: 'seller.bank', type: 'bank' },

  // ── 机动车专项 ──────────────────────────────────────────────
  { keywords: ['车辆型号', '车型'], field: 'special.vehicleModel', type: 'afterColon' },
  { keywords: ['车架号', 'VIN', '车辆识别代号'], field: 'special.vin', type: 'afterColon' },
  { keywords: ['车牌号', '号牌', '牌照'], field: 'special.vehiclePlateNumber', type: 'afterColon' },
  { keywords: ['发动机号'], field: 'special.engineNumber', type: 'afterColon' },

  // ── 火车票专项 ─────────────────────────────────────────────
  { keywords: ['车次'], field: 'special.trainNumber', type: 'afterColon' },
  { keywords: ['出发站', '始发站'], field: 'special.departureStation', type: 'afterColon' },
  { keywords: ['到达站', '终点站'], field: 'special.arrivalStation', type: 'afterColon' },
  { keywords: ['出发时间', '乘车时间', '开车时间'], field: 'special.departureTime', type: 'afterColon' },
  { keywords: ['座位号', '席位'], field: 'special.seatClass', type: 'afterColon' },
  { keywords: ['乘客姓名', '旅客姓名', '姓名'], field: 'special.passengerName', type: 'afterColon' },

  // ── 航空行程单专项 ─────────────────────────────────────────
  { keywords: ['航班号'], field: 'special.flightNumber', type: 'afterColon' },
  { keywords: ['出发机场', '始发机场', '出发地'], field: 'special.departureAirport', type: 'afterColon' },
  { keywords: ['到达机场', '目的地'], field: 'special.arrivalAirport', type: 'afterColon' },
  { keywords: ['出发时间', '航班日期', '乘机日期'], field: 'special.departureTime', type: 'afterColon' },
  { keywords: ['舱位', '座位等级'], field: 'special.seatClass', type: 'afterColon' },

  // ── 出租车专项 ─────────────────────────────────────────────
  { keywords: ['车号', '出租车号', '车牌号'], field: 'special.taxiNumber', type: 'afterColon' },
  { keywords: ['日期', '时间'], field: 'special.date', type: 'date' },

  // ── 商品明细（通用）─────────────────────────────────────────
  { keywords: ['货物或应税劳务', '应税劳务', '服务名称', '商品名称', '项目名称', '明细'], field: 'item.name', type: 'afterColon' },
  { keywords: ['规格型号', '规格'], field: 'item.specification', type: 'afterColon' },
  { keywords: ['单位'], field: 'item.unit', type: 'afterColon' },
  { keywords: ['数量'], field: 'item.quantity', type: 'afterColon' },
  { keywords: ['单价'], field: 'item.unitPrice', type: 'afterColon' },
  { keywords: ['金额'], field: 'item.amount', type: 'afterColon' },
  { keywords: ['税率'], field: 'item.taxRate', type: 'taxRate' },
  { keywords: ['税额'], field: 'item.taxAmount', type: 'afterColon' },

  // ── 合计（通用）────────────────────────────────────────────
  { keywords: ['价税合计'], field: 'totalAmount', type: 'money' },
  { keywords: ['合计税额', '税额合计'], field: 'totalTax', type: 'money' },
  { keywords: ['不含税金额', '金额合计', '合计金额'], field: 'totalWithoutTax', type: 'money' },

  // ── 运输信息 ──────────────────────────────────────────────
  { keywords: ['运输工具种类', '运输工具'], field: 'transport.vehicleType', type: 'afterColon' },
  { keywords: ['运输工具牌号', '车牌号'], field: 'transport.vehicleNumber', type: 'afterColon' },
  { keywords: ['起运地', '起运地点'], field: 'transport.departure', type: 'afterColon' },
  { keywords: ['到达地', '到达地点'], field: 'transport.destination', type: 'afterColon' },
  { keywords: ['运输货物名称', '货物名称'], field: 'transport.cargoName', type: 'afterColon' },
];

/**
 * 从一行文字中提取值
 */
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
      const match = raw.match(/([0-9A-Z]{15}|[0-9A-Z]{17}[0-9X]|[0-9A-Z]{18})/i);
      return match ? match[1].toUpperCase() : raw;
    }

    case 'addressPhone': {
      const phoneMatch = raw.match(/(1[3-9]\d{9})/);
      const address = phoneMatch
        ? raw.replace(phoneMatch[0], '').replace(/[购买方地址、电话购方地址电话地址、电：\s]/g, '').trim()
        : raw.replace(/[购买方地址、电话购方地址电话地址、电：\s]/g, '').trim();
      return { address: address, phone: phoneMatch ? phoneMatch[1] : '' };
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
      if (rateMatch) {
        let rate = rateMatch[0];
        if (!rate.includes('%')) rate += '%';
        return rate;
      }
      return raw;
    }

    case 'money': {
      const moneyMatch = raw.match(/¥?\s*([\d,]+\.?\d*)/);
      return moneyMatch ? moneyMatch[1].replace(/,/g, '') : '';
    }

    case 'date': {
      const dateMatch = raw.match(/(\d{4})\D*(\d{1,2})\D*(\d{1,2})/);
      if (dateMatch) return `${dateMatch[1]}年${dateMatch[2]}月${dateMatch[3]}日`;
      return raw;
    }

    default:
      return raw;
  }
}

/**
 * 设置嵌套字段值
 */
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
  } else if (field.startsWith('special.')) {
    const subField = field.replace('special.', '');
    result.special = result.special || {};
    result.special[subField] = typeof value === 'object' ? JSON.stringify(value) : value;
  } else if (field.startsWith('transport.')) {
    const subField = field.replace('transport.', '');
    result.transport = result.transport || {};
    result.transport[subField] = typeof value === 'object' ? JSON.stringify(value) : value;
  } else {
    result[field] = typeof value === 'object' ? JSON.stringify(value) : value;
  }
}

/**
 * 解析商品明细行 — 结合 X 坐标位置判断字段类型
 */
function parseItemLine(text, x, currentItem) {
  if (!text || text.trim().length < 2) return currentItem;
  const item = Object.assign({}, currentItem || {});
  const cleanText = text.trim();

  const moneyMatch = cleanText.match(/([\d,]+\.?\d*)/);
  const moneyValue = moneyMatch ? moneyMatch[1].replace(/,/g, '') : '';
  const rateMatch = cleanText.match(/(0|1|3|5|6|9|13)(?:\.\d+)?%?/);
  const rateValue = rateMatch ? (rateMatch[0].includes('%') ? rateMatch[0] : rateMatch[0] + '%') : '';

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
  } else {
    if (moneyValue) item.taxAmount = moneyValue;
  }

  return item;
}

// ── 主解析函数 ─────────────────────────────────────────────────────────────────

/**
 * 解析发票文字块，提取结构化字段
 * @param {Array} blocks - VisionKit 返回的文字块 [{text, pos}]
 * @returns {Object} 结构化票据数据
 */
function parseInvoiceFields(blocks) {
  if (!blocks || blocks.length === 0) {
    return { success: false, error: '未识别到文字，请确保图片清晰' };
  }

  // 按 Y 坐标排序（从上到下）
  const sorted = [...blocks].sort((a, b) => {
    const ay = (a.pos.left_top || a.corners?.[0] || { y: 0 }).y;
    const by = (b.pos.left_top || b.corners?.[0] || { y: 0 }).y;
    return ay - by;
  });

  // 初始化解析结果（包含所有票据类型的字段结构）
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
    special: {},      // 特殊票据类型专属字段（机动车、火车票等）
    transport: {},    // 通行费/运输附加信息
    confidence: 'low'
  };

  let currentArea = 'header';
  let currentItem = null;

  for (let i = 0; i < sorted.length; i++) {
    const block = sorted[i];
    const text = block.text;
    if (!text || text.trim() === '') continue;

    const y = (block.pos.left_top || block.corners?.[0] || { y: 0 }).y;
    const x = (block.pos.left_top || block.corners?.[0] || { x: 0 }).x;
    const area = getAreaByY(y);

    if (area !== currentArea) {
      currentArea = area;
      if (area === 'item' && currentItem && (currentItem.name || currentItem.quantity)) {
        result.items.push(Object.assign({ id: `item-${Date.now()}-${result.items.length}` }, currentItem));
        currentItem = null;
      }
    }

    // 关键词匹配
    let matched = false;
    for (let j = 0; j < KEYWORD_FIELD_MAP.length; j++) {
      const mapping = KEYWORD_FIELD_MAP[j];
      for (let k = 0; k < mapping.keywords.length; k++) {
        if (text.includes(mapping.keywords[k])) {
          const value = mapping.type === 'literal'
            ? extractValue(text, mapping)
            : extractValue(text, mapping.type === 'literal' ? mapping : mapping.type);
          applyField(result, mapping.field, value);
          matched = true;
          break;
        }
      }
      if (matched) break;
    }

    // 商品明细行解析 — 非标签行当作商品明细处理
    if (area === 'item' && !matched) {
      const isLabel = KEYWORD_FIELD_MAP.some((m) =>
        m.keywords.some((kw) => text.includes(kw))
      );
      if (!isLabel && text.length > 2) {
        currentItem = parseItemLine(text, x, currentItem);
      }
    }
  }

  // 保存最后一项
  if (currentItem && (currentItem.name || currentItem.quantity)) {
    result.items.push(Object.assign({ id: `item-${Date.now()}-${result.items.length}` }, currentItem));
  }

  // 自动识别票据类型（如果关键词匹配没有找到）
  if (!result.invoiceType) {
    result.invoiceType = identifyInvoiceType(sorted) || '';
  }

  // 计算置信度
  const filledFields = [
    result.buyer.companyName, result.buyer.taxNumber,
    result.items.length > 0 ? result.items[0].name : '',
    result.totalAmount
  ].filter(Boolean).length;

  result.confidence = filledFields >= 4 ? 'high' : filledFields >= 2 ? 'medium' : 'low';
  result.success = result.confidence !== 'low';

  return result;
}

// ── 公开接口 ───────────────────────────────────────────────────────────────────

/**
 * 选择票据图片并识别
 * @returns {Promise<Object>} 解析后的结构化数据
 */
async function recognizeInvoice() {
  const file = await chooseInvoiceImage();
  wx.showLoading({ title: '识别票据中...' });

  let blocks;
  try {
    blocks = await runOcr(file.tempFilePath);
  } catch (ocrError) {
    wx.hideLoading();
    if (ocrError.message.includes('createVKSession') || ocrError.message.includes('初始化失败')) {
      wx.showModal({
        title: '识别功能暂不可用',
        content: '当前微信版本可能不支持此功能。建议升级微信至最新版本，或手动填写信息。',
        showCancel: false
      });
    }
    throw ocrError;
  }

  wx.hideLoading();

  const parsed = parseInvoiceFields(blocks);

  if (!parsed.success) {
    wx.showModal({
      title: '识别结果不完整',
      content: `${parsed.error || '未能识别出内容'}。\n\n建议重拍（确保图片清晰、平整）或手动填写。`,
      showCancel: true,
      confirmText: '重试识别',
      cancelText: '手动填写',
      success: (res) => {
        if (res.confirm) wx.nextTick(() => recognizeInvoice());
      }
    });
    return { success: false, partial: parsed, blocks };
  }

  return { success: true, data: parsed, blocks };
}

/**
 * 选择票据图片
 */
function chooseInvoiceImage() {
  return new Promise((resolve, reject) => {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['camera', 'album'],
      sizeType: ['compressed'],
      camera: 'back',
      success(res) {
        const file = res.tempFiles?.[0];
        if (!file) { reject(new Error('未选择图片')); return; }
        if (file.size > 5 * 1024 * 1024) {
          wx.showToast({ title: '图片过大，请重拍', icon: 'none' });
          reject(new Error('图片不能超过 5MB')); return;
        }
        resolve(file);
      },
      fail(error) {
        if (error.errMsg?.includes('cancel')) {
          reject(Object.assign(new Error('已取消'), { cancelled: true }));
        } else {
          reject(new Error(error.errMsg || '选择图片失败'));
        }
      }
    });
  });
}

module.exports = {
  recognizeInvoice,
  runOcr,
  parseInvoiceFields,
  identifyInvoiceType,
  getAreaByY,
  KEYWORD_FIELD_MAP
};
