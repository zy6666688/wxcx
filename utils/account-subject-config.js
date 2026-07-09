'use strict';

const CATEGORY_LABELS = {
  asset: '资产类',
  liability: '负债类',
  common: '共同类',
  equity: '所有者权益类',
  cost: '成本类',
  profit_loss: '损益类'
};

const DEFAULT_ACCOUNT_SUBJECTS = [
  ['1001', '库存现金', 'asset', ['现金']],
  ['1002', '银行存款', 'asset', ['银行']],
  ['1012', '其他货币资金', 'asset'],
  ['1101', '交易性金融资产', 'asset'],
  ['1121', '应收票据', 'asset'],
  ['1122', '应收账款', 'asset'],
  ['1123', '预付账款', 'asset'],
  ['1131', '应收股利', 'asset'],
  ['1132', '应收利息', 'asset'],
  ['1221', '其他应收款', 'asset'],
  ['1231', '坏账准备', 'asset'],
  ['1401', '材料采购', 'asset'],
  ['1402', '在途物资', 'asset'],
  ['1403', '原材料', 'asset'],
  ['1404', '材料成本差异', 'asset'],
  ['1405', '库存商品', 'asset'],
  ['1406', '发出商品', 'asset'],
  ['1407', '商品进销差价', 'asset'],
  ['1408', '委托加工物资', 'asset'],
  ['1411', '周转材料', 'asset'],
  ['1471', '存货跌价准备', 'asset'],
  ['1501', '债权投资', 'asset'],
  ['1502', '其他债权投资', 'asset'],
  ['1511', '长期股权投资', 'asset'],
  ['1512', '长期股权投资减值准备', 'asset'],
  ['1521', '投资性房地产', 'asset'],
  ['1531', '长期应收款', 'asset'],
  ['1532', '未实现融资收益', 'asset'],
  ['1601', '固定资产', 'asset'],
  ['1602', '累计折旧', 'asset'],
  ['1603', '固定资产减值准备', 'asset'],
  ['1604', '在建工程', 'asset'],
  ['1605', '工程物资', 'asset'],
  ['1606', '固定资产清理', 'asset'],
  ['1701', '无形资产', 'asset'],
  ['1702', '累计摊销', 'asset'],
  ['1703', '无形资产减值准备', 'asset'],
  ['1711', '商誉', 'asset'],
  ['1801', '长期待摊费用', 'asset'],
  ['1811', '递延所得税资产', 'asset'],
  ['1901', '待处理财产损溢', 'asset'],
  ['2001', '短期借款', 'liability'],
  ['2101', '交易性金融负债', 'liability'],
  ['2201', '应付票据', 'liability'],
  ['2202', '应付账款', 'liability'],
  ['2203', '预收账款', 'liability'],
  ['2211', '应付职工薪酬', 'liability', ['工资', '社保', '公积金']],
  ['2221', '应交税费', 'liability', ['税费', '增值税', '企业所得税']],
  ['2231', '应付利息', 'liability'],
  ['2232', '应付股利', 'liability'],
  ['2241', '其他应付款', 'liability'],
  ['2401', '递延收益', 'liability'],
  ['2501', '长期借款', 'liability'],
  ['2502', '应付债券', 'liability'],
  ['2701', '长期应付款', 'liability'],
  ['2702', '未确认融资费用', 'liability'],
  ['2711', '专项应付款', 'liability'],
  ['2801', '预计负债', 'liability'],
  ['2901', '递延所得税负债', 'liability'],
  ['3001', '清算资金往来', 'common'],
  ['3002', '货币兑换', 'common'],
  ['3101', '衍生工具', 'common'],
  ['3201', '套期工具', 'common'],
  ['3202', '被套期项目', 'common'],
  ['4001', '实收资本', 'equity', ['股本']],
  ['4002', '资本公积', 'equity'],
  ['4101', '盈余公积', 'equity'],
  ['4103', '本年利润', 'equity'],
  ['4104', '利润分配', 'equity'],
  ['4201', '库存股', 'equity'],
  ['5001', '生产成本', 'cost'],
  ['5101', '制造费用', 'cost'],
  ['5201', '劳务成本', 'cost'],
  ['5301', '研发支出', 'cost'],
  ['5401', '工程施工', 'cost'],
  ['5402', '工程结算', 'cost'],
  ['5403', '机械作业', 'cost'],
  ['6001', '主营业务收入', 'profit_loss'],
  ['6051', '其他业务收入', 'profit_loss'],
  ['6101', '公允价值变动损益', 'profit_loss'],
  ['6111', '投资收益', 'profit_loss'],
  ['6117', '其他收益', 'profit_loss'],
  ['6301', '营业外收入', 'profit_loss'],
  ['6401', '主营业务成本', 'profit_loss'],
  ['6402', '其他业务成本', 'profit_loss'],
  ['6403', '税金及附加', 'profit_loss'],
  ['6601', '销售费用', 'profit_loss'],
  ['6602', '管理费用', 'profit_loss'],
  ['6603', '财务费用', 'profit_loss'],
  ['6701', '资产减值损失', 'profit_loss'],
  ['6702', '信用减值损失', 'profit_loss'],
  ['6711', '营业外支出', 'profit_loss'],
  ['6801', '所得税费用', 'profit_loss'],
  ['6901', '以前年度损益调整', 'profit_loss'],
  ['222101', '应交税费-应交增值税', 'liability', ['应交增值税', '增值税']],
  ['22210101', '应交税费-应交增值税-销项税额', 'liability', ['销项税额']],
  ['22210102', '应交税费-应交增值税-进项税额', 'liability', ['进项税额']],
  ['22210103', '应交税费-应交增值税-进项税额转出', 'liability', ['进项税额转出']],
  ['22210104', '应交税费-应交增值税-已交税金', 'liability', ['已交税金']],
  ['222102', '应交税费-未交增值税', 'liability', ['未交增值税']],
  ['222103', '应交税费-简易计税', 'liability', ['简易计税']],
  ['222104', '应交税费-待认证进项税额', 'liability', ['待认证进项税额']],
  ['222105', '应交税费-待抵扣进项税额', 'liability', ['待抵扣进项税额']],
  ['600101', '主营业务收入-咨询服务', 'profit_loss', ['咨询服务', '财税咨询', '生产生活服务']],
  ['600102', '主营业务收入-代理记账', 'profit_loss', ['代理记账', '生产生活服务']],
  ['600103', '主营业务收入-技术服务', 'profit_loss', ['技术服务', '生产生活服务']],
  ['600104', '主营业务收入-运输服务', 'profit_loss', ['运输服务']],
  ['600105', '主营业务收入-广告服务', 'profit_loss', ['广告服务', '生产生活服务']],
  ['600106', '主营业务收入-通行费', 'profit_loss', ['通行费']],
  ['600107', '主营业务收入-建筑服务', 'profit_loss', ['建筑服务']],
  ['600108', '主营业务收入-不动产租赁', 'profit_loss', ['不动产租赁']],
  ['600109', '主营业务收入-涉税服务', 'profit_loss', ['涉税服务', '生产生活服务']],
  ['600201', '主营业务收入-商品销售', 'profit_loss', ['商品销售', '办公用品']],
  ['600202', '主营业务收入-机动车销售', 'profit_loss', ['机动车销售']],
  ['660202', '销售费用-差旅费', 'profit_loss', ['差旅费', '火车票', '机票']]
].map(([code, name, category, aliases], index) => ({
  id: `subject-${code}`,
  accountSubjectCode: code,
  accountSubjectName: name,
  category,
  categoryName: CATEGORY_LABELS[category] || '',
  aliases: aliases || [],
  enabled: true,
  sortOrder: (index + 1) * 10
}));

function text(value) {
  return String(value || '').trim();
}

function normalizeAliases(input) {
  if (Array.isArray(input)) return input.map(text).filter(Boolean);
  return text(input).split(/[,，、\s]+/).map(text).filter(Boolean);
}

function normalizeAccountSubject(input = {}, index = 0) {
  const accountSubjectCode = text(input.accountSubjectCode || input.code);
  const accountSubjectName = text(input.accountSubjectName || input.name);
  const category = text(input.category);
  return {
    id: text(input.id || (accountSubjectCode ? `subject-${accountSubjectCode}` : `subject-${index + 1}`)),
    accountSubjectCode,
    accountSubjectName,
    category,
    categoryName: text(input.categoryName || CATEGORY_LABELS[category]),
    aliases: normalizeAliases(input.aliases),
    enabled: input.enabled !== false,
    sortOrder: Number.isFinite(Number(input.sortOrder)) ? Number(input.sortOrder) : (index + 1) * 10
  };
}

function normalizeAccountSubjects(input = DEFAULT_ACCOUNT_SUBJECTS) {
  const source = Array.isArray(input)
    ? input
    : Array.isArray(input.subjects)
      ? input.subjects
      : Array.isArray(input.items)
        ? input.items
        : DEFAULT_ACCOUNT_SUBJECTS;
  return source
    .map(normalizeAccountSubject)
    .filter((item) => item.id && item.accountSubjectCode && item.accountSubjectName)
    .sort((left, right) => left.sortOrder - right.sortOrder);
}

module.exports = {
  CATEGORY_LABELS,
  DEFAULT_ACCOUNT_SUBJECTS,
  normalizeAccountSubjects
};
