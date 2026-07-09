const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `invoice-menu-merge-test-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';

const { normalizeInvoiceMenu } = require('../../utils/invoice-menu-config');
const {
  getClientInvoiceMenu,
  searchInvoiceItems
} = require('../src/invoice-menu-service');

function flatten(categories) {
  return categories.flatMap((category) => category.items || []);
}

async function run() {
  await fs.mkdir(temporaryDirectory, { recursive: true });
  const oldMenu = normalizeInvoiceMenu({
    categories: [
      { id: 'common', name: 'Common', sortOrder: 10 },
      { id: 'legacy', name: 'Legacy', sortOrder: 90 }
    ],
    items: [
      {
        id: 'tax-consulting',
        categoryId: 'common',
        title: 'Kept custom title',
        itemName: '*现代服务*财税咨询服务费',
        unit: 'item',
        defaultTaxRate: '6%',
        sortOrder: 10
      },
      {
        id: 'tech-service',
        categoryId: 'common',
        title: 'Legacy tech title',
        itemName: '*信息技术服务*技术服务费',
        unit: 'item',
        defaultTaxRate: '6%',
        aliases: ['软件开发'],
        sortOrder: 30
      },
      {
        id: 'legacy-item',
        categoryId: 'legacy',
        title: 'Legacy custom item',
        itemName: '*service*legacy',
        unit: 'item',
        defaultTaxRate: '6%',
        sortOrder: 10
      }
    ],
    updatedAt: '2026-06-26T00:00:00.000Z',
    updatedBy: 'test'
  });
  await fs.writeFile(
    process.env.DATA_FILE,
    JSON.stringify({
      invoiceMenus: { default: oldMenu },
      taxMappings: {
        default: {
          mappings: [{
            id: 'subject-code-consulting',
            keyword: 'consulting',
            itemPrefix: '*service*consulting',
            taxClassificationCode: 'TAX-CONSULT',
            taxClassificationName: 'Consulting service',
            defaultTaxRate: '6%',
            accountSubjectCode: '600301',
            accountSubjectName: 'Main revenue consulting service',
            enabled: true,
            sortOrder: 1
          }]
        }
      }
    }, null, 2),
    'utf8'
  );

  try {
    const menu = await getClientInvoiceMenu();
    const items = flatten(menu.categories);
    assert.ok(items.some((item) => item.id === 'office-supplies'));
    assert.ok(items.some((item) => item.id === 'legacy-item'));
    assert.equal(items.find((item) => item.id === 'tax-consulting').title, 'Kept custom title');
    assert.equal(items.find((item) => item.id === 'tax-consulting').itemName, '*生产生活服务*财税咨询服务费');
    assert.equal(items.find((item) => item.id === 'tech-service').itemName, '*生产生活服务*技术服务费');

    const softDev = await searchInvoiceItems({}, { q: '\u8f6f\u5f00' });
    assert.ok(softDev.results.some((item) => item.id === 'tech-service'));

    const officeConsumables = await searchInvoiceItems({}, { q: '\u529e\u8017' });
    assert.ok(officeConsumables.results.some((item) => item.id === 'office-supplies'));

    const subjectCode = await searchInvoiceItems({}, { q: '600301' });
    assert.equal(subjectCode.results[0].accountSubjectName, 'Main revenue consulting service');

    const fuzzySubject = await searchInvoiceItems({}, { q: 'mrcs' });
    assert.equal(fuzzySubject.results[0].accountSubjectCode, '600301');

    const gasoline = await searchInvoiceItems({}, { q: '\u6cb9\u8d39' });
    assert.equal(gasoline.results.length, 0);

    const aliasCases = [
      ['\u5de5\u7a0b\u6b3e', '3050100000000000000'],
      ['\u8fd0\u8d39', '3010100000000000000'],
      ['\u623f\u79df', '3040502020000000000'],
      ['\u8f6f\u4ef6\u5f00\u53d1', '3040203000000000000'],
      ['\u5e7f\u544a\u8d39', '3040303000000000000'],
      ['\u6c7d\u6cb9\u8d39', '1070101010100000000']
    ];
    for (const [query, code] of aliasCases) {
      const matched = await searchInvoiceItems({}, { q: query });
      assert.ok(matched.results.some((item) => item.taxClassificationCode === code), `${query} should match ${code}`);
    }

    console.log('invoice menu default merge test passed');
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
