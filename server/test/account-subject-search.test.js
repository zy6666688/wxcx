const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `account-subject-search-test-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');
process.env.STORAGE_BACKEND = 'json';

const { searchAccountSubjects } = require('../src/account-subject-service');

async function run() {
  await fs.mkdir(temporaryDirectory, { recursive: true });
  await fs.writeFile(process.env.DATA_FILE, '{}', 'utf8');

  try {
    const bank = await searchAccountSubjects({}, { q: '\u94f6\u884c' });
    assert.equal(bank.results[0].accountSubjectCode, '1002');

    const adminExpense = await searchAccountSubjects({}, { q: '6602' });
    assert.equal(adminExpense.results[0].accountSubjectName, '\u7ba1\u7406\u8d39\u7528');

    const taxPayable = await searchAccountSubjects({}, { q: '\u589e\u503c\u7a0e' });
    assert.ok(taxPayable.results.some((item) => item.accountSubjectCode === '2221'));

    const consulting = await searchAccountSubjects({}, { q: '600101' });
    assert.equal(consulting.results[0].accountSubjectName, '主营业务收入-咨询服务');

    const construction = await searchAccountSubjects({}, { q: '建筑服务' });
    assert.equal(construction.results[0].accountSubjectCode, '600107');

    const travel = await searchAccountSubjects({}, { q: '660202' });
    assert.equal(travel.results[0].accountSubjectName, '销售费用-差旅费');

    const outputTax = await searchAccountSubjects({}, { q: '销项税额' });
    assert.equal(outputTax.results[0].accountSubjectCode, '22210101');

    const unpaidVat = await searchAccountSubjects({}, { q: '未交增值税' });
    assert.equal(unpaidVat.results[0].accountSubjectCode, '222102');

    const simpleTax = await searchAccountSubjects({}, { q: '简易计税' });
    assert.equal(simpleTax.results[0].accountSubjectCode, '222103');

    console.log('account subject search test passed');
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
