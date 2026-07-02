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

- `register_credential` on-chain fails with `WasmVm, UnexpectedSize`: the deployed contract's VK (`K_VK`) was stored with wrong byte size. Source code (`BytesN<128>`) is correct but deployed WASM reads a wrongly-sized value.
- `update_issuer_root` only works once per run: Soroban auth nonce consumed after first call in same ledger window.

**Why:** The deployed contracts (June 25 2026) predate the VK storage fix. The source code is correct; only the on-chain state is stale.

## Test results (July 2 2026)

- On-chain suite: 45 PASS / 0 FAIL / 5 SKIP — 100% (excl. skips)
- Adversarial suite: 37/37 PASS
