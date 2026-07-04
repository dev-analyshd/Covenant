#!/usr/bin/env node
// ============================================================================
// Covenant — VK Update Script
// ============================================================================
// Computes the correct 128-byte BN254 G₂ generator point (τ=1 testnet SRS
// VK) and submits it to CovenantRegistry::update_vk on Stellar testnet.
//
// Usage:
//   node scripts/update-vk.mjs [--dry-run] [--circuit compliance|settlement]
//
// The τ=1 testnet SRS uses VK_G₂ = G₂_generator (the standard BN254 G₂
// base point). This is the only VK that satisfies the on-chain pairing check
// e(W1, VK_G₂)·e(−π, G₂) = 1 when W1 = s·G₁ and π = s·G₁.
//
// For mainnet: replace VK_G₂ with the output of a real Powers-of-Tau ceremony
// (e.g. Hermez / Perpetual Powers of Tau at depth ≥ 2^23 for 12K constraints).
//
// CovenantRegistry::update_vk expects 128 bytes:
//   [  0.. 63]  G₂.x — two 32-byte big-endian Fp elements (x.c1 ‖ x.c0)
//   [ 64..127]  G₂.y — two 32-byte big-endian Fp elements (y.c1 ‖ y.c0)
//
// Note: BN254 G₂ is defined over Fp2 = Fp[u]/(u²+1), so each coordinate
// is a pair (c0, c1) of Fp elements. Barretenberg's encoding is c1‖c0.
// ============================================================================

import { readFileSync } from "fs";
import { SorobanRpc, TransactionBuilder, Networks, Keypair, Contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";

// ── BN254 G₂ generator (standard, τ=1 VK) ───────────────────────────────────
// Source: EIP-197 / alt_bn128 spec — these are the canonical BN254 G₂ coordinates.
// G₂ is defined over Fp2. Soroban's bn254 host functions expect each Fp2
// coordinate encoded as c1‖c0, each component big-endian (verified against
// soroban-env-host `crypto/bn254.rs::bn254_field_element_deserialize`, which
// reverses the buffer before handing it to arkworks — see contract comments).
//
// Fixed July 3 2026 — the previous version of this file had the c1/c0 labels
// swapped relative to the concatenation order.
// Fixed July 3 2026 (second pass) — that fix still had the c0/c1 *values*
// swapped within each coordinate (produced "point not on curve" instead of
// a deserialization error). Verified directly against @noble/curves bn254
// G2 base point affine x.c0/x.c1/y.c0/y.c1. Values below are ordered
// exactly as they must appear on the wire.
//
// G₂.x:
//   c1 = 0x198e9393920d483a7260bfb731fb5d25f1aa493335a9e71297e485b7aef312c2
//   c0 = 0x1800deef121f1e76426a00665e5c4479674322d4f75edadd46debd5cd992f6ed
// G₂.y:
//   c1 = 0x090689d0585ff075ec9e99ad690c3395bc4b313370b38ef355acdadcd122975b
//   c0 = 0x12c85ea5db8c6deb4aab71808dcb408fe3d1e7690c43d37b4ce6cc0166fa7daa

const G2_X_C1 = "198e9393920d483a7260bfb731fb5d25f1aa493335a9e71297e485b7aef312c2";
const G2_X_C0 = "1800deef121f1e76426a00665e5c4479674322d4f75edadd46debd5cd992f6ed";
const G2_Y_C1 = "090689d0585ff075ec9e99ad690c3395bc4b313370b38ef355acdadcd122975b";
const G2_Y_C0 = "12c85ea5db8c6deb4aab71808dcb408fe3d1e7690c43d37b4ce6cc0166fa7daa";

// 128-byte VK: x.c1 ‖ x.c0 ‖ y.c1 ‖ y.c0
const VK_BYTES = Buffer.from(G2_X_C1 + G2_X_C0 + G2_Y_C1 + G2_Y_C0, "hex");

if (VK_BYTES.length !== 128) {
  console.error(`VK must be 128 bytes, got ${VK_BYTES.length}`);
  process.exit(1);
}

// ── Contract IDs ─────────────────────────────────────────────────────────────
const contractIds = JSON.parse(
  readFileSync(new URL("../artifacts/covenant/public/contract-ids.json", import.meta.url), "utf-8")
);
const REGISTRY_ID = contractIds.covenantRegistry;
if (!REGISTRY_ID) {
  console.error("covenantRegistry not found in contract-ids.json");
  process.exit(1);
}

// ── Parse flags ───────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const circuitArg = args.find(a => a.startsWith("--circuit="))?.split("=")[1] ?? "compliance";
if (!["compliance", "settlement"].includes(circuitArg)) {
  console.error("--circuit must be 'compliance' or 'settlement'");
  process.exit(1);
}

// ── Stellar config ────────────────────────────────────────────────────────────
const secret = process.env.STELLAR_SECRET;
if (!secret && !dryRun) {
  console.error("STELLAR_SECRET env var required (not set). Use --dry-run to skip submission.");
  process.exit(1);
}

const rpcUrl = process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
const networkPassphrase = process.env.STELLAR_NETWORK === "mainnet"
  ? Networks.PUBLIC
  : Networks.TESTNET;

console.log("═══════════════════════════════════════════════════");
console.log("  Covenant VK Update Script");
console.log("═══════════════════════════════════════════════════");
console.log(`  Circuit:    ${circuitArg}`);
console.log(`  Network:    ${networkPassphrase === Networks.PUBLIC ? "MAINNET" : "testnet"}`);
console.log(`  Registry:   ${REGISTRY_ID}`);
console.log(`  VK (hex):   ${VK_BYTES.toString("hex").slice(0, 32)}…`);
console.log(`  VK size:    ${VK_BYTES.length} bytes`);
console.log(`  Dry run:    ${dryRun}`);
console.log("═══════════════════════════════════════════════════\n");

if (networkPassphrase === Networks.PUBLIC) {
  console.error("⛔  MAINNET DETECTED. For mainnet you MUST use a real Powers-of-Tau VK.");
  console.error("   The τ=1 testnet VK provides ZERO cryptographic security on mainnet.");
  if (!args.includes("--i-have-a-real-vk")) {
    console.error("   Re-run with --i-have-a-real-vk to acknowledge you have replaced VK_BYTES.");
    process.exit(1);
  }
}

if (dryRun) {
  console.log("✓  Dry run — VK computed successfully, submission skipped.");
  console.log(`   VK (full): ${VK_BYTES.toString("hex")}`);
  process.exit(0);
}

// ── Submit on-chain ───────────────────────────────────────────────────────────
const keypair = Keypair.fromSecret(secret);
const server = new SorobanRpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });

console.log(`Submitting from: ${keypair.publicKey()}`);

async function run() {
  try {
    const account = await server.getAccount(keypair.publicKey());
    const contract = new Contract(REGISTRY_ID);

    // CovenantRegistry::update_vk(circuit_type: Symbol, vk: Bytes) -> bool
    const tx = new TransactionBuilder(account, {
      fee: "1000000",
      networkPassphrase,
    })
      .addOperation(
        contract.call(
          "update_vk",
          nativeToScVal(circuitArg, { type: "symbol" }),
          xdr.ScVal.scvBytes(VK_BYTES),
        )
      )
      .setTimeout(30)
      .build();

    console.log("Simulating transaction…");
    const simResult = await server.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(simResult)) {
      console.error(`Simulation failed: ${simResult.error}`);
      process.exit(1);
    }

    const preparedTx = SorobanRpc.assembleTransaction(tx, simResult).build();
    preparedTx.sign(keypair);

    console.log("Submitting transaction…");
    const sendResult = await server.sendTransaction(preparedTx);
    console.log(`TX hash: ${sendResult.hash}`);

    if (sendResult.status === "ERROR") {
      console.error(`Submission error: ${JSON.stringify(sendResult.errorResult)}`);
      process.exit(1);
    }

    // Poll for confirmation
    let attempts = 0;
    while (attempts < 30) {
      await new Promise(r => setTimeout(r, 3000));
      const status = await server.getTransaction(sendResult.hash);
      if (status.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
        console.log(`\n✅  VK updated successfully!`);
        console.log(`   TX: https://stellar.expert/explorer/testnet/tx/${sendResult.hash}`);
        console.log(`   Circuit: ${circuitArg}`);
        console.log(`   VK root: ${VK_BYTES.toString("hex").slice(0, 32)}…`);
        break;
      } else if (status.status === SorobanRpc.Api.GetTransactionStatus.FAILED) {
        console.error(`TX failed: ${JSON.stringify(status)}`);
        process.exit(1);
      }
      attempts++;
      process.stdout.write(".");
    }
    if (attempts >= 30) {
      console.error("TX confirmation timeout after 90 seconds");
      process.exit(1);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

run();
