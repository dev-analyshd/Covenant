---
name: Covenant security fixes (second round)
description: View key hash mismatch resolution, browser secret exposure removal, SRS testnet guard, Protocol 26 guard, G1 negate comment fix.
---

## View key hash mismatch (High)

**Rule:** `view_key_hash` stored on-chain = `sha256(poseidon2(credential_secret, 1))`, NOT the raw poseidon2 output.

**Why:** The on-chain contracts (`regulator_audit`, `rotate_view_key`) both use `sha256(presented_view_key) == stored_view_key_hash`. The circuit outputs `poseidon2(credential_secret, 1)` as a Field, so the off-chain provers must apply sha256 before submitting as public_inputs[3].

**How to apply:**
- `src/lib/wasm-prover.ts`: `viewKeyHash = sha256(poseidon2Browser([credentialSecret, FIELD_ONE]))` — already imported from @noble/hashes/sha2.js
- `artifacts/api-server/src/routes/prove.ts`: `viewKeyHash = crypto.createHash("sha256").update(poseidon2([secretBuf, FIELD_ONE])).digest()` — applies to both credential AND settlement routes
- Contracts need no change — they already use sha256 for the comparison
- Circuit comment updated to document the sha256 wrapping layer

## P0: Browser secret exposure

**Rule:** NEVER use `VITE_` prefix for Stellar secret keys — VITE_ vars are inlined into the browser bundle.

**Why:** The old code had `import.meta.env.VITE_STELLAR_SECRET_KEY` which would expose any configured key to every page visitor.

**How to apply:**
- `src/lib/stellar.ts`: `COVENANT_KEYPAIR = Keypair.random()` — always ephemeral, no secret
- Demo signing goes through `POST /api/demo/sign` (server-side, `STELLAR_SECRET` env var server-only)
- `sendPayment()` in demo mode: fetches demo pubkey from `/api/demo/pubkey`, builds unsigned tx, posts to `/api/demo/sign`
- New route: `artifacts/api-server/src/routes/demo.ts` — exports GET `/demo/pubkey` and POST `/demo/sign`
- `STELLAR_SECRET` env var set in Replit shared environment (the compromised testnet demo key)

## P0: τ=1 SRS testnet guard

**Rule:** Expose `srs_is_testnet()` and `protocol_version_required()` as on-chain views so callers can check before trusting proofs.

**Why:** With τ=1 SRS (VK_G₂ = G₂ generator), any s satisfies e(s·G₁, G₂)·e(-s·G₁, G₂)=1. Proofs have zero cryptographic security. Callers need a programmatic way to detect this.

**How to apply:**
- `contracts/covenant_registry/src/lib.rs`: added `pub fn srs_is_testnet(env: Env) -> bool` — compares stored VK to G2_GEN constant
- `contracts/covenant_registry/src/lib.rs`: added `pub fn protocol_version_required(_env: Env) -> u32 { 26 }` — documents BN254 host function requirement
- Both prove routes now set `X-SRS-Warning` response header and include `srsMode: "testnet-tau1"` + `srsWarning` in metadata

## G1 negate comment (Low)

**Rule:** The error comment when borrow≠0 in `g1_negate_bytes` should say `y ≥ Fp`, not `underflow: y was not in Fp`.

**Why:** When the subtraction `Fp - y` underflows (borrow remains), it means y > Fp — the coordinate is out of range for the BN254 base field. "Underflow" described the mechanism, not the semantic cause.

**Fix:** `contracts/covenant_registry/src/lib.rs` line 728 — comment updated to `// y ≥ Fp — coordinate out of range for BN254 base field`
