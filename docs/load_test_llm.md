# LLM-enabled Load Test

Generated: 2026-12-14T17:03:45.767Z · Gemini env vars loaded into test server: 3 (values never printed) · Per-IP chat rate limit raised on the test server only (RATE_LIMIT_MAX=100000) so pipeline/LLM capacity is measured; production defaults unchanged.
Each virtual user = 1 simultaneous POST with a distinct x-forwarded-for; questions are open-ended (LLM path). Success = HTTP 200 + non-blank reply. Fallback = deterministic extractive/error/no-data/timeout mode (LLM throttled/timed out/unavailable).

| Users | Success | Success rate | Fallback | Fallback rate | p50 | p95 | Max | Answer modes |
|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 10 | 10/10 | 100.0% | 0 | 0.0% | 3116ms | 6285ms | 6285ms | {"llm":5,"entity":5} |
| 30 | 30/30 | 100.0% | 0 | 0.0% | 92ms | 3935ms | 3937ms | {"llm":15,"entity":15} |
