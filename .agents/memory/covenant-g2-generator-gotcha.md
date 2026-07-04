---
name: BN254 G2 generator constant gotcha
description: How the corrupted G2_GEN constant broke on-chain pairing checks end-to-end, and how it was correctly diagnosed and fixed.
---

## The lesson

BN254 G2 generator hex is a hallucination trap. Hex that "looks right" (correct digit count, correct-looking prefix) can still have the `c0`/`c1` halves of an Fp2 coordinate swapped, and it will still compile, deploy, and run — it just makes every pairing check silently fail. This is not caught by any type system or unit test that doesn't do a real pairing against a known-correct point.

**Why:** A first-pass fix attempt hand-verified the G2 generator hex against reference material and still got the c0/c1 ordering wrong within each Fp2 coordinate. The mistake was subtle enough to survive a manual review.

**How to apply:** Never hand-verify or hand-derive elliptic curve constants (G1/G2 generators, base points, etc.) by eyeballing hex. Always cross-check against a real, maintained curve library (e.g. `@noble/curves/bn254.js`'s `G2.Point.BASE` affine coordinates) and derive the on-chain wire order from that. If an on-chain pairing/verification check fails with a size or generic VM error but proof-generation logic looks correct, suspect the generator/base-point constants before re-deriving proof math.

## Symptom trail (for future debugging)

The failure surfaced as `WasmVm, UnexpectedSize` on `register_credential`, which looked like a VK (verification key) storage bug on the deployed contract. That diagnosis was wrong — the real cause was the corrupted `G2_GEN` constant in both `ultrahonk_verifier` and `covenant_registry` contracts, breaking every BN254 pairing check regardless of VK correctness. If this error resurfaces, check `G2_GEN` correctness first via a real curve library before assuming a storage/deployment issue.

## Fix applied (July 4 2026)

- Corrected `G2_GEN` in `contracts/ultrahonk_verifier/src/lib.rs` and `contracts/covenant_registry/src/lib.rs`, plus matching JS constants in `scripts/deploy-contracts.mjs`, `scripts/init-contracts.mjs`, `scripts/update-vk.mjs`.
- `G2_GEN` is a compile-time constant, so contracts had to be rebuilt and redeployed (fresh contract IDs), not upgraded in place.
- Verified via a direct end-to-end run: prove credential via API → submit `register_credential` on-chain → poll to `SUCCESS`.

## Unrelated test-script noise discovered during verification

While re-running the broader on-chain test suite, several read-call failures appeared (`get_admin`, `travel_rule_count`, `asp_deposit_count` on certain contracts) with `WasmVm: trying to invoke non-existent contract function`. Direct RPC probing confirmed these are pre-existing test-script/contract ABI name mismatches — the contracts simply don't expose those exact function names — unrelated to the G2 generator fix. Don't mistake this for a regression when re-running the suite after any redeploy.
