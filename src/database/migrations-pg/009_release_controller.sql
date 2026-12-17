CREATE TABLE IF NOT EXISTS release_reports (
  id TEXT PRIMARY KEY,
  execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
  rounds_run INTEGER NOT NULL DEFAULT 0 CHECK(rounds_run BETWEEN 0 AND 3),
  status TEXT NOT NULL CHECK(status IN ('released','needs_review','blocked')),
  threshold REAL NOT NULL CHECK(threshold >= 0 AND threshold <= 1),
  metrics_json TEXT NOT NULL DEFAULT '{}',
  rounds_history_json TEXT NOT NULL DEFAULT '[]',
  quarantined_ids_json TEXT NOT NULL DEFAULT '[]',
  source_error_notes_json TEXT NOT NULL DEFAULT '[]',
  independence_level TEXT,
  models_used_json TEXT NOT NULL DEFAULT '[]',
  report_path TEXT,
  certificate_path TEXT,
  needs_review_pdf_path TEXT,
  answer_key_path TEXT,
  draft_watermark INTEGER NOT NULL DEFAULT 0 CHECK(draft_watermark IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_release_reports_execution_created ON release_reports(execution_id,created_at DESC);\n