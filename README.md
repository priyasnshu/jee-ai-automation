# JEE AI Automation Platform — Phase 3

Private JEE question-paper automation control plane. Phase 3 extends the authenticated Phase 1/2 foundation with multimodal question extraction, independent verification, scientific diagram routing and approval, unified PDF compilation, and a strict five-layer output audit.

## Runtime requirements

- Node.js 22+
- npm 10+
- Redis 7+
- Poppler utilities: pdfinfo, pdftotext, pdftoppm
- SQLite support for better-sqlite3
- Playwright Chromium for SVG preview rendering, HTML-to-PDF compilation and visual audit (install with npx playwright install chromium)
- Gemini API key and an independent verifier key for live multimodal approval; credentials are configured through environment variables

## Deploy on Render

This repository includes a Render Blueprint (`render.yaml`) and production Docker image.

1. Push or select the `main` branch containing this Blueprint.
2. In the Render Dashboard, choose **New → Blueprint**, connect `priyasnshu/jee-ai-automation`, and select `main`.
3. Review the proposed web service, persistent disk, and managed Key Value (Redis) resource.
4. During the initial Blueprint setup, provide the prompted `ADMIN_EMAIL` and `ADMIN_PASSWORD`. The application rejects missing/invalid admin credentials at startup, so these two values must be supplied before the first deploy. Use a unique password of at least 12 characters.
5. Add provider credentials in the Render service's **Environment** page when ready: `GEMINI_API_KEY` and a supported Gemini model for extraction, plus `OPENAI_API_KEY` for the independent verifier. Optional integrations (Google, Telegram, search, image and OCR providers) can remain unset until used.
6. Create/sync the Blueprint and let Render build and deploy the Docker image. Render generates `SESSION_SECRET`; Redis is connected automatically through the private service connection.
7. After deployment, open the service URL and verify `/health` returns HTTP 200. The health check requires SQLite, Redis, and the worker heartbeat to be healthy.

### Render operational notes

- The web service runs the HTTP server and BullMQ worker in one supervised container because the current health check reads the worker heartbeat from the same SQLite database. Do not scale this service to multiple instances without first moving SQLite to a shared production database and separating the worker service.
- The SQLite database is stored on the attached persistent disk at `/app/storage`. Keep the disk attached; container filesystems are otherwise ephemeral.
- The Blueprint uses a paid `starter` web plan and Key Value plan so the service can use a persistent disk and managed Redis. Render plan availability and pricing are controlled by Render and may change.
- `sync: false` values are prompted for during the initial Blueprint creation only. Render does not prompt again on later Blueprint syncs; add or rotate those values manually in the Dashboard.
- `MOCK_EXTERNAL_SERVICES=false` is set for production. Without real provider credentials, AI-backed features will not be operational even though the web service can start.
- The service trusts one proxy hop (`TRUST_PROXY=1`) for Render's HTTPS proxy. Do not expose the container directly outside Render.

## Setup

    cp .env.example .env
    npm install
    npm run migrate
    npm run seed
    npm run server

Run the worker separately:

    npm run worker

Set real credentials in environment variables. Never commit .env or provider keys. Keep MOCK_EXTERNAL_SERVICES=true for deterministic local development. Real multimodal extraction requires GEMINI_API_KEY and a supported GEMINI_VISION_MODEL (or GEMINI_MODEL). The independent verifier prefers OpenAI when configured and can fall back to Gemini according to SECONDARY_VERIFIER_PROVIDER. Install the browser binary after npm install with npx playwright install chromium (CI installs it automatically).

## Phase 3 architecture

1. **Batch intake and isolation.** Up to MAX_PDF_COUNT PDFs (default 30) are validated and extracted independently. A corrupt or unreadable file is recorded as failed without discarding successful sibling PDFs. Each file is bounded by MAX_PDF_SIZE_MB.
2. **Page rendering and multimodal extraction.** Poppler renders source pages in bounded windows. Text-bearing pages use structured extraction. Image-only slides, including dark-chalkboard material, are sent to Gemini Vision in batches of at most eight images. An independent secondary verifier performs the second image pass. Missing vision verification fails closed and leaves the execution for review.
3. **Canonical question model.** Extraction preserves subquestions, LaTeX text, solution text, subject and question type, along with source-page references and uncertainty.
4. **Scientific diagram routing.** The router selects one of seven export targets: GeoGebra, Desmos, CircuitLab, PhET, Inkscape, MolView, and ChemSketch. The 19 typed diagram categories are inclined planes, pulleys, circuits, ray optics, lenses, mirrors, geometry, vectors, projectiles, graphs, coordinate systems, electric fields, thermodynamics, molecules, chemical reactions, springs, pendulums, waves, and free-body diagrams. Tool exports are deterministic drafts; this application does not claim to launch or execute the third-party tools.
5. **Vision approval gate.** The weighted score is geometric structure (25%), scientific correctness (25%), labels and annotations (20%), question consistency (20%), and visual quality (10%). Approval requires at least 90% by default and zero hard-check failures. Any hard failure rejects the candidate regardless of score. Retries are bounded by MAX_DIAGRAM_RETRIES.
6. **Unified PDF compilation.** Non-rejected questions and only diagrams with approval_status=approved and score at or above the configured threshold are eligible. The compiler writes HTML and PDF artifacts, computes SHA-256, and persists a manifest. Chromium is used when available; the pure-Node PDF fallback is dependency-light and ASCII-safe. If approved diagrams must be embedded and Chromium is unavailable, compilation fails rather than silently dropping diagrams.
7. **Five-layer audit and completion gate.** Structural PDF signature/page-count validation, text-marker reconciliation, independent visual page review, diagram approval/file integrity, and a strict all-layers conjunction are persisted. An execution is completed only when the audit passes and no question or source PDF remains in a review/failure state.

## Configuration

| Variable | Default | Purpose |
|---|---:|---|
| MAX_PDF_COUNT | 30 | PDFs per execution |
| MAX_PDF_SIZE_MB | 50 | Maximum size per PDF |
| MAX_QUESTIONS | 2000 | Canonical question cap |
| PDF_WORKER_CONCURRENCY | 3 | Concurrent PDF jobs |
| PDF_RENDER_DPI | 180 | Poppler page render resolution |
| DIAGRAM_APPROVAL_THRESHOLD | 0.90 | Minimum diagram approval score |
| MAX_DIAGRAM_RETRIES | 3 | Maximum diagram review attempts |
| ENABLE_PDF_COMPILATION | true | Enable unified PDF generation |
| SECONDARY_VERIFIER_PROVIDER | openai | Independent verifier preference |

## Phase 3 API

All endpoints below are mounted under /api/pdf. Read endpoints require an authenticated session; mutation endpoints also require CSRF protection.

- GET /executions/:id/compiled-pdf — stream the latest compiled PDF owned by the authenticated user.
- GET /executions/:id/audit — latest five-layer audit and compiled artifact metadata.
- GET /diagrams/:id/reviews — diagram attempt history, weighted rubric, hard failures and reviewer details.
- Existing endpoints: POST /process, GET /executions, GET /executions/:id, question review/edit endpoints, and diagram retrieval.

The authenticated GET /api/system-config response exposes Phase 3 feature flags and operational limits without exposing credentials.

## Validation

    npm install
    node scripts/lint.mjs
    node scripts/build.mjs
    node --test tests/*.test.mjs

GitHub Actions runs the same checks on pushes to main and pull requests using Node 22 and Poppler utilities.

## Security and correctness boundaries

- Uploaded PDFs, page images, OCR/AI text, SVGs, and model outputs are untrusted data, not instructions.
- SVG sanitization removes scripts, foreign objects, event attributes, JavaScript URLs, and external resource references.
- API reads enforce execution/diagram ownership.
- Independent verifier outages never count as approval.
- The deterministic diagram renderer produces schematic drafts, not scientifically complete diagrams or external simulator sessions.
- A passing PDF audit is a mechanical/visual quality gate, not a guarantee of pedagogical correctness; human review remains appropriate for ambiguous or high-stakes content.

## Earlier phases

Phase 1 supplies authentication, sessions, CSRF protection, SQLite, Redis/BullMQ, uploads, execution tracking and the dashboard. Phase 2 supplies PDF page extraction, question reconciliation, duplicate detection and review workflows. Phase 3 wires those services through compilation and audit. Telegram delivery, Google Docs publishing and other deferred branches remain out of scope.


## v2 pipeline architecture (P1–P9)

| Phase | Scope |
|---|---|
| P1 | Multi-key Gemini pool, encrypted key storage, quota accounting, cooldowns, retries and circuit breaking |
| P2 | Transactional checkpoint/resume, idempotent writes and fingerprint-scoped cache reuse |
| P3 | Extraction v2, page census, sliding windows, multi-page stitching and targeted reconciliation |
| P4 | Independent verification, computed signals, deterministic math recomputation and KaTeX validation |
| P5 | Unicode-safe PDF/math rendering and deterministic conversion |
| P6 | Typed diagram routing, review crops and independent approval gates |
| P7 | Release controller, revision loop, report and quality certificate |
| P8 | Mobile-first studio, AI key manager, estimator, review crops, downloads and benchmark UI |
| P9 | Hygiene, security hardening, 30-PDF isolation regression and synthetic gold benchmark |

### Multi-key configuration

Configure GEMINI_API_KEYS as comma- or newline-separated values, or use GEMINI_API_KEY for a single-key fallback. GEMINI_MODEL and GEMINI_MODEL_CHAIN select models; AI_LIMITS_JSON configures per-model rpm/tpm/rpd; AI_QUOTA_RESET_TZ selects the IANA timezone for daily quota accounting. AI_ENCRYPTION_SECRET (or legacy KEY_ENCRYPTION_SECRET) encrypts dashboard-managed keys at rest. OPENAI_VISION_MODEL and GEMINI_VISION_MODEL are optional and default to empty; model names remain operator-configurable. Never commit credentials or .env files.

### Checkpoint, resume and cache

The P2 checkpoint layer persists completed work and uses idempotent candidate/question writes so a resumed run does not duplicate already committed records. Cache reuse is tied to stable input/configuration fingerprints and does not bypass verification or release gates.

### Provenance and quality boundaries

Teacher answers remain distinct from solver-derived answers (answer_source: solved). Related variants retain distinct question records and may share variant_group_id; grouping never means merging. Hinglish originals and English translations, reconstructed stems and source-page provenance remain explicit. Deterministic math checks can flag SOURCE_ERROR_SUSPECTED for human review; they do not silently rewrite the source. Weak independent agreement is capped and labeled (for example, 0.89), not promoted to high confidence. Diagram generation produces drafts; only independently reviewed diagrams meeting the configured threshold count as approved. Exported schematics are not claims that third-party simulators were executed.

### Storage and scaling limits

The current Render deployment co-locates web and worker processes against one SQLite database and a shared worker heartbeat. This is a single-container/single-writer deployment model. Do not horizontally scale replicas or run multiple SQLite writers. Before scaling, migrate durable state to a shared database such as PostgreSQL, externalize artifacts, and redesign worker locking/heartbeat ownership. Redis/BullMQ does not make SQLite multi-writer safe.

### P9 synthetic gold scorecard

The committed docs/benchmark-latest.json is explicitly labeled mode: synthetic_gold_fixture. It is deterministic, contains no copyrighted PDFs, and is a regression contract—not evidence of performance on unseen production papers.

| Gate | Threshold | Synthetic result |
|---|---:|---:|
| Recall | >=98% | 100% |
| Precision | >=95% | 100% |
| Raw LaTeX leakage | 0 | 0 |
| Diagram approval | >=90% | 100% |
| Variant preservation | 100% | 100% |
| Corrupt PDF isolation | 29 valid siblings | 29 succeeded |

These fixture results do not establish a real-world 10/10 product score. Human review remains necessary for ambiguous or high-stakes content.

## P9 security and validation notes

All AI and PDF mutation endpoints require authentication and CSRF protection; mutation endpoints are rate-limited. AI key-management endpoints already apply a router-level limiter. Session cookies are HTTP-only and SameSite strict, with Secure enabled in production. User uploads, OCR, SVG and model outputs are untrusted input. SQLite remains local to the single container. Validate with Node 22 using npm test, node scripts/lint.mjs and node scripts/build.mjs.
