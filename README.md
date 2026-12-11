# JEE AI Automation Platform — Phase 3

Private JEE question-paper automation control plane. Phase 3 extends the authenticated Phase 1/2 foundation with multimodal question extraction, independent verification, scientific diagram routing and approval, unified PDF compilation, and a strict five-layer output audit.

## Runtime requirements

- Node.js 22+
- npm 10+
- Redis 7+
- Poppler utilities: pdfinfo, pdftotext, pdftoppm
- SQLite support for better-sqlite3
- Playwright Chromium for SVG preview rendering, HTML-to-PDF compilation and visual audit (install with npx playwright install chromium)\n- Gemini API key and an independent verifier key for live multimodal approval; credentials are configured through environment variables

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
