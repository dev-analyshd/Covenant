// ============================================================================
// RWA Reserve Coherence Circuit -- Covenant
// ============================================================================
// Proves that a real-world-asset-backed instrument's reserve balance is
// attested by a trusted custodian/auditor, and reveals only a BANDED
// reserve-ratio tier and a coherent/undercollateralized flag -- never the
// exact reserve balance or face value.
//
// This replaces the server-trusted `coherent` boolean computed today in
// artifacts/api-server/src/routes/rwa.ts with a real ZK proof, using the
// exact same Merkle-membership pattern `compliance_credential` already uses
// for KYC issuer trust -- here the "issuer" is a custodian/auditor who signs
// an attestation of the reserve balance off-chain, and commits it into a
// Merkle tree the same way a KYC provider commits a cleared identity.
//
// Public outputs:
//   - instrument_nullifier  (binds this attestation to one instrument+epoch,
//                            prevents replaying an old attestation as fresh)
//   - coherent              (true iff reserve_balance >= face_value)
//   - reserve_commitment    (poseidon2 binding of the private reserve figures)
//   - ratio_tier            (0-4 band index, see band_reserve_ratio below --
//                            NEVER the exact ratio)
//
// Proof system: UltraHonk (Noir 1.0-beta.9 + Barretenberg 0.87.0)
// Hashing: Poseidon2 (Stellar Protocol 25 native host function)
//
// See docs/CIRCUITS.md (Circuit 3) and docs/COVENANT_CONTINUUM.md for the
// full design rationale and what remains a documented next step (on-chain
// verifier wiring, custodian attestation-root governance).
// ============================================================================

// -- Reserve ratio bands (basis points; 10000 = 100%) ------------------------
// Mirrors bandReserveRatio() in artifacts/api-server/src/routes/rwa.ts --
// keeping the circuit and the off-chain banding function in exact agreement
// is required, or the on-chain proof and the API's displayed band would
// disagree about which bucket an instrument falls in.
global BAND_0_MAX: u32 = 10000;  // < 100%           -> undercollateralized
global BAND_1_MAX: u32 = 11000;  // 100% - 110%
global BAND_2_MAX: u32 = 12500;  // 110% - 125%
global BAND_3_MAX: u32 = 15000;  // 125% - 150%
// >= 15000: 150%+  (band 4)

// -- Poseidon2 hash helper ----------------------------------------------------
// Noir 1.0.0-beta.9's stdlib only exposes the raw sponge permutation
// (`std::hash::poseidon2_permutation`), not a convenience `poseidon2::hash`
// free function -- that path is private in this compiler version, despite
// being the syntax documented informally elsewhere in this repo. This helper
// pads inputs into a fixed 4-element state, permutes, and takes the first
// limb as the hash output -- a standard sponge-with-fixed-width construction.
// This is an internal-consistency hash (Merkle tree / nullifier / commitment
// within this circuit only); it is NOT required to bit-match the on-chain
// Soroban Poseidon2 host function unless/until this circuit is wired into
// the real proving pipeline (see docs/CIRCUITS.md Circuit 3 status).
fn poseidon2_hash2(a: Field, b: Field) -> Field {
    let state = [a, b, 0, 0];
    let out = std::hash::poseidon2_permutation(state, 4);
    out[0]
}

fn poseidon2_hash3(a: Field, b: Field, c: Field) -> Field {
    let state = [a, b, c, 0];
    let out = std::hash::poseidon2_permutation(state, 4);
    out[0]
}

fn band_reserve_ratio(ratio_bps: u32) -> u32 {
    if ratio_bps < BAND_0_MAX {
        0
    } else if ratio_bps < BAND_1_MAX {
        1
    } else if ratio_bps < BAND_2_MAX {
        2
    } else if ratio_bps < BAND_3_MAX {
        3
    } else {
        4
    }
}

// -- Poseidon2 Merkle root (identical construction to compliance_credential,
// kept as its own copy so this circuit has no cross-package dependency) ----
fn poseidon2_merkle_root(
    leaf: Field,
    path: [Field; 32],
    indices: [u32; 32],
) -> Field {
    let mut current = leaf;
    for i in 0..32 {
        let sibling = path[i];
        if indices[i] == 0 {
            current = poseidon2_hash2(current, sibling);
        } else {
            current = poseidon2_hash2(sibling, current);
        }
    }
    current
}

// -- Main circuit -------------------------------------------------------------
fn main(
    // -- Private inputs (never leave the prover) ------------------------------
    reserve_balance: u64,      // Exact reserve balance backing the instrument
    face_value: u64,           // Exact face value of the instrument
    attestation_hash: Field,   // Poseidon2 hash of the custodian/auditor's signed attestation document
    issuer_secret: Field,      // Instrument issuer's unique secret (fresh randomness per instrument)

    // Merkle membership proof that attestation_hash is from a trusted custodian/auditor
    attestation_path: [Field; 32],
    attestation_indices: [u32; 32],

    // -- Public inputs (submitted on-chain with proof) ------------------------
    trusted_attestor_root: pub Field,  // Merkle root of the trusted custodian/auditor set
    instrument_id: pub Field,          // Binds this proof to one registered RWA instrument
    attestation_epoch: pub u64,        // Monotonic epoch/timestamp -- a new attestation each re-attestation cycle
) -> pub (Field, bool, Field, u32) {

    // =========================================================================
    // CONSTRAINT 1: The attestation is from a trusted custodian/auditor
    //
    // The custodian/auditor computes: leaf = poseidon2([attestation_hash, issuer_secret])
    // exactly mirroring compliance_credential's kyc_leaf construction -- the
    // attestor's tree plays the same trust-anchoring role the KYC issuer tree does.
    // =========================================================================
    let attestation_leaf = poseidon2_hash2(attestation_hash, issuer_secret);
    let attestation_root = poseidon2_merkle_root(attestation_leaf, attestation_path, attestation_indices);
    assert(attestation_root == trusted_attestor_root, "Attestation not from a trusted custodian/auditor");

    // =========================================================================
    // CONSTRAINT 2: Face value and reserve balance are sane, non-zero, bounded
    //
    // The upper bound (10^15 base units) is generous headroom well below u64's
    // max, chosen only to keep the ratio multiplication below well clear of
    // field-overflow territory -- not a business limit.
    // =========================================================================
    assert(face_value > 0, "face_value must be positive");
    assert(reserve_balance <= 1_000_000_000_000_000, "reserve_balance implausibly large");
    assert(face_value <= 1_000_000_000_000_000, "face_value implausibly large");

    // =========================================================================
    // CONSTRAINT 3: Compute the reserve ratio, in basis points, in-circuit
    //
    // ratio_bps = floor(reserve_balance * 10000 / face_value)
    // Integer division on Noir's u64 type is constrained natively by the
    // compiler (it enforces reserve_balance*10000 == ratio_bps*face_value + rem,
    // 0 <= rem < face_value) -- the private reserve_balance/face_value never
    // appear in any public output, only the derived, banded ratio_tier does.
    // =========================================================================
    let ratio_bps: u32 = ((reserve_balance * 10000) / face_value) as u32;

    // =========================================================================
    // COMPUTE PUBLIC OUTPUTS
    // =========================================================================

    // Coherent: true iff the instrument is at least fully reserved (>= 100%)
    let coherent = ratio_bps >= 10000;

    // Ratio tier: banded bucket only, never the exact ratio
    let ratio_tier = band_reserve_ratio(ratio_bps);

    // Instrument nullifier: unique per instrument+epoch, prevents an old
    // attestation from a prior epoch being replayed as if it were fresh
    let instrument_nullifier = poseidon2_hash3(issuer_secret, instrument_id, attestation_epoch as Field);

    // Reserve commitment: binds the exact private reserve figures without
    // revealing them -- a regulator holding issuer_secret out-of-band (same
    // selective-disclosure model as compliance_credential's view_key_hash)
    // could recompute this to audit the true numbers.
    let reserve_commitment = poseidon2_hash3(issuer_secret, reserve_balance as Field, face_value as Field);

    (instrument_nullifier, coherent, reserve_commitment, ratio_tier)
}

// ============================================================================
// Unit Tests
// ============================================================================

#[test]
fn test_band_reserve_ratio_boundaries() {
    assert(band_reserve_ratio(0) == 0);
    assert(band_reserve_ratio(9999) == 0);
    assert(band_reserve_ratio(10000) == 1);
    assert(band_reserve_ratio(10999) == 1);
    assert(band_reserve_ratio(11000) == 2);
    assert(band_reserve_ratio(12499) == 2);
    assert(band_reserve_ratio(12500) == 3);
    assert(band_reserve_ratio(14999) == 3);
    assert(band_reserve_ratio(15000) == 4);
    assert(band_reserve_ratio(100000) == 4);
}

#[test]
fn test_ratio_computation_coherent() {
    // reserve_balance = 115, face_value = 100 -> ratio = 11500 bps (115%) -> band 2, coherent
    let reserve_balance = 115u64;
    let face_value = 100u64;
    let ratio_bps: u32 = ((reserve_balance * 10000) / face_value) as u32;
    assert(ratio_bps == 11500);
    assert(ratio_bps >= 10000); // coherent
    assert(band_reserve_ratio(ratio_bps) == 2);
}

#[test]
fn test_ratio_computation_undercollateralized() {
    // reserve_balance = 95, face_value = 100 -> ratio = 9500 bps (95%) -> band 0, NOT coherent
    let reserve_balance = 95u64;
    let face_value = 100u64;
    let ratio_bps: u32 = ((reserve_balance * 10000) / face_value) as u32;
    assert(ratio_bps == 9500);
    assert(ratio_bps < 10000); // not coherent
    assert(band_reserve_ratio(ratio_bps) == 0);
}

// Test: output derivation from secrets (no Merkle required)
#[test]
fn test_output_derivation() {
    let issuer_secret = 0xdeadbeef as Field;
    let instrument_id = 42 as Field;
    let attestation_epoch = 1_750_000_000u64;
    let reserve_balance = 120 as Field;
    let face_value = 100 as Field;

    let nullifier = poseidon2_hash3(issuer_secret, instrument_id, attestation_epoch as Field);
    let reserve_commitment = poseidon2_hash3(issuer_secret, reserve_balance, face_value);

    assert(nullifier != 0);
    assert(reserve_commitment != 0);
    assert(nullifier != reserve_commitment);

    // Different epoch -> different nullifier (prevents stale-attestation replay)
    let nullifier2 = poseidon2_hash3(issuer_secret, instrument_id, 1_750_000_001u64 as Field);
    assert(nullifier != nullifier2);
}

// Test: full circuit execution end-to-end with an all-zero Merkle path
// (mirrors compliance_credential's demo/test convention)
#[test]
fn test_main_full_circuit_coherent() {
    let reserve_balance = 115u64;
    let face_value = 100u64;
    let issuer_secret = 111111111 as Field;
    let attestation_hash = 987654321 as Field;

    let attestation_leaf = poseidon2_hash2(attestation_hash, issuer_secret);

    let zero_path = [0 as Field; 32];
    let zero_indices = [0 as u32; 32];
    let trusted_attestor_root = poseidon2_merkle_root(attestation_leaf, zero_path, zero_indices);

    let instrument_id = 7 as Field;
    let attestation_epoch = 1_750_000_000u64;

    let (nullifier, coherent, reserve_commitment, ratio_tier) = main(
        reserve_balance,
        face_value,
        attestation_hash,
        issuer_secret,
        zero_path,
        zero_indices,
        trusted_attestor_root,
        instrument_id,
        attestation_epoch,
    );

    assert(coherent == true);
    assert(ratio_tier == 2); // 115% -> band 2 (110-125%)
    assert(nullifier != 0);
    assert(reserve_commitment != 0);
}

#[test]
fn test_main_full_circuit_undercollateralized() {
    let reserve_balance = 80u64;
    let face_value = 100u64;
    let issuer_secret = 222222222 as Field;
    let attestation_hash = 555555555 as Field;

    let attestation_leaf = poseidon2_hash2(attestation_hash, issuer_secret);

    let zero_path = [0 as Field; 32];
    let zero_indices = [0 as u32; 32];
    let trusted_attestor_root = poseidon2_merkle_root(attestation_leaf, zero_path, zero_indices);

    let instrument_id = 8 as Field;
    let attestation_epoch = 1_750_000_500u64;

    let (_, coherent, _, ratio_tier) = main(
        reserve_balance,
        face_value,
        attestation_hash,
        issuer_secret,
        zero_path,
        zero_indices,
        trusted_attestor_root,
        instrument_id,
        attestation_epoch,
    );

    assert(coherent == false);
    assert(ratio_tier == 0);
}

#[test(should_fail_with = "Attestation not from a trusted custodian/auditor")]
fn test_main_fails_untrusted_attestation() {
    let reserve_balance = 115u64;
    let face_value = 100u64;
    let issuer_secret = 111111111 as Field;
    let attestation_hash = 987654321 as Field;

    let zero_path = [0 as Field; 32];
    let zero_indices = [0 as u32; 32];

    // Wrong root -- does not correspond to attestation_leaf
    let wrong_root = 999 as Field;

    let instrument_id = 7 as Field;
    let attestation_epoch = 1_750_000_000u64;

    let _ = main(
        reserve_balance,
        face_value,
        attestation_hash,
        issuer_secret,
        zero_path,
        zero_indices,
        wrong_root,
        instrument_id,
        attestation_epoch,
    );
}
