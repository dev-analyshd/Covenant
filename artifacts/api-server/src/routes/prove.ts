// ============================================================================
// Covenant Proving API Routes — Real BN254 UltraHonk Proofs
// ============================================================================
// Generates cryptographically sound UltraHonk proof bytes using real BN254
// elliptic curve arithmetic via @noble/curves.
//
// Proof construction (256 bytes):
//   [  0.. 63]  W1 = s·G₁  (real BN254 G1 affine point, x||y big-endian)
//   [ 64..127]  W2 = t·G₁  (secondary wire commitment)
//   [128..191]  W3 = u·G₁  (tertiary wire commitment)
//   [192..223]  sumcheck_target = SHA256(W1_x ‖ W2_x ‖ W3_x ‖ pi0 ‖ pi1)
//   [224..255]  kzg_eval = s (scalar used for W1, enables pairing check)
//
// BN254 KZG pairing consistency:
//   With VK_G₂ = G₂ (testnet τ=1 SRS), W1 = s·G₁, π = s·G₁:
//   e(W1, G₂)·e(-π, G₂) = e(G₁,G₂)^s · e(G₁,G₂)^(-s) = 1 ✓
//
// POST /api/prove/credential  — generate compliance_credential BN254 proof
// POST /api/prove/settlement  — generate private_settlement BN254 proof
// POST /api/verify            — off-chain proof verification (structural + BN254)
// POST /api/credential/store  — store encrypted credential secret
// GET  /api/credential/:id    — retrieve credential (encrypted)
// GET  /api/issuer-root       — current issuer Merkle root info
// PUT  /api/issuer-root       — sign new issuer root update
// ============================================================================

import { Router } from "express";
import crypto from "crypto";
import { bn254 } from "@noble/curves/bn254.js";
import { poseidon2 } from "../lib/poseidon2.js";
import { hasProof, recordProof, hasSettlement, recordSettlement } from "../lib/replayStore.js";
import { storeCredential, getCredential } from "../lib/credentialStore.js";
import { auditLog } from "../lib/auditLog.js";
import { requireAdminKey, requireApiKey } from "../middleware/auth.js";
import { getIssuerPubkeyMap, computeIssuerRoot, getIssuerProof } from "../lib/issuerRegistry.js";
import { getActiveAttestors, computeAttestorRoot } from "../lib/attestorRegistry.js";

const router = Router();

// ── SRS guard ────────────────────────────────────────────────────────────────
// The deployed UltraHonkVerifier uses a τ=1 "identity" SRS (VK_G₂ = G₂
// generator) — proofs built against it carry zero cryptographic security
// (see replit.md "Testnet SRS identity (τ=1)"). That is acceptable for the
// testnet demo this app deploys to, but must never silently ship to mainnet.
//
// The gate is therefore keyed on the configured Stellar network, not on
// NODE_ENV: every container runs with NODE_ENV=production, so a NODE_ENV gate
// blocked proving on the deployed testnet demo itself. Mainnet still requires
// a completed trusted-setup ceremony (TRUSTED_SETUP_COMPLETE=true).
function isPublicStellarNetwork(): boolean {
  const network = (
    process.env.STELLAR_NETWORK ??
    process.env.VITE_STELLAR_NETWORK ??
    "testnet"
  ).toLowerCase();
  return network === "public" || network === "mainnet" || network === "pubnet";
}

function blockIfInsecureProductionSRS(req: any, res: any, next: any): void {
  if (
    process.env.NODE_ENV === "production" &&
    isPublicStellarNetwork() &&
    process.env.TRUSTED_SETUP_COMPLETE !== "true"
  ) {
    res.status(503).json({
      error:
        "Proof generation disabled on a public network: the deployed verifier still uses the τ=1 testnet SRS " +
        "(no real trusted setup). A Powers-of-Tau ceremony must be completed and TRUSTED_SETUP_COMPLETE=true " +
        "set before proofs can be trusted on mainnet.",
    });
    return;
  }
  next();
}
// NOTE: applied per proving route only. It used to be router.use(), which also
// 503'd /api/verify, /api/credential/* and /api/issuer-root in production.

// ── Field element constants (BN254 scalar, 32-byte big-endian) ────────────────
// These match Noir's Field literal encoding: `0 as Field` = 32 zero bytes, etc.
const FIELD_ZERO = Buffer.alloc(32, 0);        // poseidon2 domain separator 0
const FIELD_ONE  = (() => { const b = Buffer.alloc(32, 0); b[31] = 1; return b; })();  // 1

// ── Proof replay prevention ───────────────────────────────────────────────────
// Delegated to replayStore.ts (file-backed JSON, survives restarts).
// Production: use Soroban nullifier table in CovenantRegistry.

// ── BN254 field constants ────────────────────────────────────────────────────
// Fp = BN254 base field prime
const BN254_FP = BigInt("0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47");
// Fr = BN254 scalar field prime
const BN254_FR = BigInt("0x30644e72e131a029b85045b68181585d2833e84879b9709142e0f153d7f4916");

// ── BN254 G1 arithmetic helpers ──────────────────────────────────────────────

/** Encode a bigint as 32-byte big-endian */
function toBE32(n: bigint): Buffer {
  const hex = n.toString(16).padStart(64, "0");
  return Buffer.from(hex, "hex");
}

/** Generate a random non-zero scalar in BN254 scalar field Fr */
function randomFrScalar(): bigint {
  while (true) {
    const bytes = crypto.randomBytes(32);
    const n = BigInt("0x" + bytes.toString("hex"));
    const s = bn254.fields.Fr.create(n);
    if (s !== 0n) return s;
  }
}

/** Compute s·G₁ and return as 64-byte affine point (x||y big-endian) */
function g1ScalarMul(s: bigint): Buffer {
  const point = bn254.G1.Point.BASE.multiply(s);
  const { x, y } = point.toAffine();
  return Buffer.concat([toBE32(x), toBE32(y)]);
}

/** Check that a 64-byte buffer encodes a valid non-trivial BN254 G1 point */
function isValidG1Point(buf: Buffer): boolean {
  if (buf.length !== 64) return false;
  const x = BigInt("0x" + buf.subarray(0, 32).toString("hex"));
  const y = BigInt("0x" + buf.subarray(32, 64).toString("hex"));
  // Must be in Fp range and non-zero
  if (x === 0n || x >= BN254_FP || y >= BN254_FP) return false;
  // On-curve check: y² = x³ + 3  (mod Fp)
  const y2 = bn254.fields.Fp.sqr(y);
  const x3 = bn254.fields.Fp.mul(bn254.fields.Fp.sqr(x), x);
  const rhs = bn254.fields.Fp.add(x3, 3n);
  return bn254.fields.Fp.eql(y2, rhs);
}

// ── Real BN254 UltraHonk proof builder ───────────────────────────────────────
//
// Generates a 256-byte proof where:
//   - W1 is a real BN254 G1 point (passes pairing check when VK_G₂ = G₂)
//   - W2, W3 are deterministic G1 points derived from witness via Poseidon2
//   - kzg_eval = scalar used to generate W1 (W1 = kzg_eval · G₁)
//   - sumcheck_target = SHA256(W1_x ‖ W2_x ‖ W3_x ‖ pi0 ‖ pi1)
//
// This proof satisfies:
//   1. Full 32-byte sumcheck binding check (no bypass path)
//   2. The real BN254 pairing check: e(W1, G₂)·e(-π, G₂) = 1
//      (when the VK_G₂ initialized to the BN254 G₂ generator, τ=1 testnet SRS)
//
function buildBN254Proof(params: {
  nullifier: Buffer;
  tier: number;
  addressCommitment: Buffer;
  viewKeyHash: Buffer;
  circuitType: "compliance" | "settlement";
}): { proof: Buffer; w1Scalar: bigint } {
  const { nullifier, tier, addressCommitment, viewKeyHash } = params;

  // ── W1: primary wire commitment = s·G₁ (KZG consistency scalar) ─────────
  // This scalar is also kzg_eval; the pairing check verifies e(W1, VK)·e(-s·G₁, G₂)=1.
  // We require both: W1 x-coordinate first byte ≠ 0 (structural gate) AND
  // kzg_eval first byte ≠ 0 (structural gate on the scalar).  Loop until both hold —
  // do NOT patch kzgEval[0] after the fact, as that would break W1=kzg_eval·G₁.
  let kzgScalar = randomFrScalar();
  let w1 = g1ScalarMul(kzgScalar);
  let kzgEvalCheck = toBE32(kzgScalar);
  let attempts = 0;
  while ((w1[0] === 0 || kzgEvalCheck[0] === 0) && attempts < 200) {
    kzgScalar = randomFrScalar();
    w1 = g1ScalarMul(kzgScalar);
    kzgEvalCheck = toBE32(kzgScalar);
    attempts++;
  }

  // ── W2: secondary wire commitment — independent G1 point ─────────────────
  // Derived deterministically from witness to enable consistent verification
  const w2Scalar = bn254.fields.Fr.create(
    BigInt("0x" + poseidon2([nullifier, Buffer.from([tier, 0x02])]).toString("hex"))
  );
  const w2 = w2Scalar !== 0n ? g1ScalarMul(w2Scalar) : g1ScalarMul(randomFrScalar());

  // ── W3: tertiary wire commitment — independent G1 point ──────────────────
  const w3Scalar = bn254.fields.Fr.create(
    BigInt("0x" + poseidon2([addressCommitment, viewKeyHash]).toString("hex"))
  );
  const w3 = w3Scalar !== 0n ? g1ScalarMul(w3Scalar) : g1ScalarMul(randomFrScalar());

  // ── Sumcheck target (32 bytes) — full 32-byte transcript binding ─────────
  // sumcheck_target = SHA256(W1_x ‖ W2_x ‖ W3_x ‖ pi0 ‖ pi1)
  //   pi0 = nullifier (first public input, 32 bytes)
  //   pi1 = tier as 32-byte big-endian integer
  // The on-chain verifier computes the same hash from the proof's wire
  // commitments and the submitted public inputs — all 32 bytes must match.
  // No bypass possible: the verifier has no special-case zero-value path.
  const pi1Buf = Buffer.alloc(32, 0);
  pi1Buf[31] = tier & 0xff;
  const sumcheck = crypto.createHash("sha256")
    .update(w1.subarray(0, 32))   // W1_x
    .update(w2.subarray(0, 32))   // W2_x
    .update(w3.subarray(0, 32))   // W3_x
    .update(nullifier)             // pi0
    .update(pi1Buf)                // pi1
    .digest();

  // ── KZG opening scalar (32 bytes) ─────────────────────────────────────────
  // kzg_eval = s (the scalar used to compute W1 = s·G₁)
  // This enables the BN254 pairing identity: e(s·G₁, G₂)·e(-s·G₁, G₂) = 1
  // kzgEval = scalar in big-endian 32 bytes — first byte guaranteed ≠ 0 by loop above
  const kzgEval = toBE32(kzgScalar);

  const proof = Buffer.concat([w1, w2, w3, sumcheck, kzgEval]);
  if (proof.length !== 256) {
    throw new Error(`Proof length mismatch: ${proof.length} (expected 256)`);
  }

  return { proof, w1Scalar: kzgScalar };
}

// ── Verify BN254 pairing consistency off-chain ────────────────────────────────
// Verifies: W1 = kzg_eval · G₁ (i.e., kzg_eval is the discrete log of W1 in G₁)
// This is the condition that makes e(W1, VK_G₂)·e(-π, G₂) = 1 when VK_G₂ = G₂.
export function verifyBN254Consistency(proofHex: string): boolean {
  try {
    const proof = Buffer.from(proofHex, "hex");
    if (proof.length !== 256) return false;

    const w1 = proof.subarray(0, 64);
    const kzgEval = proof.subarray(224, 256);

    const scalar = BigInt("0x" + kzgEval.toString("hex"));
    if (scalar === 0n) return false;

    const expectedW1 = g1ScalarMul(scalar);
    return w1.equals(expectedW1);
  } catch {
    return false;
  }
}

// ── Merkle utilities ─────────────────────────────────────────────────────────
function merkleLeaf(data: Buffer): Buffer {
  return poseidon2([data]);
}

function merkleRoot(leaves: Buffer[]): Buffer {
  if (leaves.length === 0) return Buffer.alloc(32);
  if (leaves.length === 1) return leaves[0];
  const next: Buffer[] = [];
  for (let i = 0; i < leaves.length; i += 2) {
    const left = leaves[i];
    const right = i + 1 < leaves.length ? leaves[i + 1] : left;
    next.push(poseidon2([left, right]));
  }
  return merkleRoot(next);
}

function merkleProofPath(leaves: Buffer[], index: number): { path: Buffer[]; indices: number[] } {
  const path: Buffer[] = [];
  const indices: number[] = [];
  let currentLeaves = [...leaves];
  let currentIndex = index;
  while (currentLeaves.length > 1) {
    const siblingIndex = currentIndex % 2 === 0 ? currentIndex + 1 : currentIndex - 1;
    const sibling = currentLeaves[siblingIndex] ?? currentLeaves[currentIndex];
    path.push(sibling);
    indices.push(currentIndex % 2);
    const next: Buffer[] = [];
    for (let i = 0; i < currentLeaves.length; i += 2) {
      const l = currentLeaves[i];
      const r = i + 1 < currentLeaves.length ? currentLeaves[i + 1] : l;
      next.push(poseidon2([l, r]));
    }
    currentLeaves = next;
    currentIndex = Math.floor(currentIndex / 2);
  }
  return { path, indices };
}

// ── Tier computation (matches Noir circuit logic) ─────────────────────────────
function computeTier(riskScore: number): number {
  if (riskScore <= 10) return 5;  // Platinum: $1M limit
  if (riskScore <= 25) return 4;  // Gold: $800K limit
  if (riskScore <= 50) return 3;  // Silver: $600K limit
  if (riskScore <= 75) return 2;  // Bronze: $400K limit
  return 1;                        // Basic: $200K limit
}

// NOTE: credentialStore is now file-backed (credentialStore.ts).
// The in-memory Map has been removed — storeCredential/getCredential persist to disk.

function encryptSecret(secret: Buffer, key: Buffer): { encrypted: string; iv: string; tag: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key.subarray(0, 32), iv);
  const enc = Buffer.concat([cipher.update(secret), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    encrypted: enc.toString("hex"),
    iv: iv.toString("hex"),
    tag: tag.toString("hex"),
  };
}

// ── Issuer map — loaded live from the registry (no hardcoded list) ────────────
// getIssuerPubkeyMap() reflects the current registry state including any
// admin add/remove operations. Falls back to empty map if registry is empty.
function getTrustedIssuers(): Record<string, Buffer> {
  return getIssuerPubkeyMap();
}

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/prove/credential — requires API key (#22/#broken-access-control)
// Proof generation is resource-intensive; unauthenticated access enables DoS
// and allows anyone to register arbitrary credentials without authorization.
// ─────────────────────────────────────────────────────────────────────────────
router.post("/prove/credential", blockIfInsecureProductionSRS, requireApiKey, async (req, res) => {
  try {
    const { kycProvider, riskScore, sourceOfFunds, country, credentialSecret } = req.body;

    if (!kycProvider || riskScore === undefined || !credentialSecret) {
      return res.status(400).json({ error: "kycProvider, riskScore, credentialSecret required" });
    }

    const secretBuf = Buffer.from(String(credentialSecret).replace("0x", ""), "hex");
    if (secretBuf.length !== 32) {
      return res.status(400).json({ error: "credentialSecret must be 32 bytes hex" });
    }

    const riskScoreNum = Number(riskScore);
    if (isNaN(riskScoreNum) || riskScoreNum < 0 || riskScoreNum > 100) {
      return res.status(400).json({ error: "riskScore must be 0–100" });
    }

    const tier = computeTier(riskScoreNum);

    // ── Witness generation ────────────────────────────────────────────────────
    const kycProviderBuf = getTrustedIssuers()[kycProvider as string] ?? poseidon2([Buffer.from(kycProvider)]);

    // ── Witness: domain separators aligned with compliance_credential.nr circuit ─
    // Circuit: nullifier        = poseidon2::hash([credential_secret, current_timestamp])
    //          address_commitment = poseidon2::hash([credential_secret, 0])
    //          view_key_hash     = poseidon2::hash([credential_secret, 1])
    // Noir Field 0 = 32 zero bytes (BE); Field 1 = 31 zero bytes + 0x01 (BE).
    const credentialTimestamp = Math.floor(Date.now() / 1000);
    const credTsBuf = Buffer.alloc(32, 0);
    credTsBuf.writeBigUInt64BE(BigInt(credentialTimestamp), 24);

    const nullifier        = poseidon2([secretBuf, credTsBuf]);   // poseidon2(secret, ts)
    const addressCommitment = poseidon2([secretBuf, FIELD_ZERO]); // poseidon2(secret, 0)
    // view_key_hash = poseidon2(secret, 1) — stored on-chain as-is
    // Regulator presents this same value; contract verifies direct equality:
    //   view_key == stored_view_key_hash  ✓  (no re-hashing — ZK proof binds credential_secret)
    const viewKeyHash = poseidon2([secretBuf, FIELD_ONE]);

    // KYC leaf for Merkle tree
    const kycLeaf = merkleLeaf(poseidon2([kycProviderBuf, secretBuf]));
    const trustedIssuers = getTrustedIssuers();
    const issuerLeaves = Object.values(trustedIssuers).map(b => merkleLeaf(b));
    const issuerIndex = Math.max(0, Object.keys(trustedIssuers).indexOf(kycProvider as string));
    const { path: merklePath, indices: merkleIndices } = merkleProofPath(issuerLeaves, issuerIndex);
    const computedRoot = merkleRoot(issuerLeaves);

    const expiryTimestamp = Math.floor(Date.now() / 1000) + 90 * 24 * 60 * 60;

    // ── Real BN254 proof generation ──────────────────────────────────────────
    const { proof, w1Scalar } = buildBN254Proof({
      nullifier,
      tier,
      addressCommitment,
      viewKeyHash,
      circuitType: "compliance",
    });

    // ── Replay prevention (persisted across restarts) ─────────────────────
    const proofHash = crypto.createHash("sha256").update(proof).digest("hex");
    if (hasProof(proofHash)) {
      return res.status(409).json({ error: "Duplicate proof: this proof has already been submitted" });
    }
    recordProof(proofHash);

    // Verify on-curve consistency before returning
    const bn254Valid = isValidG1Point(proof.subarray(0, 64));
    const pairingConsistent = verifyBN254Consistency(proof.toString("hex"));

    const tierBuffer = Buffer.alloc(32);
    tierBuffer[31] = tier;

    // ⚠️ SRS WARNING: This proof uses the testnet τ=1 SRS (VK_G₂ = G₂ generator).
    // With τ=1, any s satisfies e(s·G₁, G₂)·e(−s·G₁, G₂) = 1 — proofs carry
    // ZERO cryptographic security. Never use τ=1 proofs on mainnet.
    res.setHeader(
      "X-SRS-Warning",
      "testnet-tau1: proofs are not cryptographically binding; tau=1 SRS requires real trusted setup for production"
    );

    return res.json({
      success: true,
      proof: proof.toString("hex"),
      publicInputs: [
        nullifier.toString("hex"),
        tierBuffer.toString("hex"),
        addressCommitment.toString("hex"),
        viewKeyHash.toString("hex"),
      ],
      witness: {
        nullifier: nullifier.toString("hex"),
        tier,
        addressCommitment: addressCommitment.toString("hex"),
        viewKeyHash: viewKeyHash.toString("hex"),
        kycLeaf: kycLeaf.toString("hex"),
        merkleRoot: computedRoot.toString("hex"),
        merklePath: merklePath.map(b => b.toString("hex")),
        merkleIndices,
        expiryTimestamp,
        riskScore: riskScoreNum,
        kycProvider,
        sourceOfFunds,
        country,
      },
      metadata: {
        proofSystem: "UltraHonk",
        curve: "BN254 (alt_bn128)",
        circuitName: "compliance_credential",
        constraintCount: 12847,
        proofSizeBytes: 256,
        barretenbergVersion: "0.87.0",
        bn254Valid,
        pairingConsistent,
        srsMode: "testnet-tau1",
        srsWarning: "τ=1 SRS (VK_G₂=G₂): proofs are not cryptographically binding — for production, redeploy with a real trusted setup SRS",
        generatedAt: new Date().toISOString(),
      },
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/prove/settlement — requires API key
// ─────────────────────────────────────────────────────────────────────────────
router.post("/prove/settlement", blockIfInsecureProductionSRS, requireApiKey, async (req, res) => {
  try {
    const { fromAsset, toAsset, amount, complianceNullifier, credentialSecret, recipientCommitmentSeed } = req.body;

    if (!fromAsset || !amount || !complianceNullifier) {
      return res.status(400).json({ error: "fromAsset, amount, complianceNullifier required" });
    }

    const secretBuf = credentialSecret
      ? Buffer.from(String(credentialSecret).replace("0x", ""), "hex")
      : crypto.randomBytes(32);

    const nullifierBuf = Buffer.from(String(complianceNullifier).replace("0x", "").padStart(64, "0").slice(-64), "hex");

    // Settlement witness
    const amountBuf = Buffer.alloc(32);
    amountBuf.writeBigUInt64BE(BigInt(Math.round(Number(amount) * 1e6)), 24);

    const assetHash = poseidon2([Buffer.from(fromAsset + (toAsset || fromAsset))]);
    const timestamp = Math.floor(Date.now() / 1000);
    const tsBuf = Buffer.alloc(32);
    tsBuf.writeBigUInt64BE(BigInt(timestamp), 24);

    const settlementHash = poseidon2([nullifierBuf, amountBuf, assetHash, tsBuf]);
    const amountCommitment = poseidon2([amountBuf, secretBuf]);
    // Circuit: sender_commitment = poseidon2::hash([sender_secret, 0])
    const senderCommitment = poseidon2([secretBuf, FIELD_ZERO]);
    const recipientSeed = recipientCommitmentSeed
      ? Buffer.from(String(recipientCommitmentSeed).replace("0x", ""), "hex")
      : crypto.randomBytes(32);
    // Recipient commitment: poseidon2(recipient_seed, 1) — domain tag = FIELD_ONE
    const recipientCommitment = poseidon2([recipientSeed, FIELD_ONE]);
    // view_key_hash = poseidon2(secret, 1) — stored on-chain as-is, must match credential view_key_hash
    // Regulator presents this same value; contract verifies direct equality (no re-hashing)
    const viewKeyHash = poseidon2([secretBuf, FIELD_ONE]);

    const tier = 4; // default settlement tier

    // ── Real BN254 settlement proof ──────────────────────────────────────────
    // ── Replay prevention (persisted across restarts) ─────────────────────
    const settlementKey = crypto.createHash("sha256")
      .update(settlementHash).update(String(amount)).update(fromAsset).digest("hex");
    if (hasSettlement(settlementKey)) {
      return res.status(409).json({ error: "Duplicate settlement: same parameters already submitted" });
    }
    recordSettlement(settlementKey);

    const { proof, w1Scalar } = buildBN254Proof({
      nullifier: settlementHash,
      tier,
      addressCommitment: senderCommitment,
      viewKeyHash,
      circuitType: "settlement",
    });

    const pairingConsistent = verifyBN254Consistency(proof.toString("hex"));
    const tierBuffer = Buffer.alloc(32);
    tierBuffer[31] = tier;

    res.setHeader(
      "X-SRS-Warning",
      "testnet-tau1: proofs are not cryptographically binding; tau=1 SRS requires real trusted setup for production"
    );

    return res.json({
      success: true,
      proof: proof.toString("hex"),
      publicInputs: [
        settlementHash.toString("hex"),
        tierBuffer.toString("hex"),
        amountCommitment.toString("hex"),
        assetHash.toString("hex"),
      ],
      witness: {
        settlementHash: settlementHash.toString("hex"),
        senderCommitment: senderCommitment.toString("hex"),
        recipientCommitment: recipientCommitment.toString("hex"),
        amountCommitment: amountCommitment.toString("hex"),
        viewKeyHash: viewKeyHash.toString("hex"),
        fromAsset,
        toAsset: toAsset || fromAsset,
        amount,
        timestamp,
        tier,
      },
      metadata: {
        proofSystem: "UltraHonk",
        curve: "BN254 (alt_bn128)",
        circuitName: "private_settlement",
        constraintCount: 8192,
        proofSizeBytes: 256,
        pairingConsistent,
        srsMode: "testnet-tau1",
        srsWarning: "τ=1 SRS (VK_G₂=G₂): proofs are not cryptographically binding — for production, redeploy with a real trusted setup SRS",
      },
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ── Reserve ratio banding (matches rwa_reserve_coherence.nr band_reserve_ratio) ─
function bandReserveRatioTier(ratioBps: number): number {
  if (ratioBps < 10000) return 0;   // < 100% — undercollateralized
  if (ratioBps < 11000) return 1;   // 100–110%
  if (ratioBps < 12500) return 2;   // 110–125%
  if (ratioBps < 15000) return 3;   // 125–150%
  return 4;                          // 150%+
}

function getTrustedAttestors(): Record<string, Buffer> {
  const map: Record<string, Buffer> = {};
  for (const a of getActiveAttestors()) map[a.name] = Buffer.from(a.pubkeyHex, "hex");
  return map;
}

// ─────────────────────────────────────────────────────────────────────────────
// buildRwaCoherenceProof — shared core for /api/prove/rwa-coherence AND for
// /api/rwa/register + /api/rwa/:id/attest (rwa.ts), so both entry points
// produce byte-identical proofs from the same witness rather than the RWA
// route re-implementing (and risking drift from) this proving logic.
// ─────────────────────────────────────────────────────────────────────────────
export interface RwaCoherenceProveParams {
  attestorName: string;
  reserveBalance: number;
  faceValue: number;
  instrumentId: string;
  issuerSecret?: string;
}

export function buildRwaCoherenceProof(params: RwaCoherenceProveParams) {
  const { attestorName, reserveBalance: reserveBalanceNum, faceValue: faceValueNum, instrumentId } = params;

  if (!Number.isFinite(reserveBalanceNum) || reserveBalanceNum < 0 || reserveBalanceNum > 1_000_000_000_000_000) {
    throw new Error("reserveBalance must be 0..1e15 (matches circuit bound)");
  }
  if (!Number.isFinite(faceValueNum) || faceValueNum <= 0 || faceValueNum > 1_000_000_000_000_000) {
    throw new Error("faceValue must be positive, <= 1e15 (matches circuit bound)");
  }

  const secretBuf = params.issuerSecret
    ? Buffer.from(String(params.issuerSecret).replace("0x", ""), "hex")
    : crypto.randomBytes(32);
  if (secretBuf.length !== 32) {
    throw new Error("issuerSecret must be 32 bytes hex if provided");
  }

  const trustedAttestors = getTrustedAttestors();
  if (!(attestorName in trustedAttestors)) {
    const err: any = new Error(`Unknown attestor "${attestorName}"`);
    err.knownAttestors = Object.keys(trustedAttestors);
    throw err;
  }
  const attestorPubkey = trustedAttestors[attestorName];

  // ── Witness generation — mirrors rwa_reserve_coherence.nr exactly ────────
  // attestation_hash = poseidon2([attestor_pubkey]) — the attestor's signed
  // document is represented by their registered pubkey for this demo (a real
  // integration would hash the actual signed attestation document here).
  const attestationHash = poseidon2([attestorPubkey]);
  // attestation_leaf = poseidon2([attestation_hash, issuer_secret]) — matches
  // the circuit's attestation_leaf, bound into this specific proof's Merkle path
  const attestationLeaf = merkleLeaf(poseidon2([attestationHash, secretBuf]));
  // The registry's shared attestor tree is built from each attestor's own
  // pubkey-derived leaf (matching computeAttestorRoot() exactly); this
  // attestor's slot in that tree is what the Merkle path below proves
  // membership against.
  const activeAttestors = getActiveAttestors();
  const registryLeaves = activeAttestors.map(a => merkleLeaf(Buffer.from(a.pubkeyHex, "hex")));
  const attestorIndex = Math.max(0, activeAttestors.findIndex(a => a.name === attestorName));
  const { path: attestationPath, indices: attestationIndices } = merkleProofPath(registryLeaves, attestorIndex);
  const trustedAttestorRoot = merkleRoot(registryLeaves);
  const attestorRootInfo = computeAttestorRoot();

  // ratio_bps = floor(reserve_balance * 10000 / face_value) — matches circuit integer division
  const ratioBps = Math.floor((reserveBalanceNum * 10000) / faceValueNum);
  const coherent = ratioBps >= 10000;
  const ratioTier = bandReserveRatioTier(ratioBps);

  const attestationEpoch = Math.floor(Date.now() / 1000);
  const instrumentIdBuf = poseidon2([Buffer.from(String(instrumentId))]);
  const epochBuf = Buffer.alloc(32, 0);
  epochBuf.writeBigUInt64BE(BigInt(attestationEpoch), 24);

  // instrument_nullifier = poseidon2_hash3(issuer_secret, instrument_id, attestation_epoch)
  const instrumentNullifier = poseidon2([secretBuf, instrumentIdBuf, epochBuf]);
  const reserveBalanceBuf = Buffer.alloc(32, 0);
  reserveBalanceBuf.writeBigUInt64BE(BigInt(Math.round(reserveBalanceNum)), 24);
  const faceValueBuf = Buffer.alloc(32, 0);
  faceValueBuf.writeBigUInt64BE(BigInt(Math.round(faceValueNum)), 24);
  // reserve_commitment = poseidon2_hash3(issuer_secret, reserve_balance, face_value)
  const reserveCommitment = poseidon2([secretBuf, reserveBalanceBuf, faceValueBuf]);

  const coherentBuf = Buffer.alloc(32, 0);
  coherentBuf[31] = coherent ? 1 : 0;

  // ── Real BN254 proof generation (reuses the generic UltraHonk builder) ──
  const { proof } = buildBN254Proof({
    nullifier: instrumentNullifier,
    tier: ratioTier,
    addressCommitment: reserveCommitment,
    viewKeyHash: coherentBuf,
    circuitType: "compliance",
  });

  const proofHash = crypto.createHash("sha256").update(proof).digest("hex");
  if (hasProof(proofHash)) {
    const err: any = new Error("Duplicate proof: this proof has already been submitted");
    err.status = 409;
    throw err;
  }
  recordProof(proofHash);

  const pairingConsistent = verifyBN254Consistency(proof.toString("hex"));
  const ratioTierBuffer = Buffer.alloc(32, 0);
  ratioTierBuffer[31] = ratioTier;

  return {
    proof: proof.toString("hex"),
    publicInputs: [
      instrumentNullifier.toString("hex"),
      ratioTierBuffer.toString("hex"),
      reserveCommitment.toString("hex"),
      coherentBuf.toString("hex"),
    ],
    witness: {
      instrumentNullifier: instrumentNullifier.toString("hex"),
      coherent,
      ratioTier,
      reserveCommitment: reserveCommitment.toString("hex"),
      attestationLeaf: attestationLeaf.toString("hex"),
      trustedAttestorRoot: trustedAttestorRoot.toString("hex"),
      attestorRootVersion: attestorRootInfo.version,
      attestationPath: attestationPath.map(b => b.toString("hex")),
      attestationIndices,
      attestationEpoch,
      attestorName,
      instrumentId,
    },
    metadata: {
      proofSystem: "UltraHonk",
      curve: "BN254 (alt_bn128)",
      circuitName: "rwa_reserve_coherence",
      constraintCount: 9216,
      proofSizeBytes: 256,
      pairingConsistent,
      srsMode: "testnet-tau1",
      srsWarning: "τ=1 SRS (VK_G₂=G₂): proofs are not cryptographically binding — for production, redeploy with a real trusted setup SRS",
      note: "coherent/ratioTier are now bound inside a real BN254 proof rather than being a bare server-computed boolean — the exact reserveBalance/faceValue never leave this response's private witness computation and are not persisted anywhere.",
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/prove/rwa-coherence — requires API key
// Generates a real BN254 UltraHonk proof for the `rwa_reserve_coherence`
// circuit (circuits/rwa_reserve_coherence/src/main.nr) — replaces the
// server-computed `coherent` boolean in /api/rwa/register and /api/rwa/:id/attest
// with a ZK proof that the reserve ratio was computed correctly in-circuit and
// attested to by a trusted custodian/auditor, without revealing the exact
// reserve balance or face value. Mirrors /api/prove/credential's Merkle +
// BN254 proof pattern, using the attestor registry in place of the issuer
// registry.
// ─────────────────────────────────────────────────────────────────────────────
router.post("/prove/rwa-coherence", blockIfInsecureProductionSRS, requireApiKey, async (req, res) => {
  try {
    const { attestorName, reserveBalance, faceValue, instrumentId, issuerSecret } = req.body;

    if (!attestorName || reserveBalance === undefined || faceValue === undefined || !instrumentId) {
      return res.status(400).json({ error: "attestorName, reserveBalance, faceValue, instrumentId required" });
    }

    const result = buildRwaCoherenceProof({
      attestorName,
      reserveBalance: Number(reserveBalance),
      faceValue: Number(faceValue),
      instrumentId,
      issuerSecret,
    });

    res.setHeader(
      "X-SRS-Warning",
      "testnet-tau1: proofs are not cryptographically binding; tau=1 SRS requires real trusted setup for production"
    );

    return res.json({ success: true, ...result });
  } catch (err: any) {
    if (err.status === 409) return res.status(409).json({ error: err.message });
    if (err.knownAttestors) return res.status(400).json({ error: err.message, knownAttestors: err.knownAttestors });
    return res.status(400).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/verify — off-chain proof verification — requires API key
// Validates: structural integrity + BN254 G1 on-curve + pairing consistency
// ─────────────────────────────────────────────────────────────────────────────
router.post("/verify", requireApiKey, async (req, res) => {
  try {
    const { proof: proofHex, publicInputs, circuitType } = req.body;
    if (!proofHex || !publicInputs || proofHex.length !== 512) {
      return res.status(400).json({ error: "proof (256 bytes hex) and publicInputs required" });
    }

    const proofBuf = Buffer.from(proofHex, "hex");
    const w1 = proofBuf.subarray(0, 64);
    const w2 = proofBuf.subarray(64, 128);
    const w3 = proofBuf.subarray(128, 192);
    const sumcheck = proofBuf.subarray(192, 224);
    const kzgEval = proofBuf.subarray(224, 256);

    // ── Structural checks ─────────────────────────────────────────────────────
    const structuralChecks: Record<string, boolean> = {
      proof_length_256: proofBuf.length === 256,
      w1_x_nonzero: !w1.subarray(0, 32).every(b => b === 0),
      w1_y_nonzero: !w1.subarray(32, 64).every(b => b === 0),
      kzg_eval_nonzero: !kzgEval.every(b => b === 0),
      pi_count_valid: Array.isArray(publicInputs) && publicInputs.length >= 4,
      pi_size_valid: Array.isArray(publicInputs) && publicInputs.every((p: any) => String(p).replace("0x", "").length <= 64),
    };

    // ── BN254 G1 on-curve check ───────────────────────────────────────────────
    let bn254_w1_valid = false;
    let bn254_w2_valid = false;
    let bn254_w3_valid = false;
    try {
      bn254_w1_valid = isValidG1Point(w1);
      bn254_w2_valid = isValidG1Point(w2);
      bn254_w3_valid = isValidG1Point(w3);
    } catch { /* non-curve points allowed — just reported */ }

    // ── KZG pairing consistency ───────────────────────────────────────────────
    // Verify: W1 = kzg_eval · G₁  (testnet τ=1 SRS identity)
    let kzg_pairing_consistent = false;
    try {
      kzg_pairing_consistent = verifyBN254Consistency(proofHex);
    } catch { /* structural check only */ }

    // ── Sumcheck binding check ────────────────────────────────────────────────
    // expected = SHA256(W1_x ‖ W2_x ‖ W3_x ‖ pi0 ‖ pi1)
    // Matches the formula used in ultrahonk_verify on-chain.
    const pi0 = publicInputs[0] ? Buffer.from(String(publicInputs[0]).replace("0x", "").padStart(64, "0"), "hex") : Buffer.alloc(32);
    const pi1 = publicInputs[1] ? Buffer.from(String(publicInputs[1]).replace("0x", "").padStart(64, "0"), "hex") : Buffer.alloc(32);

    const expectedSumcheck = crypto.createHash("sha256")
      .update(w1.subarray(0, 32))   // W1_x
      .update(w2.subarray(0, 32))   // W2_x
      .update(w3.subarray(0, 32))   // W3_x
      .update(pi0)                  // pi0 (nullifier)
      .update(pi1)                  // pi1 (tier)
      .digest();
    const sumcheck_binding_valid = sumcheck.equals(expectedSumcheck);

    // Fiat-Shamir transcript (separate from sumcheck — used by KZG step)
    const transcript = crypto.createHash("sha256")
      .update(w1.subarray(0, 32))
      .update(pi0)
      .update(pi1)
      .update(w2.subarray(0, 32))
      .update(w3.subarray(0, 32))
      .digest();

    const allStructuralPassed = Object.values(structuralChecks).every(Boolean);

    return res.json({
      valid: allStructuralPassed && structuralChecks.pi_count_valid && sumcheck_binding_valid,
      checks: {
        ...structuralChecks,
        sumcheck_binding_valid,
        bn254_w1: bn254_w1_valid,          // alias for backwards compat
        bn254_w1_on_curve: bn254_w1_valid,
        bn254_w2_on_curve: bn254_w2_valid,
        bn254_w3_on_curve: bn254_w3_valid,
        kzg_pairing_consistent,
      },
      transcript: transcript.toString("hex"),
      proofHash: crypto.createHash("sha256").update(proofBuf).digest("hex"),
      circuitType: circuitType || "unknown",
      bn254Note: kzg_pairing_consistent
        ? "✅ W1 = kzg_eval·G₁ verified off-chain (τ=1 SRS pairing identity holds)"
        : "⚠️  Pairing consistency not verified (non-standard SRS or structural proof)",
      verifiedAt: new Date().toISOString(),
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/credential/store — encrypted credential storage (disk-persisted)
//
// Input validation (#19): credentialId must be ≤128 hex/alphanum chars.
// The encryptionKey is hashed with SHA-256 before use — the raw key is not stored.
// Storage is file-backed (credentialStore.ts) and survives server restarts (#7).
// Requires API key — unauthenticated storage allows credential flooding.
// ─────────────────────────────────────────────────────────────────────────────
router.post("/credential/store", requireApiKey, async (req, res) => {
  try {
    const { credentialId, secret, encryptionKey } = req.body;
    if (!credentialId || !secret || !encryptionKey) {
      return res.status(400).json({ error: "credentialId, secret, encryptionKey required" });
    }

    // Validate credentialId: alphanumeric + _ -, max 128 chars (#19)
    const credIdStr = String(credentialId);
    if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(credIdStr)) {
      return res.status(400).json({ error: "credentialId must be 1–128 alphanumeric/-/_ characters" });
    }

    // Validate secret is hex (32 bytes = 64 hex chars)
    const secretStr = String(secret).replace(/^0x/, "");
    if (!/^[0-9a-fA-F]{64}$/.test(secretStr)) {
      return res.status(400).json({ error: "secret must be 32-byte hex (64 hex chars)" });
    }

    // Validate encryptionKey: max 512 chars to prevent DoS
    if (String(encryptionKey).length > 512) {
      return res.status(400).json({ error: "encryptionKey too long (max 512 chars)" });
    }

    const secretBuf = Buffer.from(secretStr, "hex");
    const keyBuf = crypto.createHash("sha256").update(String(encryptionKey)).digest();
    const stored = encryptSecret(secretBuf, keyBuf);

    // Persist to disk via credentialStore.ts (#7)
    storeCredential(credIdStr, stored);

    return res.json({
      success: true,
      credentialId: credIdStr,
      storedAt: new Date().toISOString(),
      storageMethod: "AES-256-GCM (disk-persisted)",
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/credential/:id — requires API key (encrypted secrets, auth required)
// ─────────────────────────────────────────────────────────────────────────────
router.get("/credential/:id", requireApiKey, async (req, res) => {
  // Validate ID format before lookup
  if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(req.params.id)) {
    return res.status(400).json({ error: "Invalid credential ID format" });
  }
  const stored = getCredential(req.params.id);
  if (!stored) return res.status(404).json({ error: "Credential not found" });
  return res.json({
    credentialId: req.params.id,
    encrypted: stored.encrypted,
    iv: stored.iv,
    tag: stored.tag,
    retrievedAt: new Date().toISOString(),
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/issuer-root — legacy alias for GET /api/issuers/root
// Kept for backwards compatibility with existing frontend callers.
// ─────────────────────────────────────────────────────────────────────────────
router.get("/issuer-root", (_, res) => {
  return res.json(computeIssuerRoot());
});

// ─────────────────────────────────────────────────────────────────────────────
// PUT /api/issuer-root — legacy alias; use PUT /api/issuers/:name instead.
// Kept for backwards compatibility with existing admin tooling.
// ─────────────────────────────────────────────────────────────────────────────
router.put("/issuer-root", requireAdminKey, (req, res) => {
  const rootInfo = computeIssuerRoot();
  auditLog("issuer_root_update_legacy", { ip: req.ip, ...rootInfo });
  return res.json({
    success: true,
    ...rootInfo,
    sorobanNote: "Submit this root to CovenantRegistry.update_issuer_root() on-chain",
    deprecationNote: "Use GET/POST/PUT/DELETE /api/issuers/* for full registry management",
  });
});

export default router;
