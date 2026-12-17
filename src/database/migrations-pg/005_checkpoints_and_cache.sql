CREATE TABLE IF NOT EXISTS pipeline_work_units (
 id TEXT PRIMARY KEY, execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
 file_id TEXT NOT NULL REFERENCES uploaded_files(id) ON DELETE CASCADE, page_batch_key TEXT NOT NULL,
 stage TEXT NOT NULL, prompt_version TEXT NOT NULL, model TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','completed','failed')),
 cache_key TEXT, raw_output_json TEXT, parsed_output_json TEXT, error_message TEXT,
 started_at TEXT, completed_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(execution_id,file_id,page_batch_key,stage,prompt_version,model)
);
CREATE INDEX IF NOT EXISTS idx_pipeline_work_units_resume ON pipeline_work_units(execution_id,status);
CREATE INDEX IF NOT EXISTS idx_pipeline_work_units_cache ON pipeline_work_units(cache_key);
CREATE TABLE IF NOT EXISTS ai_response_cache (
 cache_key TEXT PRIMARY KEY, stage TEXT NOT NULL, prompt_version TEXT NOT NULL, model TEXT NOT NULL,
 raw_output_json TEXT NOT NULL, parsed_output_json TEXT NOT NULL, hit_count INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_hit_at TEXT
);
ALTER TABLE executions ADD COLUMN slow_mode INTEGER NOT NULL DEFAULT 0;
ALTER TABLE executions ADD COLUMN estimate_json TEXT;\n