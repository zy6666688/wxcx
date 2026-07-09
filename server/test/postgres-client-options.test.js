'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const { postgresClientOptions } = require('../src/db/postgres-client-options');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'postgres-client-options-'));
try {
  const caFile = path.join(root, 'postgres-ca.pem');
  fs.writeFileSync(caFile, `${tls.rootCertificates[0].trim()}\n`);
  const url = 'postgresql://invoice:secret@pg.internal:5432/invoice_prod?sslmode=verify-full';
  const options = postgresClientOptions(url, {
    environment: { NODE_ENV: 'production', PGSSLROOTCERT: caFile },
    extra: { max: 5 }
  });
  assert.equal(options.max, 5);
  assert.equal(options.ssl.rejectUnauthorized, true);
  assert.equal(options.ssl.servername, 'pg.internal');
  assert.match(options.ssl.ca, /BEGIN CERTIFICATE/);
  assert.doesNotMatch(options.connectionString, /sslmode|sslrootcert/);
  assert.throws(() => postgresClientOptions(url, {
    environment: { NODE_ENV: 'production' }
  }), /CA 文件/);
  assert.throws(() => postgresClientOptions('postgresql://invoice:secret@pg.internal/invoice_prod', {
    environment: { NODE_ENV: 'production', PGSSLROOTCERT: caFile }
  }), /sslmode=verify-full/);
  assert.deepEqual(postgresClientOptions('postgresql://invoice:secret@127.0.0.1/invoice_dev', {
    environment: { NODE_ENV: 'test' }
  }), { connectionString: 'postgresql://invoice:secret@127.0.0.1/invoice_dev' });
  console.log('PostgreSQL 客户端 TLS 测试通过：应用显式加载 CA，并保留 verify-full 主机名校验。');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
