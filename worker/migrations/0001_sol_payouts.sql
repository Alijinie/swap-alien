-- Migration: add SOL payout snapshot columns to an existing swap-alien-db database.
-- Run with: npx wrangler d1 execute swap-alien-db --remote --file=./migrations/0001_sol_payouts.sql

ALTER TABLE orders ADD COLUMN sol_lamports TEXT NOT NULL DEFAULT '0';
ALTER TABLE orders ADD COLUMN sol_usd_micros TEXT NOT NULL DEFAULT '0';
