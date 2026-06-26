-- Core normalized runtime tables.
-- Services still return the legacy API shape, but SQL backends persist core
-- collections in domain tables instead of a single app_state JSON payload.

CREATE TABLE IF NOT EXISTS normalized_store_meta (
  key VARCHAR(120) PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- The migration runner creates the following tables with the same columns:
-- entity_key, tenant_id, account_id, invoice_request_id, status, sort_order,
-- payload, created_at, updated_at.
--
-- companies
-- tenant_companies
-- seller_profiles
-- users
-- client_sessions
-- admin_sessions
-- accounts
-- api_usage
-- query_cache
-- system_logs
-- tenants
-- tenant_members
-- roles
-- member_roles
-- invoice_menus
-- batches
-- invoice_requests
-- invoice_request_events
-- invoice_jobs
-- invoice_provider_logs
-- exception_tasks
-- idempotency_keys
-- client_messages
-- attachments
-- invoice_files
-- subscription_intents
-- notification_logs
-- payment_orders
-- billing_accounts
-- invoice_request_items
-- invoice_request_checks
