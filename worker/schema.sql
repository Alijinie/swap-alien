-- swap-alien D1 (SQLite) schema
-- USDC amounts are stored as integer base-unit strings (1 USDC = 1,000,000 units).
-- ALIEN amounts are stored as integer base-unit strings (1 ALIEN = 1,000,000,000 units).

CREATE TABLE IF NOT EXISTS quotas (
  subject TEXT PRIMARY KEY,
  used_units INTEGER NOT NULL DEFAULT 0,
  reserved_units INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  invoice TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  payout_address TEXT NOT NULL,
  alien_units TEXT NOT NULL,
  usdc_units TEXT NOT NULL,
  -- pending | paid | payout_submitted | completed | cancelled | expired
  -- | payment_failed | payout_failed | late_payment
  status TEXT NOT NULL DEFAULT 'pending',
  payment_tx TEXT,
  payout_tx TEXT,
  payout_raw_tx TEXT,
  payout_last_valid_block_height INTEGER,
  payout_attempts INTEGER NOT NULL DEFAULT 0,
  failure_reason TEXT,
  is_test INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  paid_at INTEGER,
  completed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_orders_subject_created
  ON orders(subject, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_orders_status_updated
  ON orders(status, updated_at);

CREATE INDEX IF NOT EXISTS idx_orders_pending_expires
  ON orders(status, expires_at);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
