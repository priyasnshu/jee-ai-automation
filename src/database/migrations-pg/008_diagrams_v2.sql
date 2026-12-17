ALTER TABLE diagrams ADD COLUMN render_mode TEXT DEFAULT 'svg_redraw';
ALTER TABLE diagrams ADD COLUMN box_2d_json TEXT;
ALTER TABLE diagrams ADD COLUMN crop_path TEXT;
ALTER TABLE diagrams ADD COLUMN cleaned_crop_path TEXT;
ALTER TABLE diagrams ADD COLUMN ocr_labels_json TEXT;
ALTER TABLE diagrams ADD COLUMN edge_overlap_score REAL;
ALTER TABLE diagrams ADD COLUMN label_loss_flags_json TEXT;\n