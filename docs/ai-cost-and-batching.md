# AI cost and PDF batching

## Strategy comparison

| Strategy | Advantages | Trade-offs |
|---|---|---|
| Native PDF input | Fewer transformations; provider interprets text and visuals | Provider page limits, file handling, token accounting and large retry payloads vary |
| Page-image batches (up to 8) | Bounded payloads, predictable retries, reusable page-level outputs | Rendering/storage overhead; image tokens may cost more than text |
| Context caching | Reuses stable prompt/context prefixes where eligible | Model, region, TTL and minimum-token restrictions; cached input is not necessarily free |
| Gemini Batch API | Asynchronous throughput and potentially lower unit pricing | Not interactive; batch quotas, latency and result reconciliation required |

## Application policy

- Split extraction into deterministic batches of at most eight pages.
- Hash image bytes when available, otherwise page text. Include stage, prompt version and model in cache identity.
- Persist raw and parsed outputs. Keep execution checkpoints separate from cross-execution response cache.
- Candidate persistence and checkpoint completion share a SQLite transaction. Canonical questions require a stable unique key and transactional insert.
- Exactly-once provider execution cannot be guaranteed if a process dies after provider acceptance but before the response is durably stored. Once a successful response is committed, replay is free.

## Free and paid tiers

Gemini free and paid tiers differ in model access, requests per minute, tokens per minute, requests per day and batch eligibility. These limits change and vary by project and region. Configure AI_LIMITS_JSON from actual project quota rather than hard-coding published values. The estimator uses remaining daily request quota and cooling/disabled key state; it is a planning estimate, not a provider guarantee.

Slow mode paces requests for long jobs. When estimated calls exceed remaining daily capacity, schedule across quota resets. Verify current pricing, context-cache eligibility and Batch API terms against official Gemini documentation before forecasting spend.

## Operations

1. Bump prompt versions when extraction semantics change.
2. Monitor cache hit rate, checkpoint states, quota pauses and latency.
3. Maintain headroom below configured daily limits.
4. Never log API keys or raw secrets.
