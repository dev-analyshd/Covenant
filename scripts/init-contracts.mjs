#!/usr/bin/env node
// ============================================================================
// Covenant — Initialize Already-Deployed Contract Instances
// Run after deploy-contracts.mjs when initialization failed but instances exist.
// ============================================================================
import {
  Keypair, Networks, TransactionBuilder, BASE_FEE,
  Address, xdr, Contract,
} from "@stellar/stellar-sdk";
import * as StellarRpc from "@stellar/stellar-sdk/rpc";
import { createHash } from "crypto";

const { Api } = StellarRpc;
const SECRET = process.env.STELLAR_SECRET;
if (!SECRET) { console.error("❌ STELLAR_SECRET required"); process.exit(1); }
const KEYPAIR = Keypair.fromSecret(SECRET);
const PUBLIC  = KEYPAIR.publicKey();
const RPC_URL = "https://soroban-testnet.stellar.org";
const NETWORK = Networks.TESTNET;
const soroban = new StellarRpc.Server(RPC_URL);

// ── Freshly-created contract IDs (from deploy step 2) ────────────────────────
const IDS = {
  ultrahonk_verifier:        "CDDQN3JKIPOBIOCYTXKKXND5MB6GNPC455HVBWU4VZOHNIDJND2CJP73",
  covenant_registry:         "CDFXMJBKA6BWKV7ID2AEHBWGCLFO3IQE3KKKV4GGUAKFXFMT47JQJA3S",
  covenant_settlement:       "CDJFXXIFQFU4433CTYDCHVMRCNSSAIUJ4BIS5NPVINZOKXBJMRZUBTTL",
  covenant_compliance_bridge:"CBVUYSPCS3LFGRYXL5634FINKCAG6QYK4KOJOVGDXXZKWTC3EYZ333U7",
};

// ── VK: canonical BN254 G₂ generator (128 bytes, matching G2_GEN in contract
// source). Fixed July 3 2026 — the previous constant here was a corrupted
// value that failed Soroban's bn254 deserialization.
// Fixed July 3 2026 (second pass) — the c0/c1 halves within each coordinate
// were swapped in the first fix. Verified directly against @noble/curves
// bn254 G2 base point affine x.c0/x.c1/y.c0/y.c1. Encoded as
// x.c1||x.c0||y.c1||y.c0, each component big-endian.
const G2_GEN_HEX =
  "198e9393920d483a7260bfb731fb5d25" +
  "f1aa493335a9e71297e485b7aef312c2" +
  "1800deef121f1e76426a00665e5c4479" +
  "674322d4f75edadd46debd5cd992f6ed" +
  "090689d0585ff075ec9e99ad690c3395" +
  "bc4b313370b38ef355acdadcd122975b" +
  "12c85ea5db8c6deb4aab71808dcb408f" +
  "e3d1e7690c43d37b4ce6cc0166fa7daa";

function bytesN128(hexStr) {
  const buf = Buffer.from(hexStr.replace(/\s/g, ""), "hex");
  if (buf.length !== 128) throw new Error(`bytesN128: expected 128 bytes, got ${buf.length}`);
  return xdr.ScVal.scvBytes(buf);
}

function bytesN32(hex) {
  const buf = Buffer.from(hex.replace(/^0x/, "").padStart(64, "0"), "hex");
  return xdr.ScVal.scvBytes(buf);
}

function addrScVal(pubkey) {
  return xdr.ScVal.scvAddress(Address.fromString(pubkey).toScAddress());
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function log(step, msg) {
  const ts = new Date().toISOString().slice(11, 23);
  console.log(`[${ts}] ${step.padEnd(16)} ${msg}`);
}

async function submitAndConfirm(tx) {
  const send = await soroban.sendTransaction(tx);
  if (send.status === "ERROR") throw new Error(`Send failed: ${send.errorResult?.toXDR("base64") ?? "unknown"}`);
  log("  poll", `hash=${send.hash.slice(0, 16)}… status=${send.status}`);
  for (let i = 0; i < 30; i++) {
    await sleep(3000);
    const status = await soroban.getTransaction(send.hash);
    if (status.status === "SUCCESS") return { hash: send.hash, result: status.returnValue };
    if (status.status === "FAILED") throw new Error(`Tx FAILED: ${send.hash}`);
    if (i % 5 === 4) log("  poll", `still waiting… attempt ${i+1}/30`);
  }
  throw new Error(`Tx timeout`);
}

async function buildSimSign(ops) {
  const account = await soroban.getAccount(PUBLIC);
  let builder = new TransactionBuilder(account, {
    fee: String(Number(BASE_FEE) * 100),
    networkPassphrase: NETWORK,
  }).setTimeout(60);
  for (const op of ops) builder = builder.addOperation(op);
  const tx = builder.build();
  const sim = await soroban.simulateTransaction(tx);
  if (!Api.isSimulationSuccess(sim)) {
    throw new Error(`Simulation failed: ${JSON.stringify(sim.error ?? sim.events)}`);
  }
  const prepared = StellarRpc.assembleTransaction(tx, sim).build();
  prepared.sign(KEYPAIR);
  return submitAndConfirm(prepared);
}

async function invokeMethod(contractId, method, args, label) {
  log("invoke", `${label ?? method} on ${contractId.slice(0, 8)}…`);
  const contract = new Contract(contractId);
  const op = contract.call(method, ...args);
  const { hash } = await buildSimSign([op]);
  log("invoke", `✅ ${label ?? method} hash=${hash.slice(0, 16)}…`);
  return hash;
}

async function main() {
  console.log("=".repeat(60));
  console.log(" Covenant — Initialize Deployed Contracts");
  console.log(` Admin: ${PUBLIC}`);
  console.log("=".repeat(60));

  const vkG2     = bytesN128(G2_GEN_HEX);
  const issuerRoot   = bytesN32(createHash("sha256").update("covenant_v3.0_initial_issuer_root").digest("hex"));
  const sanctionRoot = bytesN32(createHash("sha256").update("covenant_v3.0_initial_sanction_root").digest("hex"));
  const admin    = addrScVal(PUBLIC);
  const registry = addrScVal(IDS.covenant_registry);
  const verifier = addrScVal(IDS.ultrahonk_verifier);
  const settlement = addrScVal(IDS.covenant_settlement);
  const minTier  = xdr.ScVal.scvU32(1);

  // UltraHonkVerifier.initialize(admin, compliance_vk: BytesN<128>, settlement_vk: BytesN<128>)
  await invokeMethod(IDS.ultrahonk_verifier, "initialize", [admin, vkG2, vkG2], "verifier.initialize");

  // CovenantRegistry.initialize(admin, issuer_root: BytesN<32>, sanction_root: BytesN<32>, vk: BytesN<128>)
  await invokeMethod(IDS.covenant_registry, "initialize", [admin, issuerRoot, sanctionRoot, vkG2], "registry.initialize");

  // CovenantSettlement.initialize(admin, registry: Address, verifier: Address, min_tier: u32)
  await invokeMethod(IDS.covenant_settlement, "initialize", [admin, registry, verifier, minTier], "settlement.initialize");

  // CovenantComplianceBridge.initialize(admin, settlement_contract: Address, verifier: Address, min_tier: u32)
  await invokeMethod(IDS.covenant_compliance_bridge, "initialize", [admin, settlement, verifier, minTier], "bridge.initialize");

  console.log("\n" + "=".repeat(60));
  console.log(" ✅  INITIALIZATION COMPLETE");
  console.log("=".repeat(60));
  for (const [name, id] of Object.entries(IDS)) console.log(` ${name}: ${id}`);
  console.log("=".repeat(60));
}

main().catch(err => { console.error("\n❌ INIT FAILED:", err.message); process.exit(1); });
