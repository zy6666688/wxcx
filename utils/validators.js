const { auditInvoice, TAX_NUMBER_PATTERN } = require('./invoice-quality');
const { getTypeConfig, getAllTypeNames } = require('./invoice-types-config');

function validateCompanyProfile(profile, roleName) {
  const role = roleName || '企业';
  if (!profile.companyName.trim()) return `请填写${role}企业全称`;
  if (!profile.taxNumber.trim()) return `请填写${role}纳税人识别号`;
  if (!TAX_NUMBER_PATTERN.test(profile.taxNumber.trim())) {
    return `${role}纳税人识别号格式不正确`;
  }
  return '';
}

function validateInvoice(form, items, sellerProfile) {
  const sellerError = validateCompanyProfile(sellerProfile, '销售方');
  if (sellerError) return sellerError;
  const allTypes = getAllTypeNames();
  if (!form.invoiceType || !allTypes.includes(form.invoiceType)) return '请选择有效的票据类型';
  if (!form.taxRate) return '请选择税率';
  if (!form.companyName.trim()) return '请填写购买方名称';

  if (form.headerType === 'company') {
    if (!form.taxNumber.trim()) return '请填写购买方纳税人识别号';
    if (!TAX_NUMBER_PATTERN.test(form.taxNumber.trim())) {
      return '购买方纳税人识别号格式不正确';
    }
  }

  if (!items.length) return '请至少添加一个开票项目';

  const invalidItem = items.find((item) => {
    return !item.name.trim()
      || !item.unit.trim()
      || !Number(item.quantity)
      || Number(item.quantity) <= 0
      || !Number(item.unitPrice)
      || Number(item.unitPrice) <= 0
      || !item.taxRate;
  });
  if (invalidItem) {
    return '请完整填写商品名称、单位、数量、单价和税率';
  }

  return '';
}

module.exports = {
  auditInvoice,
  validateCompanyProfile,
  validateInvoice
};
