---
name: Covenant issuer registry
description: KYC issuer registry architecture — server storage, browser sync, TypeScript gotchas
---

## Rule
The issuer registry (`artifacts/api-server/src/lib/issuerRegistry.ts`) is disk-backed (`data/issuers.json`) and computes a Poseidon2 Merkle tree root. The browser prover syncs from it via `refreshIssuerMap()` in `wasm-prover.ts` before every credential proof. The legacy `/api/issuer-root` routes in `prove.ts` delegate to `computeIssuerRoot()` from the registry.

**Why:** Replacing hardcoded `TRUSTED_ISSUERS` in both the server prover and client prover ensures the Merkle root used for proof generation always matches the on-chain registry. Mismatches would cause all credential verifications to fail.

**How to apply:**
- `updateIssuerRoot()` in `contracts.ts` takes exactly **1 argument** (`newRootHex: string`). Calling it with 2 args (e.g., a label string) is a TypeScript error.
- Early-return guard pattern `return toast.error(...)` in `async () => void` functions raises TS7030. Use `{ toast.error(...); return; }` instead.
- `entry.data` in audit log entries has type `unknown` — cast to `(entry.data as any)?.field` before accessing dynamic fields in JSX.
- `SessionBar` component does NOT have a `chainResult` prop; that prop belongs on `ServerAuditLog` which is a sibling, not the session bar.
- `refreshIssuerMap()` exported from `wasm-prover.ts` is called in `prover.ts::proveCredential()` before witness computation — it's a fire-and-forget fetch that falls back to the default map on error.
