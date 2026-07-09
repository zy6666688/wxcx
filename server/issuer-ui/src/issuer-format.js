export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function nextActionInfo(item = {}) {
  const status = item.status;
  if (['pending', 'claimed', 'reviewing'].includes(status)) return { key: 'review', label: '需要审核', color: 'orange' };
  if (['rejected', 'needs_customer_info'].includes(status)) return { key: 'supplement', label: '客户补资料', color: 'gold' };
  if (status === 'ready_to_issue') return { key: 'issue', label: '审核通过', color: 'green' };
  if (status === 'issued') return { key: 'completed', label: '已完成', color: 'blue' };
  if (status === 'cancelled') return { key: 'completed', label: '已作废', color: 'default' };
  if (status === 'issue_failed') return { key: 'failed', label: '失败待处理', color: 'red' };
  return { key: 'review', label: '需要审核', color: 'orange' };
}

export function isToday(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  const now = new Date();
  return date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
}

export function money(value) {
  if (value === undefined || value === null || value === '') return '-';
  return `¥${value}`;
}

function isDirtyTestText(text) {
  return /^Quchuang\b/i.test(text)
    || /\bFull Link (Buyer|Customer|Seller)\b/i.test(text)
    || /\bFull Link Road\b/i.test(text)
    || /\bCMB Suzhou Branch\b/i.test(text)
    || /^\?{2,}/.test(text)
    || /\?{4,}/.test(text);
}

export function displayCustomerName(value) {
  const text = String(value || '').trim();
  if (!text) return '-';
  if (isDirtyTestText(text)) return '样票测试客户';
  return text;
}

export function displayBusinessText(value, fallback = '-') {
  const text = String(value || '').trim();
  if (!text) return fallback;
  if (isDirtyTestText(text)) return '样票测试资料';
  return text;
}

export function displayTenantName(value) {
  const text = String(value || '').trim();
  if (!text || text === 'default') return '上海趣创科技有限公司';
  if (/^tenant_[a-z0-9]+$/i.test(text)) return '演示企业';
  return text;
}

export function displayActor(value) {
  const text = String(value || '').trim();
  if (!text) return '-';
  if (/^(link tester|full-link|test|tester|visual.*tester)$/i.test(text)) return '系统检查';
  return text;
}

export function displayNote(value) {
  const text = String(value || '').trim();
  if (!text) return '-';
  if (/^full-link check/i.test(text)) return '闭环测试记录';
  return text;
}

export function displayGeneralStatus(value) {
  return ({
    recorded: '已登记',
    pending: '待处理',
    claimed: '已认领',
    reviewing: '审核中',
    ready_to_issue: '待回传',
    issued: '已完成',
    rejected: '已退回',
    needs_customer_info: '待补资料',
    issue_failed: '失败待处理',
    result_unknown: '结果未知待对账',
    waiting_owner_approval: '等待老板授权',
    vm_assigned: '终端已领取',
    waiting_tax_auth: '等待税局人工验证',
    creating_confirmation: '正在创建红字确认单',
    filling: '税局资料录入中',
    precheck_waiting_confirm: '等待开票员最终确认',
    precheck_completed: '税局提交前预检完成',
    owner_rejected: '老板已拒绝授权',
    confirmation_required: '待创建红字确认单',
    waiting_counterparty: '等待受票方确认',
    confirmed: '确认完成',
    submitting: '提交处理中',
    manual_required: '需要人工处理',
    cancelled: '已作废',
    approved: '已通过',
    open: '待处理',
    resolved: '已处理',
    done: '已完成',
    failed: '处理失败',
    passed: '通过',
    blocked: '阻断',
    warning: '警告',
    offline: '离线',
    idle: '空闲',
    running: '处理中'
  })[String(value || '').trim()] || value || '-';
}

export function displayInvoiceMode(value) {
  return ({
    general: '一般计税',
    simple: '简易计税',
    small_scale: '小规模纳税人',
    digital: '数电票',
    paper: '纸票',
    normal: '普票',
    special: '专票'
  })[String(value || '').trim()] || value || '-';
}

export function displayBusinessScenario(value) {
  const key = String(value || '').trim();
  return ({
    '*': '通用项目',
    normal: '通用项目',
    service: '服务',
    goods: '货物',
    construction: '建筑服务',
    cargo_transport: '货物运输',
    real_estate_lease: '不动产租赁',
    real_estate_sale: '不动产销售',
    used_vehicle: '二手车',
    agricultural_purchase: '农产品收购',
    self_produced_agricultural_sale: '自产农产品'
  })[key] || (key ? '业务场景' : '-');
}

export function displayFieldLabel(fieldKey) {
  const key = String(fieldKey || '');
  const exact = {
    taxPolicyVersion: '政策版本',
    taxPolicySource: '政策依据',
    transportVehicleType: '运输工具类型',
    transportVehicleNumber: '车船号',
    departurePlace: '起运地',
    arrivalPlace: '到达地',
    cargoName: '货物名称',
    noVehicleCarrierFlag: '无车承运标识',
    actualCarrierName: '实际承运方',
    waybillNo: '运单号'
  };
  if (exact[key]) return exact[key];
  if (key.startsWith('buyer.')) {
    return ({
      companyName: '购买方名称',
      taxNumber: '购买方税号',
      address: '购买方地址',
      phone: '购买方电话',
      bankName: '购买方开户行',
      bankAccount: '购买方账号'
    })[key.slice(6)] || '购买方资料';
  }
  if (key.startsWith('seller.')) return '销售方资料';
  if (key.startsWith('items.')) {
    if (key.includes('taxClassificationCode')) return '税收分类编码';
    if (key.includes('accountSubjectCode')) return '会计科目';
    if (key.includes('name')) return '项目名称';
    if (key.includes('amount')) return '项目金额';
    if (key.includes('taxRate')) return '税率';
    return '商品明细';
  }
  if (key.includes('construction')) return '建筑服务资料';
  if (key.includes('realEstate') || key.includes('lease')) return '不动产租赁资料';
  if (key.includes('agricultural')) return '农产品资料';
  return key ? '业务资料' : '-';
}

export function displaySourceValue(value) {
  return ({
    item: '商品明细',
    buyer: '购买方资料',
    seller: '销售方资料',
    scenario: '业务资料',
    system: '系统生成',
    menu: '项目库',
    memory: '历史记录',
    manual: '样票填开'
  })[String(value || '').trim()] || '业务资料';
}

export function displayTechnicalId(value, fallback = '已关联') {
  const text = String(value || '').trim();
  if (!text) return '-';
  if (/^(request|job|agent|vm|audit|file|msg|batch|task)_/i.test(text)) return fallback;
  if (/^[a-z]+_[a-z0-9_]{8,}$/i.test(text)) return fallback;
  return text;
}

export function displayDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || '-';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(date).replace(/\//g, '-');
}

export function sourceLabel(item = {}) {
  if (item.sourceScene) return item.sourceScene.startsWith('entry=') ? '客户专属码' : '通用码牌';
  return ({
    mini_program_code: '扫码码牌',
    quick_menu: '项目库',
    item_search: '项目搜索',
    lazy_draft: '智能草稿',
    manual: '样票填开',
    batch: '批量导入'
  })[item.sourceChannel || item.source] || '单张提交';
}

export function isForbidden(error) {
  return error && (error.status === 403 || error.code === 'RBAC_FORBIDDEN');
}

export function isAuthExpired(error) {
  return error && (error.status === 401 || error.code === 'AUTH_REQUIRED' || error.code === 'SESSION_EXPIRED');
}
