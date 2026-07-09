'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const config = require('../config');
const { postgresClientOptions } = require('../db/postgres-client-options');
const { getObjectInventory } = require('../file-storage-service');

const repositoryRoot = path.resolve(__dirname, '..', '..', '..');

function option(name) {
  const prefix = `--${name}=`;
  return String(process.argv.slice(2).find((item) => item.startsWith(prefix)) || '').slice(prefix.length).trim();
}

function isInside(parent, target) {
  const relative = path.relative(parent, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function assertEmptyTableCounts(tableCounts = {}) {
  const nonEmpty = Object.entries(tableCounts)
    .filter(([name]) => name !== 'schema_migrations')
    .filter(([, count]) => Number(count) !== 0);
  if (nonEmpty.length) {
    throw Object.assign(new Error(`新生产库必须为空：${nonEmpty.map(([name, count]) => `${name}=${count}`).join(', ')}`), {
      code: 'PRODUCTION_DATABASE_NOT_EMPTY'
    });
  }
}

function validateObjectInventory(input = {}) {
  const emptyInventorySha256 = crypto.createHash('sha256').update('').digest('hex');
  if (Number(input.objectCount) !== 0 || String(input.inventorySha256 || '').toLowerCase() !== emptyInventorySha256) {
    throw Object.assign(new Error('生产对象存储必须提供零对象的受控清单'), {
      code: 'PRODUCTION_OBJECT_STORAGE_NOT_EMPTY'
    });
  }
  if (!Number.isFinite(Date.parse(input.capturedAt || ''))
    || !String(input.bucketFingerprint || '').trim()
    || !String(input.prefixFingerprint || '').trim()) {
    throw Object.assign(new Error('生产对象存储清单缺少时间或 Bucket/Prefix 指纹'), {
      code: 'PRODUCTION_OBJECT_INVENTORY_INVALID'
    });
  }
  return {
    objectCount: 0,
    inventorySha256: String(input.inventorySha256).toLowerCase(),
    capturedAt: input.capturedAt,
    bucketFingerprint: String(input.bucketFingerprint),
    prefixFingerprint: String(input.prefixFingerprint)
  };
}

function databaseFingerprint(databaseUrl) {
  const url = new URL(databaseUrl);
  return crypto.createHash('sha256')
    .update(`${url.hostname}:${url.port || '5432'}${url.pathname}`)
    .digest('hex');
}

async function collectTableCounts(client) {
  const tables = await client.query(`
    SELECT tablename
    FROM pg_catalog.pg_tables
    WHERE schemaname = 'public'
    ORDER BY tablename
  `);
  const counts = {};
  for (const { tablename } of tables.rows) {
    const identifier = `"${String(tablename).replace(/"/g, '""')}"`;
    const result = await client.query(`SELECT COUNT(*)::int AS count FROM ${identifier}`);
    counts[tablename] = Number(result.rows[0]?.count || 0);
  }
  return counts;
}

async function main() {
  if (process.env.NODE_ENV !== 'production'
    || config.storageBackend !== 'postgres'
    || !config.databaseUrl) {
    throw Object.assign(new Error('空库断言只允许在正式 PostgreSQL 生产配置下运行'), {
      code: 'PRODUCTION_EMPTY_CHECK_ENV_INVALID'
    });
  }
  const output = option('output');
  if (!output || !path.isAbsolute(output) || isInside(repositoryRoot, path.resolve(output))) {
    throw new Error('--output 必须是代码仓库外的绝对路径');
  }
  if (fs.existsSync(output)) throw new Error(`输出文件已存在，拒绝覆盖：${output}`);
  if (config.fileStorageProvider !== 's3') {
    throw Object.assign(new Error('空生产环境检查要求直接连接正式 S3/COS'), {
      code: 'PRODUCTION_OBJECT_STORAGE_PROVIDER_INVALID'
    });
  }
  const objects = validateObjectInventory(await getObjectInventory(''));
  const client = new Client(postgresClientOptions(config.databaseUrl));
  await client.connect();
  let tableCounts;
  let migrations;
  let tls;
  try {
    tls = (await client.query(`
      SELECT ssl, version, cipher
      FROM pg_stat_ssl
      WHERE pid = pg_backend_pid()
    `)).rows[0] || {};
    if (tls.ssl !== true || !tls.version || !tls.cipher) {
      throw Object.assign(new Error('新生产库空库检查必须通过 PostgreSQL TLS 连接'), {
        code: 'PRODUCTION_DATABASE_TLS_REQUIRED'
      });
    }
    tableCounts = await collectTableCounts(client);
    assertEmptyTableCounts(tableCounts);
    migrations = (await client.query('SELECT version FROM schema_migrations ORDER BY version')).rows.map((row) => row.version);
  } finally {
    await client.end();
  }
  const report = {
    reportVersion: 1,
    generatedBy: 'db:assert-empty-production',
    generatedAt: new Date().toISOString(),
    database: {
      backend: 'postgres',
      fingerprint: databaseFingerprint(config.databaseUrl),
      tls: { enabled: true, version: tls.version, cipher: tls.cipher },
      migrations,
      tableCounts,
      appStateCount: Number(tableCounts.app_state || 0)
    },
    objects
  };
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  console.log(JSON.stringify({ ok: true, output, report }, null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error(JSON.stringify({ ok: false, code: error.code || 'PRODUCTION_EMPTY_CHECK_FAILED', message: error.message }, null, 2));
    process.exitCode = 1;
  });
}

module.exports = { assertEmptyTableCounts, databaseFingerprint, validateObjectInventory };
