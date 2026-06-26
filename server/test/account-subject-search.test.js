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
    assert.equal(taxPayable.results[0].accountSubjectCode, '2221');

    console.log('account subject search test passed');
  } finally {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
