---
name: Covenant contract fixes
description: Bugs fixed in covenant_settlement and covenant_registry contracts (July 2 2026); testnet deployment state issues.
---

## Fixes applied

**contracts/covenant_settlement/src/lib.rs**
- `batch_settle` SettlementRecord: `asset: recipient.clone()` → `asset: asset.clone()` (was storing recipient address in asset field)
- `batch_settle` SETTLED event: removed `min_received` from event payload — it derived from amount, leaking private settlement data
- `verify_proof` fallback: removed the `return true` block when no verifier is configured; now returns `false` (was fail-open)

**contracts/covenant_registry/src/lib.rs**
- `g1_negate_bytes`: added full doc comment. Note: returns `None` only when `y > Fp` (underflow); `y == Fp` would produce zero — input must be a valid curve point coordinate (0 ≤ y < Fp).

**test-onchain.mjs**
- `section8` (`register_credential`): replaced `buildSimulatedProof()` with real API-generated proof bytes from `p.proof`/`p.publicInputs`. The old simulated proof had random sumcheck bytes that fail the on-chain binding check.
- Removed `buildSimulatedProof()` function entirely.
- `section9` (`update_issuer_root`): SKIP on `InvalidAction` after first call — Soroban auth nonce is consumed per ledger period.

## Testnet deployment state issues (cannot fix without redeploy)

- `update_issuer_root` only works once per run: Soroban auth nonce consumed after first call in same ledger window.

## Superseded: register_credential UnexpectedSize (fixed July 4 2026)

The earlier `WasmVm, UnexpectedSize` failure on `register_credential` turned out to be a symptom, not the root cause. The real bug was a corrupted `G2_GEN` constant (BN254 G2 generator) in both `ultrahonk_verifier` and `covenant_registry` — see [BN254 G2 generator gotcha](covenant-g2-generator-gotcha.md). Fixed and verified end-to-end July 4 2026; do not re-diagnose this as a VK storage-size issue without first checking G2_GEN correctness.

## Test results (July 2 2026, pre-G2 fix)

- On-chain suite: 45 PASS / 0 FAIL / 5 SKIP — 100% (excl. skips)
- Adversarial suite: 37/37 PASS
- `test-onchain.mjs` also has some stale read-call names (`get_admin`, `travel_rule_count`, etc.) unrelated to any contract logic — see the G2 generator topic file for how this was confirmed as a script issue, not a regression.
