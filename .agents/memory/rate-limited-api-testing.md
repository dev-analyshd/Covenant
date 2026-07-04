---
name: Testing rate-limited APIs locally
description: How to run heavy integration/adversarial test scripts against an API that has its own per-IP rate limiting, without permanently loosening production limits.
---

When an API server enforces per-IP rate limits (e.g. `express-rate-limit`), a test script that fires many requests in quick succession from the same IP will trip those limits and produce false-negative test failures that look like app bugs but are actually just the limiter doing its job against the test harness itself.

**Why:** In Covenant, `test-onchain.mjs` failed ~40 tests with "Too many requests" errors purely because it ran faster than the 10-requests/15-min prove limiter and the 150-requests/15-min general limiter allowed — not because of any real defect.

**How to apply:**
- Give each rate limiter a dev-only env var override (e.g. `PROVE_RATE_LIMIT`, `GENERAL_RATE_LIMIT`) that parses an integer from `process.env` and falls back to the safe production default if unset/invalid. Do not remove or bypass the limiter itself.
- Before a heavy test run, temporarily set the override env var(s) high via the environment-secrets mechanism, rebuild, and restart the server workflow (in-memory rate-limit counters reset on restart).
- After the test run, delete the override env vars and restart again so production defaults are restored — do not leave loosened limits in the shared/production environment.
