CREATE TABLE IF NOT EXISTS ai_keys (
  id TEXT PRIMARY KEY, label TEXT NOT NULL, project_label TEXT, encrypted_key TEXT NOT NULL,
  iv TEXT NOT NULL, auth_tag TEXT NOT NULL, last4 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'healthy' CHECK(status IN ('healthy','cooling','disabled')),
  cooldown_until TEXT, rpm_used INTEGER NOT NULL DEFAULT 0, rpm_window_start TEXT,
  rpd_used INTEGER NOT NULL DEFAULT 0, rpd_day_bucket TEXT,
  consecutive_errors INTEGER NOT NULL DEFAULT 0, last_error_class TEXT, last_used_at TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_keys_status_cooldown ON ai_keys(status,cooldown_until);
CREATE INDEX IF NOT EXISTS idx_ai_keys_last_used ON ai_keys(last_used_at);

-- Keep the existing executions table identity so PostgreSQL child-table foreign keys remain valid.
ALTER TABLE executions ADD COLUMN IF NOT EXISTS resume_at TEXT;
ALTER TABLE executions DROP CONSTRAINT IF EXISTS executions_status_check;
ALTER TABLE executions ADD CONSTRAINT executions_status_check
 CHECK(status IN ('queued','running','waiting_review','completed','failed','cancelled','paused_quota'));
