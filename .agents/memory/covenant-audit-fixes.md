---
name: Covenant audit fixes
description: Security audit (33 issues) addressed July 2 2026 — key decisions and gotchas for future work
---

## Summary

A 33-issue audit was worked through in two sessions. Key non-obvious decisions:

## Auth middleware (requireApiKey / requireAdminKey / requireRegulatorKey)

- All three are in `artifacts/api-server/src/middleware/auth.ts`
- `requireApiKey` allows through when `API_KEY` env var is not set (dev mode) — intentional, so local dev works without keys
- `requireAdminKey` blocks all operations when `ADMIN_API_KEY` is not set (unlike requireApiKey) — admin ops must be explicit
- `requireRegulatorKey` also blocks when unset; logs both failures and successful accesses to auditLog
- Applied to: `/prove/credential`, `/prove/settlement`, `/verify`, `/credential/store`, `/credential/:id` (requireApiKey); `/issuer-root PUT` (requireAdminKey); `/export/sar`, `/export/str`, `/asp/audit` (requireRegulatorKey)

## Rate limiting (express-rate-limit v8)

- **Use `keyGenerator: ipKeyGenerator`** (imported from `express-rate-limit`) — NOT `(req) => req.ip ?? "unknown"`
- The custom lambda triggers ERR_ERL_KEY_GEN_IPV6 validation error and the server crashes
- `ipKeyGenerator` is a ready-made function: `import rateLimit, { ipKeyGenerator } from "express-rate-limit"`

## Credential store

- `artifacts/api-server/src/lib/credentialStore.ts` is file-backed JSON (atomic write via tmp+rename)
- `prove.ts` routes now import `storeCredential` and `getCredential` from there instead of an in-memory Map
- Credential ID must match `/^[a-zA-Z0-9_\-]{1,128}$/`; secret must be 64 hex chars (32 bytes)

## VASP secrets

- Use getter functions on the VASP objects: `get sharedSecret() { return vaspSecret("VASP_SECRET_MERIDIAN", fallback); }`
- `vaspSecret()` throws in production (`NODE_ENV === "production"`) if env var is not set
- Env vars: `VASP_SECRET_MERIDIAN`, `VASP_SECRET_ATLAS`, `VASP_SECRET_PACIFIC`, `VASP_SECRET_NORDEX`

## ASP audit privacy suppression

- `MIN_SET_SIZE = 5` in `asp.ts` — if fewer than 5 deposits, audit detail is suppressed (returns `{suppressed: true}`)
- Protects against deanonymization when anonymity set is too small

## verifyCredentialOnChain error handling

- Simulation errors from the contract (not_found, expired) → return `null`
- Real RPC/network errors → throw (callers should show retry UI)
- Distinguish by checking `sim.error` string for "error(contract", "not_found", "wasm_vm", "invalid_action"

## Mainnet deploy script safeguards

- `scripts/deploy-mainnet.sh` requires `--mainnet` flag (prevents accidental runs)
- Rejects known placeholder values for `ISSUER_ROOT_HEX` and `SANCTION_ROOT_HEX` (all-zeros, 0101..., 0202...)
- Requires both roots to be set explicitly — no defaults
- Prompts for real VK confirmation; checks vk.bin is 128 bytes

## Infrastructure added

- `SECURITY.md` — τ=1 SRS warning, Noir circuit note, TLS requirements, API key guide
- `artifacts/api-server/Dockerfile` — multi-stage node:22-alpine, non-root user, /app/data volume
- `docker-compose.yml` — local dev compose with persistent volume
- `scripts/event-indexer.mjs` — Stellar event indexer scaffold + Mercury alternative docs
- `scripts/deploy-mainnet.sh` — mainnet deployment with pre-flight checks

**Why:** All of these block mainnet readiness per the 33-issue security audit.
