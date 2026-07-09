function csvCell(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function buildIssuerCsv(requests) {
  const headers = [
    '申请编号', '状态', '发票类型', '票据介质', '发票种类', '业务场景', '价格口径', '特定业务标签',
    '税率锁定', '税率政策版本', '税率政策来源', '购买方名称', '购买方税号', '购买方地址电话',
    '购买方开户行账号', '销售方名称', '销售方税号', '项目名称', '规格型号',
    '税收分类编码', '税收分类名称', '会计科目编码', '会计科目名称', '税务状态', '税务状态说明',
    '单位', '数量', '录入单价', '录入金额', '标准单价', '税率', '不含税金额', '税额', '价税合计', '备注'
  ];
  const rows = requests.flatMap((request) => request.items.map((item) => [
    request.requestNo,
    request.statusLabel,
    request.invoiceType,
    request.invoiceMedium,
    request.invoiceKind,
    request.businessScenario,
    request.priceMode === 'tax_excluded' ? '不含税单价' : '含税单价',
    request.businessTag,
    request.taxRateLocked ? '是' : '否',
    request.taxPolicyVersion,
    request.taxPolicySource,
    request.buyer.companyName,
    request.buyer.taxNumber,
    `${request.buyer.address} ${request.buyer.phone}`.trim(),
    `${request.buyer.bankName} ${request.buyer.bankAccount}`.trim(),
    request.seller.companyName,
    request.seller.taxNumber,
    item.name,
    item.specification,
    item.taxClassificationCode,
    item.taxClassificationName,
    item.accountSubjectCode,
    item.accountSubjectName,
    item.taxTreatmentLabel,
    item.taxTreatmentReason,
    item.unit,
    item.quantity,
    item.enteredUnitPrice || item.unitPrice,
    item.enteredAmount || item.amount,
    item.standardUnitPrice || item.unitPrice,
    item.taxRate,
    item.amountWithoutTax,
    item.taxAmount,
    item.amount,
    request.remark
  ]));
  return `\uFEFF${[headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}`;
}


module.exports = {
  buildIssuerCsv
};
