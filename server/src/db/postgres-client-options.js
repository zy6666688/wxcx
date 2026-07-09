'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SSL_QUERY_KEYS = Object.freeze(['ssl', 'sslmode', 'sslrootcert', 'sslcert', 'sslkey']);

function readVerifiedCa(caFile) {
  const resolved = path.resolve(String(caFile || '').trim());
  const stat = fs.lstatSync(resolved);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('PostgreSQL CA 必须是普通文件');
  const ca = fs.readFileSync(resolved, 'utf8');
  new crypto.X509Certificate(ca);
  return { ca, caFile: resolved };
}

function postgresClientOptions(databaseUrl, options = {}) {
  const environment = options.environment || process.env;
  const nodeEnv = String(environment.NODE_ENV || '').trim();
  const productionLike = ['production', 'staging'].includes(nodeEnv);
  const url = new URL(String(databaseUrl || ''));
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DATABASE_URL 必须使用 PostgreSQL');
  const sslMode = String(url.searchParams.get('sslmode') || '').trim();
  const caEnvName = String(options.caEnvName || 'PGSSLROOTCERT');
  const caFile = String(url.searchParams.get('sslrootcert') || environment[caEnvName] || '').trim();

  if (productionLike && sslMode !== 'verify-full') {
    throw new Error('生产 PostgreSQL 连接必须使用 sslmode=verify-full');
  }
  if (!productionLike && sslMode !== 'verify-full' && !caFile) {
    return { connectionString: String(databaseUrl), ...(options.extra || {}) };
  }
  if (!caFile) throw new Error('PostgreSQL verify-full 连接必须配置 CA 文件');

  const verified = readVerifiedCa(caFile);
  const sanitized = new URL(url);
  SSL_QUERY_KEYS.forEach((key) => sanitized.searchParams.delete(key));
  return {
    connectionString: sanitized.toString(),
    ...(options.extra || {}),
    ssl: {
      rejectUnauthorized: true,
      ca: verified.ca,
      servername: url.hostname
    }
  };
}

module.exports = {
  postgresClientOptions,
  readVerifiedCa
};
