-- One row per scan of a tracked link click.itabs.co/s/<shop>?src=menu|sticker|tap (itabs-orders D1).
-- Counts only: no IP, no user agent, no time of day, nothing about the person.
-- Apply: npx wrangler d1 execute itabs-orders --remote --file migrations/0002_scans.sql
CREATE TABLE IF NOT EXISTS scans (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  shop TEXT NOT NULL,                                                   -- the shop slug
  src  TEXT NOT NULL CHECK (src IN ('menu', 'sticker', 'tap', 'other')), -- which QR / link
  day  TEXT NOT NULL                                                    -- YYYY-MM-DD, Perth time
);
CREATE INDEX IF NOT EXISTS scans_shop_day ON scans (shop, day);
