-- Haloway waitlist schema for Cloudflare D1.
--
-- Binding name (required in production): WAITLIST_DB
-- Optional cookie-signing secret: WAITLIST_COOKIE_SECRET
--
-- Create and bind:
--   npx wrangler d1 create haloway-waitlist
--   Dashboard: Pages project → Settings → Bindings → D1 database
--     Variable name: WAITLIST_DB
--   Optional secret: WAITLIST_COOKIE_SECRET (Pages → Settings → Variables and Secrets)
--
-- Apply this migration:
--   npx wrangler d1 execute haloway-waitlist --remote --file=./migrations/0001_waitlist.sql
--
-- Emails are stored normalized (trimmed + lowercased). referral_code is a short
-- URL-safe random code. referred_by stores an optional ?ref= code after validation.

CREATE TABLE IF NOT EXISTS waitlist_signups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  marketing_opt_in INTEGER NOT NULL DEFAULT 1,
  referral_code TEXT NOT NULL UNIQUE,
  referred_by TEXT,
  favorite_stop TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
