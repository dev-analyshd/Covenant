---
name: Covenant auth dev bypass
description: How all three auth levels (API, admin, regulator) are bypassed in dev mode for demo/judge access
---

## Rule

All three auth middleware functions require TWO conditions for dev bypass:
1. `NODE_ENV !== "production"`
2. `ALLOW_DEV_AUTH_BYPASS === "true"` (env var set via setEnvVars in shared env)

Without both, admin and regulator routes return 503.

**Why:** NODE_ENV alone is unsafe — a misconfigured cloud deployment without NODE_ENV=production would silently expose privileged routes. The explicit flag makes bypass intentional.

## How to apply
- Demo/judge: `ALLOW_DEV_AUTH_BYPASS=true` in shared env (already set)
- Production: `NODE_ENV=production` blocks bypass regardless of flag
- requireApiKey: still passes through when API_KEY unset + non-prod (no flag needed)
- requireAdminKey / requireRegulatorKey: need BOTH conditions; both audit-log bypass

## ASP deposit validation hardened in same session
- asset: strict whitelist USDC | EURC | PYUSD | XLM
- usdAmount: finite, >0, ≤1,000,000,000
- nullifier: regex /^(0x)?[0-9a-fA-F]{1,64}$/
