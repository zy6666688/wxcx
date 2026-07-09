const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const XLSX = require('xlsx');

const temporaryDirectory = path.join(os.tmpdir(), `client-invoice-menu-test-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';

const {
  deleteClientInvoiceMenuItem,
  getClientInvoiceMenu,
  getIssuerInvoiceMenu,
  importClientInvoiceMenuItems,
  saveClientInvoiceMenuItem,
  searchInvoiceItems
} = require('../src/invoice-menu-service');

const alice = { accountId: 'alice', tenantId: 'tenant-a' };
const bob = { accountId: 'bob', tenantId: 'tenant-a' };

function flatten(categories) {
  return categories.flatMap((category) => category.items || []);
}

function workbookBuffer(rows) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), '项目库');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}

async function run() {
  await fs.mkdir(temporaryDirectory, { recursive: true });
  await fs.writeFile(process.env.DATA_FILE, '{}', 'utf8');

  try {
    const saved = await saveClientInvoiceMenuItem(alice, {
      categoryId: 'custom',
      categoryName: '自定义',
      title: '客户专属项目',
      itemName: '*现代服务*财税咨询服务费',
      unit: '项',
      defaultTaxRate: '6%',
      taxClassificationCode: 'CUSTOM-TAX',
      taxClassificationName: '客户参考分类',
      accountSubjectCode: '600199',
      accountSubjectName: '客户参考科目'
    });
    assert.equal(saved.item.source, 'custom');

    const aliceItems = flatten((await getClientInvoiceMenu(alice)).categories);
    assert.ok(aliceItems.some((item) => item.id === saved.item.id));
    assert.equal(aliceItems.find((item) => item.id === saved.item.id).itemName, '*生产生活服务*财税咨询服务费');
    assert.equal(aliceItems.find((item) => item.id === saved.item.id).accountSubjectCode, '600199');

    const bobItems = flatten((await getClientInvoiceMenu(bob)).categories);
    assert.ok(!bobItems.some((item) => item.id === saved.item.id));

    const issuerItems = flatten((await getIssuerInvoiceMenu()).categories);
    assert.ok(!issuerItems.some((item) => item.id === saved.item.id));

    const search = await searchInvoiceItems(alice, { q: '客户专属' });
    assert.equal(search.results[0].source, 'custom');
    assert.equal(search.results[0].accountSubjectCode, '600199');

    const imported = await importClientInvoiceMenuItems(alice, {
      fileName: 'items.xlsx',
      buffer: workbookBuffer([
        {
          分类: '自定义',
          项目名称: '批量项目',
          商品服务名称: '*生产生活服务*批量服务',
          单位: '次',
          税率: '6%',
          会计科目编码: '600101'
        },
        { 分类: '自定义' }
      ])
    });
    assert.equal(imported.importReport.savedCount, 1);
    assert.equal(imported.importReport.errorRows.length, 1);

    await importClientInvoiceMenuItems(alice, {
      fileName: 'items.csv',
      buffer: Buffer.from('项目名称,商品服务名称,税率\nCSV项目,*生产生活服务*CSV服务,6%\n', 'utf8')
    });
    await importClientInvoiceMenuItems(alice, {
      fileName: 'items.tsv',
      buffer: Buffer.from('项目名称\t商品服务名称\t税率\nTSV项目\t*生产生活服务*TSV服务\t6%\n', 'utf8')
    });

    await deleteClientInvoiceMenuItem(alice, saved.item.id);
    const afterDelete = await searchInvoiceItems(alice, { q: '客户专属' });
    assert.ok(!afterDelete.results.some((item) => item.id === saved.item.id));

    console.log('client invoice menu test passed');
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
