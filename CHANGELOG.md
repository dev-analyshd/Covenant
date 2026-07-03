# Covenant — Changelog

Historical record of security/audit fixes and notable changes. Kept separate from `replit.md` so the main project doc stays current and scannable.

## Round 4 (July 3 2026) — Mainnet-readiness audit: silent gaps found and fixed

- **ASP page was fully built but completely unreachable**: `ASPPanel.tsx` (the FATF Travel Rule / privacy pool UI, with real backend routes already wired) had no page wrapper, no route in `App.tsx`, and no sidebar nav entry. Added `src/pages/ASP.tsx`, registered `/asp` in `App.tsx`, and added the nav item in `Sidebar.tsx`.
- **ASP disk persistence was not being called**: `aspDeposits`/`aspWithdrawals` mutations in `artifacts/api-server/src/routes/asp.ts` never called the existing `persistAspStore()` helper — data was memory-only and lost on restart. Now persisted after every deposit/withdrawal/travel-rule update.
- **`export.ts` regulatory report had hardcoded compliance fields**: `sanctionsCleared` was hardcoded `true`; `proofOnChain` was hardcoded `true`. Fixed: `sanctionsCleared` now derived from a real `isSanctionsCleared()` check; `proofOnChain` now requires the caller to supply an `onChainVerified` field rather than assuming success.
- **Dashboard queried an ephemeral, unfunded keypair for balance/tx history**: `store.ts` `refresh()` was resolving `COVENANT_PUBLIC` (a random, never-funded `Keypair.random()`) instead of the real funded demo account or connected wallet, producing a Horizon 404 and an empty dashboard. Fixed via new `getDemoPubKey()` export from `stellar.ts`.
- **Horizon transaction `ledger` field bug**: the SDK's `ledger` field on transaction records is a link-follow function, not the ledger sequence number (real value is `ledger_attr`) — the Dashboard was rendering raw function source text as the transaction label. Fixed by remapping in `fetchTransactions()`.
- **`.env.example` gaps**: added `VITE_STELLAR_NETWORK` (mainnet/testnet toggle) and `ASP_STORE_PATH`; corrected a stale `VITE_CONTRACT_SETTLEMENT` value left over from the July 3 redeploy.
- Removed an orphaned dead file, `src/components/Dashboard.tsx` (unused, superseded by `src/pages/Dashboard.tsx`).
- VASP counterparty responses (`artifacts/api-server/src/routes/vasp.ts`) are intentionally simulated — there is no real external bank/VASP network to integrate with in a demo environment; this is clearly commented in source and is an accepted, honest limitation rather than a hidden mock. Real bilateral VASP integration requires actual partnership agreements, out of scope here.

## Round 3 (July 3 2026) — Amount/asset privacy leak in SettlementRecord

- **Plaintext `amount`/`asset` removed from `SettlementRecord`**: the on-chain settlement record stored the exact settled amount and asset in cleartext, defeating the purpose of hiding them as ZK circuit witnesses. Both fields removed from the struct and from both construction sites (`initiate_settlement`, `batch_settle`); the values remain function parameters used only to execute the real token transfer, never persisted or emitted.
- **Redeployed, not upgraded**: the live testnet `CovenantSettlement` contract predated its own `upgrade()` function, so it could not be upgraded in place — a new instance was deployed and initialized with the existing `CovenantRegistry`/`UltraHonkVerifier` addresses and `min_tier = 2`. Old ID: `CC2CNABDTKZ7ZJGZHP24IE43GNW7PUZPOUZJ6SNGMSLQVWEGQO62EKKI` (stale — do not use). New ID is in `public/contract-ids.json`.

## Round 2 (July 2 2026) — Cryptographic correctness + secret hygiene

- **View key hash mismatch fixed**: circuit outputs `poseidon2(credential_secret, 1)` as `view_key_hash`. Both contracts (`rotate_view_key`, `regulator_audit`) previously re-hashed the presented value through SHA-256 before comparing, which could never match. Changed to direct equality: `view_key == stored_view_key_hash`. Off-chain provers (`wasm-prover.ts`, `prove.ts`) reverted to submit the raw poseidon2 output — no SHA-256 wrap.
- **`batch_settle` `recipient_commitment` corrected**: changed from `SHA256(view_key_hash ‖ settlement_hash)` to `SHA256(encrypted_trail[i])`, matching `initiate_settlement`. `batch_settle` now accepts `encrypted_trails: Vec<BytesN<64>>` (one per item) and stores each trail in the settlement record.
- **Demo signing moved server-side**: removed all client-side secret key access. `COVENANT_KEYPAIR` in `stellar.ts` is always ephemeral random. Demo transactions are signed by `POST /api/demo/sign` using the `STELLAR_SECRET` server env var. `GET /api/demo/pubkey` exposes the public key only. No `VITE_`-prefixed secret exists anywhere.
- **τ=1 SRS guard added**: `CovenantRegistry` exposes `srs_is_testnet() → bool` and `protocol_version_required() → u32` (returns 26). Both prove API routes add an `X-SRS-Warning` response header and `srsMode: "testnet-tau1"` / `srsWarning` metadata fields.
- Stale comment removed from `contracts.ts` ("Falls back to DEMO_KEYPAIR").

## Round 1 (July 2 2026) — Contract lifecycle

- `batch_settle`: fixed `asset: recipient.clone()` → `asset: asset.clone()` (was storing the recipient address as the asset field).
- `batch_settle` SETTLED event: removed `min_received` from the event payload — it revealed the settled amount, breaking circuit privacy.
- `verify_proof` fallback in `CovenantSettlement`: `return true` when the verifier isn't configured was removed; now returns `false` — operators must deploy a verifier before settlements can succeed.
- `g1_negate_bytes` in `CovenantRegistry`: comment corrected from "underflow: y was not in Fp" → "y ≥ Fp — coordinate out of range for BN254 base field".
- Overflow protection: `initiate_settlement` and `batch_settle` slippage calculation uses `checked_mul` + `checked_div` + `checked_sub`, returning `SettlementError::Overflow` instead of panicking or wrapping.

## Pre-Round-1 — Dashboard rebuild (July 2 2026)

- Full dashboard rebuilt: 9 pages (later 10 with ASP), `@creit.tech/stellar-wallets-kit` v2.5.0 sub-path imports, Node.js polyfills for the wallet kit's Node-dependent chain, `api-server` workspace deps removed in favor of standalone deps.
- 33-issue security audit addressed: auth middleware on all sensitive routes, disk-backed credential store, `ipKeyGenerator` for rate limiting, VASP secrets sourced from env vars, `SECURITY.md` written, mainnet deploy script, Dockerfile, event indexer scaffold.

## Test results (July 2 2026, before the July 3 contract redeploy)

Run with: `node test-onchain.mjs` + `node scripts/adversarial-e2e-test.mjs`

- On-chain suite: 45 PASS / 0 FAIL / 5 SKIP (100% excl. skips)
- Adversarial suite: 37/37 PASS

Skipped tests were testnet deployment-state issues, not code bugs (stale VK size on the pre-redeploy contract; Soroban auth nonce only allows one `update_issuer_root` call per ledger period). Re-run against the current contract IDs to refresh these numbers.
