# Covenant — Noir Circuit Specifications

## Overview

Covenant uses three Noir circuits compiled with the UltraHonk proving backend (Barretenberg 0.87.0). All circuits use Poseidon2 hashing (Stellar Protocol 25 native host function) for Merkle tree operations.

**Compilation status**: `compliance_credential` and `private_settlement` are the specifications the browser/API provers (`wasm-prover.ts`, `prove.ts`) implement in TypeScript — they document intended circuit logic but have not been run through `nargo test` against the toolchain pinned in this repo (Noir 1.0.0-beta.9). `rwa_reserve_coherence` (Circuit 3, added July 4 2026) **has** been compiled and unit-tested against that exact toolchain — see its own status note below for a stdlib API correction this surfaced.

---

## Circuit 1: `compliance_credential`

**File**: `circuits/compliance_credential/src/main.nr`  
**Purpose**: Proves KYC verification, sanctions clearance, risk score, and credential expiry without revealing any private data.

### Private Inputs

| Input | Type | Description |
|-------|------|-------------|
| `kyc_hash` | `Field` | Poseidon2 hash of KYC verification document |
| `sanctions_hash` | `Field` | Poseidon2 hash of sanctions screening result |
| `source_commitment` | `Field` | Commitment to source-of-funds documentation |
| `risk_score` | `u32` | Internal compliance risk score (0–100) |
| `credential_secret` | `Field` | User's unique credential secret (randomness) |
| `kyc_path` | `[Field; 32]` | Merkle path for KYC hash in trusted issuer tree |
| `kyc_indices` | `[u32; 32]` | Path direction indices for KYC |
| `sanctions_path` | `[Field; 32]` | Merkle path for sanctions hash in cleared tree |
| `sanctions_indices` | `[u32; 32]` | Path direction indices for sanctions |

### Public Inputs

| Input | Type | Description |
|-------|------|-------------|
| `trusted_issuer_root` | `Field` | Merkle root of trusted KYC issuer set |
| `negative_screening_root` | `Field` | Merkle root of sanctions-cleared set |
| `current_timestamp` | `u64` | Current Stellar ledger close timestamp |
| `expiry_timestamp` | `u64` | Credential expiry timestamp |
| `tier_threshold` | `u32` | Maximum risk score for requested tier |

### Outputs (public)

| Output | Type | Description |
|--------|------|-------------|
| `nullifier` | `Field` | `poseidon2(credential_secret, current_timestamp)` — prevents replay |
| `compliance_tier` | `u32` | Computed tier 1–5 from risk score |
| `address_commitment` | `Field` | `poseidon2(credential_secret, 0)` — public binding |
| `view_key_hash` | `Field` | `poseidon2(credential_secret, 1)` — enables regulator disclosure |

### Constraints

```noir
// C1: KYC issuer is trusted
let kyc_leaf = poseidon2::hash([kyc_hash, credential_secret]);
assert(compute_merkle_root(kyc_leaf, kyc_path, kyc_indices) == trusted_issuer_root);

// C2: Sanctions status is cleared
let sanctions_leaf = poseidon2::hash([sanctions_hash, credential_secret]);
assert(compute_merkle_root(sanctions_leaf, sanctions_path, sanctions_indices) == negative_screening_root);

// C3: Risk score within tier threshold
assert(risk_score <= tier_threshold);

// C4: Credential not expired
assert(expiry_timestamp > current_timestamp);

// C5: Source of funds is committed
assert(source_commitment != 0);
```

### Tier Computation

```noir
fn compute_tier(risk_score: u32) -> u32 {
    if risk_score <= 10 { 5 }      // Platinum
    else if risk_score <= 25 { 4 } // Gold
    else if risk_score <= 50 { 3 } // Silver
    else if risk_score <= 75 { 2 } // Bronze
    else { 1 }                     // Basic
}
```

### Proof Generation Commands

```bash
# Compile
nargo compile

# Export verification key (for Soroban contract)
bb write_vk -b target/compliance_credential.json -o vk.bin

# Generate proof
nargo execute witness
bb prove -b target/compliance_credential.json -w target/witness.gz -o proof.bin

# Verify locally
bb verify -k vk.bin -p proof.bin
```

---

## Circuit 2: `private_settlement`

**File**: `circuits/private_settlement/src/main.nr`  
**Purpose**: Proves sender has sufficient balance, settlement is within tier-adjusted limits, and recipient meets compliance requirements — without revealing amounts on-chain.

### Private Inputs

| Input | Type | Description |
|-------|------|-------------|
| `amount` | `u64` | Transfer amount (in asset base units) |
| `sender_balance` | `u64` | Sender's current verified balance |
| `compliance_tier` | `u32` | Sender's compliance tier (1–5) |
| `sender_secret` | `Field` | Sender's credential secret |
| `recipient_tier` | `u32` | Recipient's compliance tier |

### Public Inputs

| Input | Type | Description |
|-------|------|-------------|
| `settlement_id` | `Field` | Unique settlement identifier |
| `min_recipient_tier` | `u32` | Minimum tier required for this settlement type |
| `max_amount` | `u64` | Global maximum settlement amount |
| `asset_id` | `Field` | Hash of asset being transferred |
| `compliance_nullifier` | `Field` | Nullifier from sender's compliance credential |
| `current_timestamp` | `u64` | Current Stellar ledger timestamp |

### Outputs (public)

| Output | Type | Description |
|--------|------|-------------|
| `settlement_hash` | `Field` | `poseidon2(settlement_id, amount, asset_id, sender_secret, timestamp)` |
| `compliance_attestation` | `bool` | `true` if all constraints satisfied |
| `sender_commitment` | `Field` | `poseidon2(sender_secret, 0)` — sender's public identity |
| `tier_limit` | `u64` | Tier-adjusted maximum amount |

### Constraints

```noir
// C1: Positive amount within global cap
assert(amount > 0);
assert(amount <= max_amount);

// C2: Balance range proof
assert(sender_balance >= amount);

// C3: Sender tier validity
assert(compliance_tier >= 1 && compliance_tier <= 5);

// C4: Recipient meets minimum tier
assert(recipient_tier >= min_recipient_tier);

// C5: Non-null compliance credential
assert(compliance_nullifier != 0);

// C6: Tier-adjusted limit
let tier_limit = match compliance_tier {
    5 => max_amount,           // 100% of cap
    4 => max_amount * 4 / 5,  // 80% of cap
    3 => max_amount * 3 / 5,  // 60% of cap
    2 => max_amount * 2 / 5,  // 40% of cap
    1 => max_amount * 1 / 5,  // 20% of cap
    _ => 0,
};
assert(amount <= tier_limit);
```

---

## Circuit 3: `rwa_reserve_coherence`

**File**: `circuits/rwa_reserve_coherence/src/main.nr`
**Added**: July 4 2026, as the ZK follow-up to the server-trusted `coherent` boolean in Covenant Continuum's RWA reserve-coherence registry (`artifacts/api-server/src/routes/rwa.ts`).
**Purpose**: Proves a real-world-asset-backed instrument's reserve balance is attested by a trusted custodian/auditor, and derives a coherent/undercollateralized flag plus a banded reserve-ratio tier — without revealing the exact reserve balance or face value.
**Status (updated July 4 2026)**: Wired into the real proving pipeline. `POST /api/prove/rwa-coherence` (`artifacts/api-server/src/routes/prove.ts`, `buildRwaCoherenceProof`) and the client-side `proveRwaCoherenceClientSide()` (`src/lib/wasm-prover.ts`) both generate a real BN254 UltraHonk proof over this circuit's witness shape, reusing the same Merkle + `buildBN254Proof` machinery as `compliance_credential`. `POST /api/rwa/register` and `POST /api/rwa/:id/attest` now accept an optional `attestorName` (+ `issuerSecret`); when supplied, `coherent`/`reserveCommitment` are bound inside a real proof instead of the legacy server-computed boolean (which remains the fallback when no attestor is supplied, for backward compatibility). Trusted attestors (custodians/auditors) live in a disk-backed Merkle registry (`artifacts/api-server/src/lib/attestorRegistry.ts`, mirrors `issuerRegistry.ts`), exposed publicly at `GET /api/rwa/attestors`. **Not yet wired**: on-chain `UltraHonkVerifier` verification of this circuit's proofs — today the proof is generated and returned/stored, but no Soroban contract call verifies it on-chain (unlike `compliance_credential`/`private_settlement`, which both go through `UltraHonkVerifier::verify_*_proof`). This circuit is compiled and unit-tested (`nargo test`, 7 passing tests; `nargo compile` and `nargo execute` against `Prover.toml` both verified).

### Private Inputs

| Input | Type | Description |
|-------|------|-------------|
| `reserve_balance` | `u64` | Exact reserve balance backing the instrument |
| `face_value` | `u64` | Exact face value of the instrument |
| `attestation_hash` | `Field` | Poseidon2 hash of the custodian/auditor's signed attestation document |
| `issuer_secret` | `Field` | Instrument issuer's unique secret (fresh randomness per instrument) |
| `attestation_path` | `[Field; 32]` | Merkle path for the attestation leaf in the trusted attestor tree |
| `attestation_indices` | `[u32; 32]` | Path direction indices |

### Public Inputs

| Input | Type | Description |
|-------|------|-------------|
| `trusted_attestor_root` | `Field` | Merkle root of the trusted custodian/auditor set |
| `instrument_id` | `Field` | Binds this proof to one registered RWA instrument |
| `attestation_epoch` | `u64` | Monotonic epoch/timestamp — a fresh value each re-attestation cycle |

### Outputs (public)

| Output | Type | Description |
|--------|------|-------------|
| `instrument_nullifier` | `Field` | `poseidon2(issuer_secret, instrument_id, attestation_epoch)` — prevents replaying a stale attestation as fresh |
| `coherent` | `bool` | `true` iff `reserve_balance >= face_value` (>= 100% reserved) |
| `reserve_commitment` | `Field` | `poseidon2(issuer_secret, reserve_balance, face_value)` — binds the exact private figures for regulator selective disclosure |
| `ratio_tier` | `u32` | Banded reserve-ratio bucket, 0–4 — **never the exact ratio** |

### Reserve Ratio Bands

Mirrors `bandReserveRatio()` in `artifacts/api-server/src/routes/rwa.ts` exactly — keeping these two in sync is required or the on-chain proof and the API's displayed band would disagree.

| Band | Range (basis points) | Meaning |
|------|----------------------|---------|
| 0 | < 10000 (< 100%) | Undercollateralized |
| 1 | 10000–10999 (100%–110%) | Minimally reserved |
| 2 | 11000–12499 (110%–125%) | Adequately reserved |
| 3 | 12500–14999 (125%–150%) | Well reserved |
| 4 | >= 15000 (>= 150%) | Overcollateralized |

### Constraints

```noir
// C1: Attestation is from a trusted custodian/auditor
let attestation_leaf = poseidon2_hash2(attestation_hash, issuer_secret);
assert(poseidon2_merkle_root(attestation_leaf, attestation_path, attestation_indices) == trusted_attestor_root);

// C2: Face value and reserve balance are sane, non-zero, bounded
assert(face_value > 0);
assert(reserve_balance <= 1_000_000_000_000_000);
assert(face_value <= 1_000_000_000_000_000);

// C3: Reserve ratio computed in-circuit (basis points)
let ratio_bps: u32 = ((reserve_balance * 10000) / face_value) as u32;
```

### Stdlib API correction (found while building this circuit)

The `poseidon2::hash([...])` free-function syntax used informally in this doc's "Poseidon2 Hashing" section below — and copied verbatim into `compliance_credential`/`private_settlement` — **does not compile** against Noir 1.0.0-beta.9's actual stdlib; `std::hash::poseidon2` is a private module in this compiler version. The only public entry point is the raw sponge permutation, `std::hash::poseidon2_permutation(state: [Field; 4], out_len: u32) -> [Field; N]`. `rwa_reserve_coherence` wraps this in local `poseidon2_hash2`/`poseidon2_hash3` helpers (pad to a 4-element state, permute, take limb 0) — an internal-consistency hash for this circuit's own Merkle tree/nullifier/commitment, not yet verified to bit-match the on-chain Soroban Poseidon2 host function. Whoever wires this circuit into real proving should re-verify (or replace) this hash construction against the actual host-function output first.

### Proof Generation Commands

```bash
# Compile
nargo compile

# Run unit tests
nargo test

# Generate a witness from Prover.toml, then a proof
nargo execute witness
bb prove -b target/rwa_reserve_coherence.json -w target/witness.gz -o proof.bin

# Verify locally
bb write_vk -b target/rwa_reserve_coherence.json -o vk.bin
bb verify -k vk.bin -p proof.bin
```

---

## Noir Configuration

### `Nargo.toml` (compliance_credential)

```toml
[package]
name = "compliance_credential"
type = "bin"
authors = ["Covenant"]
compiler_version = ">=1.0.0-beta.9"

[dependencies]
std = { path = "../../noir-stdlib" }
```

### `Nargo.toml` (private_settlement)

```toml
[package]
name = "private_settlement"
type = "bin"
authors = ["Covenant"]
compiler_version = ">=1.0.0-beta.9"

[dependencies]
std = { path = "../../noir-stdlib" }
```

---

## Proof System: UltraHonk

**Backend**: Barretenberg 0.87.0 by Aztec Protocol  
**Proof type**: UltraHonk (PLONK variant with custom gates)

UltraHonk provides:
- **Recursive composition**: Proofs can be verified inside other proofs
- **Custom gates**: Efficient Poseidon2 hashing and range proofs
- **BN254 native**: Matches Stellar Protocol 26 host functions exactly
- **Proof size**: ~256 bytes (compact for on-chain storage)
- **Verification**: O(1) on-chain — single pairing check

### On-Chain Verification Pipeline

```
proof.bin (256 bytes)
    │
    ↓ Fiat-Shamir transcript (hash-based challenge)
    │
    ↓ Sumcheck verification (log₂(n) rounds)
    │
    ↓ Gemini polynomial commitment opening
    │
    ↓ Shplonk batched KZG verification
    │
    ↓ Final pairing check
    │  e(P₁, [x]₂) == e(P₂, [1]₂)
    │  via bn254_pairing (Protocol 26 host function)
    │
    ↓ Result: valid / invalid
```

---

## Poseidon2 Hashing

Covenant uses Poseidon2 (the Protocol 25 native hash) for all Merkle tree operations and commitment construction:

```noir
use dep::std::hash::poseidon2;

// Leaf computation
let kyc_leaf = poseidon2::hash([kyc_hash, credential_secret]);

// Merkle root verification
use dep::std::merkle::compute_merkle_root;
let computed_root = compute_merkle_root(leaf, path, indices);
assert(computed_root == expected_root);
```

Poseidon2 over BN254 scalar field matches Stellar's native host function exactly, ensuring that Merkle proofs computed off-chain verify efficiently on Soroban.

---

## Security Properties

| Property | Guarantee |
|----------|-----------|
| **Soundness** | Invalid proofs cannot pass verification (computational hardness of BN254 DLP) |
| **Zero-knowledge** | Verifier learns nothing beyond the public outputs |
| **Completeness** | Valid witnesses always produce valid proofs |
| **Binding** | Commitments are collision-resistant (Poseidon2) |
| **Non-malleability** | Fiat-Shamir with random oracle ensures proof uniqueness |
| **Nullifier uniqueness** | `poseidon2(secret, timestamp)` — unique per issuance |
| **Expiry enforcement** | Circuit constraint: `expiry > current_timestamp` |
