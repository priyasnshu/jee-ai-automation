ALTER TABLE pdf_pages ADD COLUMN page_class TEXT;
ALTER TABLE questions ADD COLUMN statement_latex TEXT;
ALTER TABLE questions ADD COLUMN statement_plain TEXT;
ALTER TABLE questions ADD COLUMN figure_refs_json TEXT;
ALTER TABLE questions ADD COLUMN teacher_answer TEXT;
ALTER TABLE questions ADD COLUMN teacher_solution_latex TEXT;
ALTER TABLE questions ADD COLUMN solved_answer TEXT;
ALTER TABLE questions ADD COLUMN answer_source TEXT;
ALTER TABLE questions ADD COLUMN per_field_confidence_json TEXT;
ALTER TABLE questions ADD COLUMN flags_json TEXT;
ALTER TABLE questions ADD COLUMN reconstructed_stem TEXT;
ALTER TABLE questions ADD COLUMN hinglish_original TEXT;
ALTER TABLE questions ADD COLUMN english_translation TEXT;
ALTER TABLE questions ADD COLUMN variant_group_id TEXT;
ALTER TABLE questions ADD COLUMN supersedes_question_id TEXT;
CREATE INDEX IF NOT EXISTS idx_questions_variant_group ON questions(variant_group_id);
CREATE INDEX IF NOT EXISTS idx_pdf_pages_class ON pdf_pages(file_id,page_class,page_number);
ALTER TABLE questions ADD COLUMN teacher_markings_json TEXT;\n