'use strict';

function createDemoTasks() {
  return [
    {
      buyerName: '苏州星河信息科技有限公司',
      buyerTaxNumber: '91320505MA27FGHJK2',
      buyerAddress: '苏州市高新区科技城科创路18号',
      invoiceType: '增值税电子普通发票',
      includeTax: true,
      items: [
        { name: '*信息技术服务*技术服务费', specification: '标准服务', unit: '项', quantity: 1, unitPrice: 1060, taxRate: '6%' }
      ]
    },
    {
      buyerName: '江苏云帆商务服务有限公司',
      buyerTaxNumber: '91320115MA25LMNPQ3',
      buyerAddress: '南京市江宁区创新大道66号',
      buyerPhone: '025-88886666',
      buyerBankName: '中国建设银行南京江宁支行',
      buyerBankAccount: '6217000000000000000',
      invoiceType: '增值税专用发票',
      includeTax: true,
      items: [
        { name: '*生产生活服务*代理记账费', specification: '年度服务', unit: '项', quantity: 1, unitPrice: 3000, taxRate: '6%' }
      ]
    },
    {
      buyerName: '待修正客户有限公司',
      buyerTaxNumber: '123',
      invoiceType: '增值税电子普通发票',
      includeTax: true,
      items: [
        { name: '', unit: '项', quantity: 1, unitPrice: 800, taxRate: '6%' }
      ]
    }
  ];
}

module.exports = { createDemoTasks };
