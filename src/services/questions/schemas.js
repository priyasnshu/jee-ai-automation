import { z } from 'zod';

export const SCIENTIFIC_DIAGRAM_TYPES = Object.freeze([
  'inclined_plane','pulley','circuit','ray_optics','lens','mirror','geometry','vector','projectile',
  'graph','coordinate_system','electric_field','thermodynamics','molecule','chemical_reaction',
  'spring','pendulum','wave','free_body_diagram'
]);

export const SubquestionSchema = z.object({
  label: z.string().trim().max(40).nullable().default(null),
  question_text: z.string().trim().min(1).max(10000),
  answer: z.string().trim().max(4000).nullable().default(null),
  solution_text: z.string().trim().max(12000).nullable().default(null)
}).strict();

export const QuestionCandidateSchema = z.object({
  external_number: z.string().trim().max(80).nullable().default(null),
  page_start: z.number().int().positive(),
  page_end: z.number().int().positive(),
  question_text: z.string().trim().min(3).max(20000),
  options: z.array(z.string().trim().min(1).max(2000)).max(8).default([]),
  answer: z.string().trim().max(2000).nullable().default(null),
  subquestions: z.array(SubquestionSchema).max(30).default([]),
  latex_text: z.string().trim().max(20000).nullable().default(null),
  solution_text: z.string().trim().max(20000).nullable().default(null),
  subject: z.enum(['physics','chemistry','mathematics','other']).default('other'),
  question_type: z.enum(['mcq_single','mcq_multiple','numerical','integer','assertion_reason','subjective','match_following','comprehension','unknown']).default('unknown'),
  needs_diagram_hint: z.boolean().default(false),
  confidence: z.number().min(0).max(1).default(0.7),
  issues: z.array(z.string().trim().min(1).max(500)).max(20).default([])
}).strict().superRefine((value, ctx) => {
  if (value.page_end < value.page_start) ctx.addIssue({ code: 'custom', path: ['page_end'], message: 'page_end must be >= page_start' });
  if (value.options.length === 1) ctx.addIssue({ code: 'custom', path: ['options'], message: 'A single option is not a valid MCQ option set.' });
  if (new Set(value.options.map(option => option.toLowerCase())).size !== value.options.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Duplicate options detected.' });
});

export const ExtractionResponseSchema = z.object({ questions: z.array(QuestionCandidateSchema).max(1000) }).strict();
export const ReconciliationResponseSchema = z.object({
  questions: z.array(QuestionCandidateSchema).max(1000),
  decisions: z.array(z.object({
    action: z.enum(['kept','merged','added','rejected']),
    reason: z.string().trim().min(1).max(1000),
    source_candidate_ids: z.array(z.string()).max(20)
  })).max(1000)
}).strict();

export const DiagramDetectionSchema = z.object({
  results: z.array(z.object({
    question_index: z.number().int().nonnegative(),
    needs_diagram: z.boolean(),
    diagram_type: z.enum([...SCIENTIFIC_DIAGRAM_TYPES, 'other']).nullable(),
    reason: z.string().trim().max(1000),
    required_labels: z.array(z.string().trim().min(1).max(100)).max(30)
  })).max(1000)
}).strict();

export const QuestionAuditSchema = z.object({
  results: z.array(z.object({
    question_index: z.number().int().nonnegative(),
    status: z.enum(['verified','needs_review','rejected']),
    issues: z.array(z.string().trim().min(1).max(500)).max(20),
    confidence: z.number().min(0).max(1)
  })).max(1000)
}).strict();

export const DuplicateAdjudicationSchema = z.object({
  results: z.array(z.object({
    pair_index: z.number().int().nonnegative(),
    duplicate: z.boolean(),
    confidence: z.number().min(0).max(1),
    reason: z.string().trim().min(1).max(1000)
  })).max(200)
}).strict();

export const ExtractionV2QuestionSchema = z.object({
 id:z.string().max(100).nullable().default(null),
 source:z.object({pdf:z.string().max(500),pages:z.array(z.number().int().positive()).min(1).max(20)}).strict(),
 subject:z.enum(['physics','chemistry','mathematics','other']).default('other'),
 chapter:z.string().max(500).nullable().default(null),topic:z.string().max(500).nullable().default(null),
 type:z.enum(['single_mcq','multi_mcq','integer','numerical','subjective']),
 statement_latex:z.string().max(30000).default(''),statement_plain:z.string().max(30000).default(''),
 options:z.array(z.string().max(3000)).max(8).default([]),
 figure_refs:z.array(z.object({label:z.string().max(100).nullable().default(null),page:z.number().int().positive(),box_2d:z.tuple([z.number(),z.number(),z.number(),z.number()]),description:z.string().max(1000).default('')}).strict()).max(20).default([]),
 teacher_answer:z.string().max(4000).nullable().default(null),teacher_solution_latex:z.string().max(12000).nullable().default(null),
 solved_answer:z.string().max(4000).nullable().default(null),answer_source:z.enum(['teacher','solved']).nullable().default(null),
 per_field_confidence:z.record(z.string(),z.number().min(0).max(1)).default({}),flags:z.array(z.string().max(300)).max(40).default([]),
 reconstructed_stem:z.string().max(20000).nullable().default(null),hinglish_original:z.string().max(20000).nullable().default(null),
 english_translation:z.string().max(20000).nullable().default(null),external_number:z.string().max(80).nullable().default(null),
 supersedes_question_id:z.string().max(100).nullable().default(null),
 teacher_markings:z.array(z.object({type:z.enum(['tick','circle','correction','strike_through','other']),target:z.string().max(1000),text:z.string().max(2000).nullable().default(null)}).strict()).max(30).default([])
}).strict().superRefine((q,ctx)=>{
 if(q.answer_source==='teacher'&&!q.teacher_answer)ctx.addIssue({code:'custom',path:['teacher_answer'],message:'Teacher source requires teacher_answer'});
 if(q.answer_source==='solved'&&!q.solved_answer)ctx.addIssue({code:'custom',path:['solved_answer'],message:'Solved source requires solved_answer'});
 if(q.reconstructed_stem&&!q.flags.includes('reconstructed_stem'))ctx.addIssue({code:'custom',path:['flags'],message:'Reconstructed stem must be flagged'});
});
