ALTER TABLE questions ADD COLUMN verification_signals_json TEXT;
ALTER TABLE questions ADD COLUMN verification_score REAL;
ALTER TABLE questions ADD COLUMN independence_level TEXT;
ALTER TABLE questions ADD COLUMN source_error_note TEXT;
ALTER TABLE executions ADD COLUMN independence_level TEXT;
CREATE INDEX IF NOT EXISTS idx_questions_verification_status ON questions(status,verification_score);
CREATE INDEX IF NOT EXISTS idx_questions_independence ON questions(independence_level);\n