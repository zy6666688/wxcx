const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = path.join(os.tmpdir(), `company-normalize-${Date.now()}`);
process.env.DATA_FILE = path.join(temporaryDirectory, 'store.json');

const { normalizeCompany, saveCompanies, searchHistory } = require('../src/company-repository');
const { updateStore } = require('../src/store');

const qccCompany = normalizeCompany({
  KeyNo: 'company-key',
  Name: 'Acme Test Co',
  CreditCode: '91320594MA202DE81N',
  Address: 'Test road 1',
  Tel: '0512-66668888',
  BankName: 'China Construction Bank Test Branch',
  BankAccount: '32050123456789001234'
}, 'qcc', 'tenant-a');

assert.equal(qccCompany.id, 'company-key');
assert.equal(qccCompany.name, 'Acme Test Co');
assert.equal(qccCompany.taxNumber, '91320594MA202DE81N');
assert.equal(qccCompany.address, 'Test road 1');
assert.equal(qccCompany.phone, '0512-66668888');
assert.equal(qccCompany.bankName, 'China Construction Bank Test Branch');
assert.equal(qccCompany.bankAccount, '32050123456789001234');

const combinedBank = normalizeCompany({
  companyName: 'Combined Bank Co',
  taxNumber: '91320594MA202DE82N',
  bankInfo: 'China Merchants Bank Test Branch 6222000000000000000'
}, 'history', 'tenant-a');

assert.equal(combinedBank.bankName, 'China Merchants Bank Test Branch');
assert.equal(combinedBank.bankAccount, '6222000000000000000');

async function run() {
  await saveCompanies('tenant-a', [{
    companyName: 'Local Customer Co',
    taxNumber: '91320594MA202DE83N'
  }], 'qcc');
  await updateStore((store) => {
    store.tenantCustomers.unshift({
      id: 'customer-a',
      tenantId: 'tenant-a',
      companyName: 'Local Customer Co',
      taxNumber: '91320594MA202DE83N',
      bankName: 'Bank From Customer Profile',
      bankAccount: '6222000000000000001',
      status: 'active'
    });
    store.invoiceRequests.unshift({
      id: 'request-a',
      tenantId: 'tenant-a',
      buyer: {
        companyName: 'Invoice History Co',
        taxNumber: '91320594MA202DE84N',
        bankName: 'Bank From Invoice History',
        bankAccount: '6222000000000000002'
      }
    });
  });

  const localCustomer = (await searchHistory('tenant-a', 'Local Customer Co'))[0];
  assert.equal(localCustomer.bankName, 'Bank From Customer Profile');
  assert.equal(localCustomer.bankAccount, '6222000000000000001');

  const invoiceHistory = (await searchHistory('tenant-a', 'Invoice History Co'))[0];
  assert.equal(invoiceHistory.bankName, 'Bank From Invoice History');
  assert.equal(invoiceHistory.bankAccount, '6222000000000000002');

  console.log('company normalization test passed: bank aliases and local bank history are preserved.');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
});
