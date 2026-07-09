'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

async function worker(id) {
  const { updateStore } = require('../src/store');
  const commitAt = Number(process.env.RESEARCH_COMMIT_AT || Date.now());
  await updateStore(async (store) => {
    await new Promise((resolve) => setTimeout(resolve, Math.max(commitAt - Date.now(), 0)));
    store.opsRunReports = Array.isArray(store.opsRunReports) ? store.opsRunReports : [];
    store.opsRunReports.push({
      id: `concurrency-probe-${id}`,
      tenantId: `tenant-${id}`,
      status: 'completed',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
  });
}

function spawnWorker(id, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [__filename, '--worker', String(id)], {
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('exit', (code) => resolve({ id, code, stderr: stderr.trim() }));
  });
}

async function run(backend = 'sqlite') {
  const temporaryDirectory = path.join(os.tmpdir(), `invoice-concurrency-${Date.now()}`);
  const databaseFile = path.join(temporaryDirectory, 'store.sqlite');
  const dataFile = path.join(temporaryDirectory, 'store.json');
  const env = {
    ...process.env,
    STORAGE_BACKEND: backend,
    SQLITE_DB_FILE: databaseFile,
    DATA_FILE: dataFile,
    RESEARCH_COMMIT_AT: String(Date.now() + 1500)
  };
  if (backend === 'postgres' && !env.DATABASE_URL) throw new Error('DATABASE_URL is required for PostgreSQL probe');
  process.env.STORAGE_BACKEND = env.STORAGE_BACKEND;
  process.env.SQLITE_DB_FILE = env.SQLITE_DB_FILE;
  process.env.DATA_FILE = env.DATA_FILE;

  const { readStore, updateStore } = require('../src/store');
  const { closeSqliteStore } = require('../src/db/sqlite-store');
  await readStore();
  const workerCount = 8;
  const workers = await Promise.all(
    Array.from({ length: workerCount }, (_, index) => spawnWorker(index + 1, env))
  );
  const store = await readStore();
  const persistedIds = (store.opsRunReports || [])
    .map((item) => item.id)
    .filter((id) => String(id).startsWith('concurrency-probe-'));
  const workerErrors = workers.filter((item) => item.code !== 0);
  const report = {
    probe: `${backend}-multi-process-concurrent-write`,
    generatedAt: new Date().toISOString(),
    isolatedTempDirectory: temporaryDirectory,
    attemptedWrites: workerCount,
    successfulWorkerProcesses: workers.length - workerErrors.length,
    persistedWrites: persistedIds.length,
    lostWrites: workerCount - persistedIds.length,
    workerErrors,
    persistedIds,
    productionGatePassed: workerErrors.length === 0 && persistedIds.length === workerCount
  };
  console.log(JSON.stringify(report, null, 2));
  await updateStore((draft) => {
    draft.opsRunReports = (draft.opsRunReports || []).filter((item) => !String(item.id).startsWith('concurrency-probe-'));
    return true;
  });
  if (backend === 'sqlite') closeSqliteStore();
  await fs.rm(temporaryDirectory, { recursive: true, force: true });
  if (!report.productionGatePassed) process.exitCode = 2;
}

if (process.argv[2] === '--worker') {
  worker(process.argv[3]).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  run(process.argv.includes('--postgres') ? 'postgres' : 'sqlite').catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
