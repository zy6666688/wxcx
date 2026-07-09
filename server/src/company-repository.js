const { readStore, updateStore } = require('./store');
const { companyMatches } = require('../../utils/company-name-match');

function firstText(...values) {
  const value = values.find((item) => String(item || '').trim());
  return String(value || '').trim();
}

function bankParts(company) {
  const combined = firstText(
    company.bank,
    company.bankInfo,
    company.bankNameAndAccount,
    company.openingBankAndAccount,
    company.Bank,
    company.BankInfo,
    company.BankNameAndAccount
  );
  const accountMatch = combined.match(/\d[\d\s-]{7,}\d/);
  return {
    name: accountMatch ? combined.replace(accountMatch[0], '').trim() : combined,
    account: accountMatch ? accountMatch[0].replace(/[\s-]/g, '') : ''
  };
}

function normalizeCompany(company, source, tenantId) {
  const bank = bankParts(company);
  return {
    id: firstText(company.id, company.taxNumber, company.creditCode, company.KeyNo, company.CreditCode),
    name: firstText(company.name, company.companyName, company.Name),
    shortName: firstText(company.shortName, company.abbreviation, company.alias),
    taxNumber: firstText(company.taxNumber, company.creditCode, company.CreditCode).toUpperCase(),
    address: firstText(company.address, company.registeredAddress, company.Address),
    phone: firstText(company.phone, company.registeredPhone, company.Phone, company.Tel, company.ContactNo),
    bankName: firstText(company.bankName, company.buyerBankName, company.BankName, company.OpeningBank, company.AccountBank, bank.name),
    bankAccount: firstText(company.bankAccount, company.buyerBankAccount, company.BankAccount, company.BankAccountNo, company.AccountNo, company.BankNo, bank.account),
    source: source || company.source || 'history',
    tenantId,
    updatedAt: new Date().toISOString()
  };
}

function mergeCompanyFields(current, next) {
  const merged = { ...current };
  Object.entries(next).forEach(([key, value]) => {
    if (String(value || '').trim()) merged[key] = value;
  });
  return merged;
}

function addCompany(map, company) {
  const key = company.taxNumber || company.id || company.name;
  if (!key) return;
  map.set(key, map.has(key) ? mergeCompanyFields(map.get(key), company) : company);
}

function customerCompany(customer, tenantId) {
  return normalizeCompany({
    ...customer,
    id: customer.id,
    name: customer.companyName
  }, 'customer', tenantId);
}

function requestBuyerCompany(request) {
  const buyer = request.buyer || {};
  return normalizeCompany({
    ...buyer,
    id: buyer.taxNumber || buyer.companyName,
    name: buyer.companyName
  }, 'invoice-history', request.tenantId);
}

async function searchHistory(tenantId, keyword) {
  const store = await readStore();
  const companies = new Map();
  (store.tenantCompanies || [])
    .filter((company) => company.tenantId === tenantId)
    .map((company) => normalizeCompany(company, company.source || 'history', tenantId))
    .filter((company) => companyMatches(company, keyword))
    .forEach((company) => addCompany(companies, company));
  (store.tenantCustomers || [])
    .filter((customer) => customer.tenantId === tenantId && (customer.status || 'active') !== 'archived')
    .map((customer) => customerCompany(customer, tenantId))
    .filter((company) => companyMatches(company, keyword))
    .forEach((company) => addCompany(companies, company));
  (store.invoiceRequests || [])
    .filter((request) => request.tenantId === tenantId)
    .map(requestBuyerCompany)
    .filter((company) => companyMatches(company, keyword))
    .forEach((company) => addCompany(companies, company));
  return Array.from(companies.values())
    .slice(0, 10)
    .map((company) => ({ ...company, source: 'history' }));
}

async function saveCompanies(tenantId, companies, source) {
  return updateStore((store) => {
    const saved = [];
    companies.forEach((input) => {
      const company = normalizeCompany(input, source, tenantId);
      if (!company.name || !company.taxNumber) return;
      const index = store.tenantCompanies.findIndex(
        (item) => item.tenantId === tenantId && item.taxNumber === company.taxNumber
      );
      if (index >= 0) {
        store.tenantCompanies[index] = { ...store.tenantCompanies[index], ...company };
      } else {
        store.tenantCompanies.push(company);
      }
      saved.push(company);
    });
    return saved;
  });
}

module.exports = {
  normalizeCompany,
  saveCompanies,
  searchHistory
};
