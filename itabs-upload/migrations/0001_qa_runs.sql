-- One row per deploy attempt that went through the QA step (itabs-orders D1).
-- Apply: npx wrangler d1 execute itabs-orders --remote --file migrations/0001_qa_runs.sql
CREATE TABLE IF NOT EXISTS qa_runs (
  id                    TEXT PRIMARY KEY,          -- uuid
  shop_slug             TEXT NOT NULL,
  timestamp             TEXT NOT NULL,             -- ISO 8601 UTC
  mode                  TEXT NOT NULL CHECK (mode IN ('live', 'demo')),
  blockers              TEXT NOT NULL DEFAULT '[]', -- JSON [{id, where, fix}]
  warnings              TEXT NOT NULL DEFAULT '[]', -- JSON [{id, where, fix}]
  -- blocked | published | overridden | false_positive_override | qa_unavailable
  result                TEXT NOT NULL,
  fix_attempt           INTEGER NOT NULL DEFAULT 1, -- 1 + blocked runs since the slug last went live
  qa_prompt_version     TEXT,                      -- e.g. qa-prompt.md@1a2b3c4
  qa_rules_version      TEXT,                      -- e.g. qa-rules.md@1a2b3c4
  -- ok | skipped_no_key | unavailable | override | reused (false-positive re-submit, no new QA call)
  qa_status             TEXT NOT NULL DEFAULT 'ok',
  false_positives       TEXT NOT NULL DEFAULT '[]', -- JSON [{index, id, where, reason}]
  warnings_acknowledged INTEGER NOT NULL DEFAULT 0, -- 1: published with warnings shown on the form
  html_sha256           TEXT,
  model                 TEXT,
  duration_ms           INTEGER,
  input_tokens          INTEGER,
  output_tokens         INTEGER,
  cost_usd              REAL,
  error                 TEXT
);
CREATE INDEX IF NOT EXISTS qa_runs_slug_time ON qa_runs (shop_slug, timestamp);
CREATE INDEX IF NOT EXISTS qa_runs_time ON qa_runs (timestamp);
