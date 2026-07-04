---
name: Regulator-session-gated test scripts
description: A test script that calls a session-token-gated route without logging in first will fail every assertion on that route, mimicking an app bug.
---

Routes protected by a two-tier auth pattern (raw API key only valid for a `/login` endpoint, all other routes require the short-lived session token minted by that login) will reject every call from a test script that doesn't first call login and pass the returned token as a bearer header.

**Why:** In Covenant, `adversarial-e2e-test.mjs` reported 5/5 failures on `/api/export/sar` and `/api/export/str` with "Regulator session required — POST /api/regulator/login first." This looked like a broken export feature, but the test script simply never called `/api/regulator/login`. In dev, `ALLOW_DEV_AUTH_BYPASS=true` lets login succeed with no real `REGULATOR_API_KEY` configured.

**How to apply:**
- Before writing assertions against a session-gated route, trace its middleware chain to confirm whether it needs a raw key or a session token, and where the token-minting endpoint lives.
- Add a login/setup step at the top of the relevant test block, extract the token from the response body, and thread it through as an `Authorization: Bearer <token>` header on every gated call — including negative-path tests (a "no token" test should live alongside authenticated ones, not replace them).
- Once auth was correctly wired for Covenant, this pattern also surfaced a genuine bug (unrelated to auth): passing a non-array `settlements` body caused an unhandled `TypeError` from calling `.filter()` on a string, returned as a raw 500-shaped error instead of a clean 400 — a reminder that fixing the auth path in a test can also unblock real bug-hunting on gated routes.
