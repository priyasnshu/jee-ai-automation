ALTER TABLE pdf_pages ADD COLUMN image_path TEXT;
ALTER TABLE pdf_pages ADD COLUMN render_dpi INTEGER;
ALTER TABLE pdf_pages ADD COLUMN page_type TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE pdf_pages ADD COLUMN vision_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE questions ADD COLUMN subject TEXT;
ALTER TABLE questions ADD COLUMN question_type TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE questions ADD COLUMN subquestions_json TEXT;
ALTER TABLE questions ADD COLUMN solution_text TEXT;
ALTER TABLE questions ADD COLUMN latex_text TEXT;
ALTER TABLE questions ADD COLUMN verifier_provider TEXT;
ALTER TABLE questions ADD COLUMN verifier_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE questions ADD COLUMN diagram_engine TEXT;
ALTER TABLE questions ADD COLUMN diagram_spec_json TEXT;
ALTER TABLE questions ADD COLUMN diagram_approval_score REAL;
ALTER TABLE diagrams ADD COLUMN engine TEXT;
ALTER TABLE diagrams ADD COLUMN spec_json TEXT;
ALTER TABLE diagrams ADD COLUMN svg_path TEXT;
ALTER TABLE diagrams ADD COLUMN png_path TEXT;
ALTER TABLE diagrams ADD COLUMN approval_score REAL;
ALTER TABLE diagrams ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE diagrams ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE diagrams ADD COLUMN tool_export_json TEXT;
CREATE TABLE IF NOT EXISTS diagram_reviews (
 id TEXT PRIMARY KEY,
 diagram_id TEXT NOT NULL REFERENCES diagrams(id) ON DELETE CASCADE,
 question_id TEXT REFERENCES questions(id) ON DELETE SET NULL,
 execution_id TEXT REFERENCES executions(id) ON DELETE CASCADE,
 attempt_number INTEGER NOT NULL CHECK(attempt_number >= 1),
 reviewer_provider TEXT NOT NULL,
 reviewer_model TEXT,
 score REAL CHECK(score IS NULL OR (score >= 0 AND score <= 1)),
 rubric_json TEXT,
 hard_check_failures_json TEXT,
 critique TEXT,
 decision TEXT NOT NULL CHECK(decision IN ('approved','retry','needs_review','rejected')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_diagram_reviews_diagram_created ON diagram_reviews(diagram_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_diagram_reviews_execution ON diagram_reviews(execution_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_diagram_reviews_question ON diagram_reviews(question_id);
CREATE TABLE IF NOT EXISTS compiled_pdfs (
 id TEXT PRIMARY KEY,
 execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
 file_path TEXT NOT NULL,
 html_path TEXT,
 sha256 TEXT,
 page_count INTEGER NOT NULL DEFAULT 0 CHECK(page_count >= 0),
 question_count INTEGER NOT NULL DEFAULT 0 CHECK(question_count >= 0),
 diagram_count INTEGER NOT NULL DEFAULT 0 CHECK(diagram_count >= 0),
 manifest_json TEXT,
 qa_status TEXT NOT NULL DEFAULT 'pending' CHECK(qa_status IN ('pending','passed','failed','needs_review')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_compiled_pdfs_execution_created ON compiled_pdfs(execution_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_compiled_pdfs_qa_status ON compiled_pdfs(qa_status);
CREATE TABLE IF NOT EXISTS pdf_audits (
 id TEXT PRIMARY KEY,
 compiled_pdf_id TEXT NOT NULL REFERENCES compiled_pdfs(id) ON DELETE CASCADE,
 execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
 structural_ok INTEGER NOT NULL DEFAULT 0 CHECK(structural_ok IN (0,1)),
 content_reconciled INTEGER NOT NULL DEFAULT 0 CHECK(content_reconciled IN (0,1)),
 visual_ok INTEGER NOT NULL DEFAULT 0 CHECK(visual_ok IN (0,1)),
 diagrams_ok INTEGER NOT NULL DEFAULT 0 CHECK(diagrams_ok IN (0,1)),
 completion_gate_passed INTEGER NOT NULL DEFAULT 0 CHECK(completion_gate_passed IN (0,1)),
 overall_score REAL CHECK(overall_score IS NULL OR (overall_score >= 0 AND overall_score <= 1)),
 issues_json TEXT,
 report_json TEXT,
 status TEXT NOT NULL CHECK(status IN ('passed','failed','needs_review')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_pdf_audits_compiled_created ON pdf_audits(compiled_pdf_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pdf_audits_execution_created ON pdf_audits(execution_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pdf_audits_status ON pdf_audits(status);\n