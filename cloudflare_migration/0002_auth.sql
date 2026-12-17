-- Run once against a D1 database created from the older schema_d1.sql:
--   npx wrangler d1 execute squadgear-db --remote --file ../cloudflare_migration/0002_auth.sql
-- New databases get these from schema_d1.sql and do not need this file.
ALTER TABLE users ADD COLUMN otp_code TEXT;
ALTER TABLE users ADD COLUMN otp_expires_at TEXT;
ALTER TABLE users ADD COLUMN otp_attempts INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS rate_limits (
    key TEXT PRIMARY KEY,
    bucket INTEGER NOT NULL,
    count INTEGER NOT NULL
);
