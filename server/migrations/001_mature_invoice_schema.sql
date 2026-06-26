-- Mature invoice system target schema.
-- Current demo still uses server/data/store.json through repository abstractions.
-- This file is the migration contract for PostgreSQL/MySQL implementation.

CREATE TABLE tenants (
  id VARCHAR(80) PRIMARY KEY,
  name VARCHAR(200) NOT NULL,
  status VARCHAR(40) NOT NULL DEFAULT 'active',
  created_at TIMESTAMP NOT NULL,
  updated_at TIMESTAMP NOT NULL
);

CREATE TABLE tenant_members (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  account_id VARCHAR(120) NOT NULL,
  display_name VARCHAR(120) NOT NULL,
  status VARCHAR(40) NOT NULL DEFAULT 'active',
  created_by VARCHAR(120) NOT NULL,
  updated_by VARCHAR(120) NOT NULL,
  created_at TIMESTAMP NOT NULL,
  updated_at TIMESTAMP NOT NULL,
  UNIQUE (tenant_id, account_id)
);

CREATE TABLE roles (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  name VARCHAR(80) NOT NULL,
  permissions TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL,
  updated_at TIMESTAMP NOT NULL
);

CREATE TABLE member_roles (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  member_id VARCHAR(80) NOT NULL,
  role_id VARCHAR(80) NOT NULL,
  created_at TIMESTAMP NOT NULL,
  UNIQUE (tenant_id, member_id, role_id)
);

CREATE TABLE seller_profiles (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  company_name VARCHAR(200) NOT NULL,
  tax_number VARCHAR(40) NOT NULL,
  address VARCHAR(300),
  phone VARCHAR(80),
  bank_name VARCHAR(200),
  bank_account VARCHAR(80),
  created_by VARCHAR(120) NOT NULL,
  updated_by VARCHAR(120) NOT NULL,
  created_at TIMESTAMP NOT NULL,
  updated_at TIMESTAMP NOT NULL
);

CREATE TABLE buyer_companies (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  company_name VARCHAR(200) NOT NULL,
  tax_number VARCHAR(40) NOT NULL,
  registered_address VARCHAR(300),
  source VARCHAR(40) NOT NULL,
  created_by VARCHAR(120) NOT NULL,
  updated_by VARCHAR(120) NOT NULL,
  created_at TIMESTAMP NOT NULL,
  updated_at TIMESTAMP NOT NULL
);

CREATE TABLE invoice_requests (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  account_id VARCHAR(120) NOT NULL,
  request_no VARCHAR(40) NOT NULL,
  status VARCHAR(40) NOT NULL,
  invoice_type VARCHAR(80) NOT NULL,
  source_channel VARCHAR(40) NOT NULL,
  duplicate_key VARCHAR(256) NOT NULL,
  total_amount DECIMAL(18,2) NOT NULL,
  created_by VARCHAR(120) NOT NULL,
  updated_by VARCHAR(120) NOT NULL,
  created_at TIMESTAMP NOT NULL,
  updated_at TIMESTAMP NOT NULL,
  UNIQUE (tenant_id, request_no),
  UNIQUE (tenant_id, duplicate_key)
);

CREATE TABLE invoice_request_items (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  invoice_request_id VARCHAR(80) NOT NULL,
  sequence_no INT NOT NULL,
  name VARCHAR(300) NOT NULL,
  specification VARCHAR(120),
  unit VARCHAR(40),
  quantity DECIMAL(18,6) NOT NULL,
  unit_price DECIMAL(18,6) NOT NULL,
  tax_rate VARCHAR(20) NOT NULL,
  amount_without_tax DECIMAL(18,2) NOT NULL,
  tax_amount DECIMAL(18,2) NOT NULL,
  amount DECIMAL(18,2) NOT NULL
);

CREATE TABLE invoice_request_checks (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  invoice_request_id VARCHAR(80) NOT NULL,
  code VARCHAR(80) NOT NULL,
  status VARCHAR(40) NOT NULL,
  blocking BOOLEAN NOT NULL,
  detail VARCHAR(500),
  created_at TIMESTAMP NOT NULL
);

CREATE TABLE invoice_request_files (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  invoice_request_id VARCHAR(80),
  object_url VARCHAR(500) NOT NULL,
  file_hash VARCHAR(128) NOT NULL,
  file_size BIGINT NOT NULL,
  mime_type VARCHAR(120) NOT NULL,
  created_by VARCHAR(120) NOT NULL,
  created_at TIMESTAMP NOT NULL
);

CREATE TABLE invoice_request_events (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  invoice_request_id VARCHAR(80) NOT NULL,
  event_type VARCHAR(80) NOT NULL,
  operator VARCHAR(120) NOT NULL,
  detail VARCHAR(800),
  created_at TIMESTAMP NOT NULL
);

CREATE TABLE invoice_jobs (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  invoice_request_id VARCHAR(80) NOT NULL,
  provider VARCHAR(80) NOT NULL,
  provider_task_id VARCHAR(120),
  status VARCHAR(40) NOT NULL,
  attempt_count INT NOT NULL DEFAULT 0,
  idempotency_key VARCHAR(256) NOT NULL,
  last_error_code VARCHAR(80),
  last_error_message VARCHAR(500),
  next_retry_at TIMESTAMP,
  submitted_at TIMESTAMP,
  completed_at TIMESTAMP,
  created_by VARCHAR(120) NOT NULL,
  created_at TIMESTAMP NOT NULL,
  updated_at TIMESTAMP NOT NULL,
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE invoice_provider_logs (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  invoice_request_id VARCHAR(80),
  invoice_job_id VARCHAR(80),
  direction VARCHAR(20) NOT NULL,
  provider VARCHAR(80) NOT NULL,
  status VARCHAR(40) NOT NULL,
  payload_excerpt TEXT,
  created_at TIMESTAMP NOT NULL
);

CREATE TABLE client_messages (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  account_id VARCHAR(120) NOT NULL,
  invoice_request_id VARCHAR(80),
  type VARCHAR(40) NOT NULL,
  title VARCHAR(120) NOT NULL,
  content VARCHAR(800) NOT NULL,
  read_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL
);

CREATE TABLE payments (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  account_id VARCHAR(120) NOT NULL,
  amount DECIMAL(18,2) NOT NULL,
  status VARCHAR(40) NOT NULL,
  provider_trade_no VARCHAR(120),
  created_at TIMESTAMP NOT NULL,
  updated_at TIMESTAMP NOT NULL
);

CREATE TABLE api_usage (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  account_id VARCHAR(120) NOT NULL,
  provider VARCHAR(80) NOT NULL,
  api_name VARCHAR(120) NOT NULL,
  usage_date DATE NOT NULL,
  count INT NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, account_id, provider, api_name, usage_date)
);

CREATE TABLE idempotency_keys (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  idempotency_key VARCHAR(256) NOT NULL,
  resource_type VARCHAR(80) NOT NULL,
  resource_id VARCHAR(80) NOT NULL,
  status VARCHAR(40) NOT NULL,
  created_at TIMESTAMP NOT NULL,
  expires_at TIMESTAMP,
  UNIQUE (tenant_id, idempotency_key)
);
