CREATE TABLE IF NOT EXISTS ai_keys (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  project_label TEXT,
  encrypted_key TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  last4 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'healthy' CHECK(status IN ('healthy','cooling','disabled')),
  cooldown_until TEXT,
  rpm_used INTEGER NOT NULL DEFAULT 0,
  rpm_window_start TEXT,
  rpd_used INTEGER NOT NULL DEFAULT 0,
  rpd_day_bucket TEXT,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  last_error_class TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ai_keys_status_cooldown ON ai_keys(status,cooldown_until);
CREATE INDEX IF NOT EXISTS idx_ai_keys_last_used ON ai_keys(last_used_at);

-- Rebuild executions to extend its status CHECK constraint without disturbing child-table references.
CREATE TABLE executions_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  branch TEXT,
  confidence REAL,
  instruction TEXT NOT NULL,
  topic TEXT,
  chapter TEXT,
  status TEXT NOT NULL CHECK(status IN ('queued','running','waiting_review','completed','failed','cancelled','paused_quota')),
  progress INTEGER NOT NULL DEFAULT 0 CHECK(progress BETWEEN 0 AND 100),
  priority TEXT NOT NULL DEFAULT 'normal',
  requested_count INTEGER,
  publish_to_telegram INTEGER NOT NULL DEFAULT 0,
  create_google_doc INTEGER NOT NULL DEFAULT 0,
  scheduled_for TEXT,
  router_output_json TEXT,
  error_code TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at TEXT,
  completed_at TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resume_at TEXT
);
INSERT INTO executions_new (id,user_id,branch,confidence,instruction,topic,chapter,status,progress,priority,requested_count,publish_to_telegram,create_google_doc,scheduled_for,router_output_json,error_code,error_message,created_at,started_at,completed_at,updated_at)
SELECT id,user_id,branch,confidence,instruction,topic,chapter,status,progress,priority,requested_count,publish_to_telegram,create_google_doc,scheduled_for,router_output_json,error_code,error_message,created_at,started_at,completed_at,updated_at FROM executions;
DROP TABLE executions;
ALTER TABLE executions_new RENAME TO executions;
CREATE INDEX IF NOT EXISTS idx_executions_user_created ON executions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_executions_status ON executions(status);
CREATE INDEX IF NOT EXISTS idx_executions_paused_resume ON executions(status,resume_at);
