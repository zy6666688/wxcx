-- Runtime compatibility layer used while services are migrated from store.json
-- to repository-specific SQL tables. PostgreSQL can use jsonb; SQLite runner
-- stores the same payload as TEXT JSON in app_state.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(120) PRIMARY KEY,
  applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS app_state (
  id VARCHAR(80) PRIMARY KEY,
  payload JSONB NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS object_files (
  id VARCHAR(80) PRIMARY KEY,
  tenant_id VARCHAR(80) NOT NULL,
  invoice_request_id VARCHAR(80) NOT NULL DEFAULT '',
  role VARCHAR(80) NOT NULL,
  object_key VARCHAR(500) NOT NULL,
  original_name VARCHAR(200) NOT NULL DEFAULT '',
  mime_type VARCHAR(120) NOT NULL DEFAULT '',
  size BIGINT NOT NULL DEFAULT 0,
  sha256 VARCHAR(128) NOT NULL DEFAULT '',
  storage_provider VARCHAR(40) NOT NULL DEFAULT '',
  created_by VARCHAR(120) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  download_count INTEGER NOT NULL DEFAULT 0,
  last_downloaded_at TIMESTAMP NULL
);

CREATE INDEX IF NOT EXISTS idx_object_files_tenant_request
ON object_files(tenant_id, invoice_request_id);

CREATE INDEX IF NOT EXISTS idx_object_files_role
ON object_files(role);
