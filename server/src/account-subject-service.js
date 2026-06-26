'use strict';

const {
  DEFAULT_ACCOUNT_SUBJECTS,
  normalizeAccountSubjects
} = require('../../utils/account-subject-config');
const { readStore } = require('./store');

const DEFAULT_ACCOUNT_SUBJECT_KEY = 'default';

function normalizeAccountSubjectEnvelope(input = {}) {
  const source = Array.isArray(input)
    ? { subjects: input }
    : input && typeof input === 'object'
      ? input
      : {};
  return {
    subjects: normalizeAccountSubjects(source.subjects || source.items || DEFAULT_ACCOUNT_SUBJECTS),
    updatedAt: String(source.updatedAt || '').trim(),
    updatedBy: String(source.updatedBy || '').trim()
  };
}

function ensureAccountSubjects(store) {
  store.accountSubjects = store.accountSubjects && typeof store.accountSubjects === 'object'
    ? { ...store.accountSubjects }
    : {};
  store.accountSubjects[DEFAULT_ACCOUNT_SUBJECT_KEY] = normalizeAccountSubjectEnvelope(
    store.accountSubjects[DEFAULT_ACCOUNT_SUBJECT_KEY] || {
      subjects: DEFAULT_ACCOUNT_SUBJECTS
    }
  );
  return store.accountSubjects[DEFAULT_ACCOUNT_SUBJECT_KEY];
}

function getAccountSubjectsFromStore(store) {
  return ensureAccountSubjects(store).subjects;
}

function searchText(value) {
  return String(value || '').replace(/\s+/g, '').toLowerCase();
}

function fuzzyIncludes(field, queryText) {
  if (!field || !queryText) return false;
  let index = 0;
  for (const char of queryText) {
    index = field.indexOf(char, index);
    if (index === -1) return false;
    index += char.length;
  }
  return true;
}

function scoreSubject(subject, queryText) {
  if (!queryText) return 1;
  const code = searchText(subject.accountSubjectCode);
  const name = searchText(subject.accountSubjectName);
  const category = searchText(subject.categoryName);
  const aliases = (subject.aliases || []).map(searchText);
  const haystack = [code, name, category, ...aliases].join('');
  if (code === queryText || name === queryText) return 100;
  if (code.startsWith(queryText) || name.startsWith(queryText)) return 90;
  if (code.includes(queryText) || name.includes(queryText)) return 70;
  if (aliases.some((alias) => alias.includes(queryText))) return 65;
  if (category.includes(queryText)) return 55;
  if (queryText.length >= 2 && fuzzyIncludes(haystack, queryText)) return 35;
  return 0;
}

async function searchAccountSubjects(identity = {}, options = {}) {
  const query = String(options.q || options.query || '').trim();
  const queryText = searchText(query);
  const store = await readStore();
  const results = getAccountSubjectsFromStore(store)
    .filter((subject) => subject.enabled)
    .map((subject) => ({ subject, score: scoreSubject(subject, queryText) }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score
      || Number(left.subject.sortOrder || 0) - Number(right.subject.sortOrder || 0))
    .slice(0, 30)
    .map(({ subject, score }) => ({
      id: subject.id,
      accountSubjectCode: subject.accountSubjectCode,
      accountSubjectName: subject.accountSubjectName,
      subjectCategory: subject.categoryName,
      itemName: subject.categoryName,
      mappingSource: 'account_subject_catalog',
      mappingConfidence: 1,
      source: 'account_subject',
      sourceLabel: '科目库',
      score
    }));
  return { query, results };
}

module.exports = {
  DEFAULT_ACCOUNT_SUBJECT_KEY,
  ensureAccountSubjects,
  getAccountSubjectsFromStore,
  searchAccountSubjects
};
