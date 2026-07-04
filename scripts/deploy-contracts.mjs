#!/usr/bin/env node
// ============================================================================
// Covenant — Full Soroban Contract Deployment Script
// ============================================================================
// Compiles (assumes pre-compiled WASMs), uploads, instantiates, and
// initialises all 4 Covenant contracts on Stellar testnet.
//
// Run from repo root:  node scripts/deploy-contracts.mjs
//
// Outputs: writes new contract IDs to:
//   - public/contract-ids.json
//   - src/lib/contracts.ts  (CONTRACTS constant)
// ============================================================================

import {
  Keypair, Networks, TransactionBuilder, BASE_FEE,
  Operation, Address, xdr, Contract,
} from "@stellar/stellar-sdk";
import * as StellarRpc from "@stellar/stellar-sdk/rpc";
import { createHash, randomBytes } from "crypto";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const { Api } = StellarRpc;

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

// ── Config ──────────────────────────────────────────────────────────────────
// Secret loaded from environment — never hardcoded.
// Set STELLAR_SECRET before running:
//   export STELLAR_SECRET=$(stellar keys show <key-name>)
// The well-known testnet demo key (SAWLPNNYG...) is publicly compromised
// and must not be used for any deployment, even on testnet.
const SECRET  = process.env.STELLAR_SECRET;
if (!SECRET) {
  console.error("❌ ERROR: STELLAR_SECRET environment variable is required.");
  console.error("   Run: export STELLAR_SECRET=<your-testnet-secret>");
  process.exit(1);
}
const KEYPAIR = Keypair.fromSecret(SECRET);
const PUBLIC  = KEYPAIR.publicKey();
const RPC_URL = "https://soroban-testnet.stellar.org";
const NETWORK = Networks.TESTNET;

const soroban = new StellarRpc.Server(RPC_URL);

// ── WASM paths ───────────────────────────────────────────────────────────────
const WASM_DIR = join(ROOT, "wasm");
const WASMS = {
  ultrahonk_verifier:        join(WASM_DIR, "ultrahonk_verifier.wasm"),
  covenant_registry:         join(WASM_DIR, "covenant_registry.wasm"),
  covenant_settlement:       join(WASM_DIR, "covenant_settlement.wasm"),
  covenant_compliance_bridge: join(WASM_DIR, "covenant_compliance_bridge.wasm"),
};

// ── Helpers ──────────────────────────────────────────────────────────────────
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function log(step, msg) {
  const ts = new Date().toISOString().slice(11, 23);
  console.log(`[${ts}] ${step.padEnd(16)} ${msg}`);
}

/** Compute the Soroban WASM hash (SHA-256 of WASM bytes) */
function wasmHash(wasmBytes) {
  return createHash("sha256").update(wasmBytes).digest();
}

/** Submit a Soroban transaction and poll for confirmation */
async function submitAndConfirm(tx) {
  const send = await soroban.sendTransaction(tx);
  if (send.status === "ERROR") {
    throw new Error(`Send failed: ${send.errorResult?.toXDR("base64") ?? "unknown"}`);
  }
  log("  poll", `hash=${send.hash.slice(0, 16)}… status=${send.status}`);
  for (let i = 0; i < 30; i++) {
    await sleep(3000);
    const status = await soroban.getTransaction(send.hash);
    if (status.status === "SUCCESS") {
      return { hash: send.hash, result: status.returnValue };
    }
    if (status.status === "FAILED") {
      throw new Error(`Tx FAILED: ${send.hash} — ${status.resultXdr?.toXDR?.("base64") ?? ""}`);
    }
    if (i % 5 === 4) log("  poll", `still waiting… attempt ${i + 1}/30`);
  }
  throw new Error(`Tx timeout: ${send.hash}`);
}

/** Build a Soroban tx, simulate, assemble, sign, and submit */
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

/** Upload a WASM to the Stellar network. Returns the wasm hash Buffer. */
async function uploadWasm(name, wasmBytes) {
  log("upload", `${name} (${wasmBytes.length} bytes)`);
  const hash = wasmHash(wasmBytes);
  log("upload", `wasm_hash=${hash.toString("hex").slice(0, 16)}…`);

  const op = Operation.uploadContractWasm({ wasm: wasmBytes });
  await buildSimSign([op]);
  log("upload", `✅ ${name} uploaded`);
  return hash;
}

/** Create a contract instance from a WASM hash. Returns the contract ID string. */
async function createContract(name, wasmHashBuf, salt) {
  log("create", `${name}`);
  const op = Operation.createCustomContract({
    address: Address.fromString(PUBLIC),
    wasmHash: wasmHashBuf,
    salt,
  });

  const { result } = await buildSimSign([op]);
  if (!result) throw new Error(`No return value from contract creation: ${name}`);

  // result is an xdr.ScVal of type address
  const contractAddress = Address.fromScAddress(result.address());
  const contractId = contractAddress.toString();
  log("create", `✅ ${name} => ${contractId}`);
  return contractId;
}

/** Invoke a contract method (state-changing, needs signing) */
async function invokeMethod(contractId, method, args, label) {
  log("invoke", `${label ?? method} on ${contractId.slice(0, 8)}…`);
  const contract = new Contract(contractId);
  const op = contract.call(method, ...args);
  const { hash } = await buildSimSign([op]);
  log("invoke", `✅ ${label ?? method} hash=${hash.slice(0, 16)}…`);
  return hash;
}

/** ScVal helpers */
function bytesN32(hex) {
  const buf = Buffer.from(hex.replace(/^0x/, "").padStart(64, "0"), "hex");
  return xdr.ScVal.scvBytes(buf);
}

function addrScVal(pubkey) {
  return xdr.ScVal.scvAddress(Address.fromString(pubkey).toScAddress());
}

// ── VK: BN254 G₂ generator (τ=1 testnet SRS), 128 bytes big-endian ──────────
// Matches G2_GEN constant in all four contract sources (8 rows × 16 bytes).
// Fixed July 3 2026 — previous value here was a corrupted/invalid curve
// point that failed Soroban's bn254 deserialization.
// Fixed July 3 2026 (second pass) — the c0/c1 halves within each coordinate
// were swapped in the first fix (caused "point not on curve" instead of
// "unable to deserialize"). Verified directly against @noble/curves bn254
// G2 base point affine x.c0/x.c1/y.c0/y.c1. Encoded as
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

// SHA-256("covenant_v3.2_issuer_root") — initial issuer Merkle root
const ISSUER_ROOT_HEX = createHash("sha256")
  .update("covenant_v3.2_initial_issuer_root")
  .digest("hex");

// SHA-256("covenant_v3.2_sanction_root") — initial sanction list root
const SANCTION_ROOT_HEX = createHash("sha256")
  .update("covenant_v3.2_initial_sanction_root")
  .digest("hex");

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log("=".repeat(70));
  console.log(" Covenant Contract Deployment — Stellar Testnet");
  console.log(` Admin:    ${PUBLIC}`);
  console.log(` Network:  Stellar Testnet (soroban-sdk v22.x, Protocol 22)`);
  console.log(` WASM dir: ${WASM_DIR}`);
  console.log(` Started:  ${new Date().toISOString()}`);
  console.log("=".repeat(70));

  // Verify WASMs exist
  for (const [name, path] of Object.entries(WASMS)) {
    if (!existsSync(path)) {
      throw new Error(`WASM not found: ${path}\nRun compilation first.`);
    }
    log("verify", `${name}: ${readFileSync(path).length} bytes ✓`);
  }

  console.log("\n── STEP 1: Upload WASMs ─────────────────────────────────────────────\n");

  const verifierWasm  = readFileSync(WASMS.ultrahonk_verifier);
  const registryWasm  = readFileSync(WASMS.covenant_registry);
  const settlementWasm = readFileSync(WASMS.covenant_settlement);
  const bridgeWasm    = readFileSync(WASMS.covenant_compliance_bridge);

  const verifierHash   = await uploadWasm("ultrahonk_verifier", verifierWasm);
  const registryHash   = await uploadWasm("covenant_registry", registryWasm);
  const settlementHash = await uploadWasm("covenant_settlement", settlementWasm);
  const bridgeHash     = await uploadWasm("covenant_compliance_bridge", bridgeWasm);

  console.log("\n── STEP 2: Create Contract Instances ────────────────────────────────\n");

  // Use deterministic salts derived from contract name + version (v3.0 = fresh addresses)
  const verifierSalt   = createHash("sha256").update("ultrahonk_verifier_v3.2").digest();
  const registrySalt   = createHash("sha256").update("covenant_registry_v3.2").digest();
  const settlementSalt = createHash("sha256").update("covenant_settlement_v3.2").digest();
  const bridgeSalt     = createHash("sha256").update("covenant_compliance_bridge_v3.2").digest();

  const verifierId   = await createContract("ultrahonk_verifier",        verifierHash,   verifierSalt);
  const registryId   = await createContract("covenant_registry",          registryHash,   registrySalt);
  const settlementId = await createContract("covenant_settlement",         settlementHash, settlementSalt);
  const bridgeId     = await createContract("covenant_compliance_bridge",  bridgeHash,     bridgeSalt);

  console.log("\n── STEP 3: Initialize Contracts ─────────────────────────────────────\n");

  // VK = G₂ generator (128-byte BytesN<128>) — used by verifier and registry
  const vkG2ScVal         = bytesN128(G2_GEN_HEX);
  const issuerRootScVal   = bytesN32(ISSUER_ROOT_HEX);
  const sanctionRootScVal = bytesN32(SANCTION_ROOT_HEX);
  const adminScVal        = addrScVal(PUBLIC);
  const registryAddrScVal  = addrScVal(registryId);
  const verifierAddrScVal  = addrScVal(verifierId);
  const settlementAddrScVal = addrScVal(settlementId);

  // UltraHonkVerifier.initialize(admin, compliance_vk: BytesN<128>, settlement_vk: BytesN<128>)
  await invokeMethod(
    verifierId, "initialize",
    [adminScVal, vkG2ScVal, vkG2ScVal],
    "verifier.initialize",
  );

  // CovenantRegistry.initialize(admin, issuer_root: BytesN<32>, sanction_root: BytesN<32>, vk: BytesN<128>)
  await invokeMethod(
    registryId, "initialize",
    [adminScVal, issuerRootScVal, sanctionRootScVal, vkG2ScVal],
    "registry.initialize",
  );

  // CovenantSettlement.initialize(admin, registry: Address, verifier: Address, min_tier: u32)
  await invokeMethod(
    settlementId, "initialize",
    [adminScVal, registryAddrScVal, verifierAddrScVal, xdr.ScVal.scvU32(1)],
    "settlement.initialize",
  );

  // CovenantComplianceBridge.initialize(admin, settlement_contract: Address, verifier: Address, min_tier: u32)
  await invokeMethod(
    bridgeId, "initialize",
    [adminScVal, settlementAddrScVal, verifierAddrScVal, xdr.ScVal.scvU32(1)],
    "bridge.initialize",
  );

  console.log("\n── STEP 4: Write Contract IDs ───────────────────────────────────────\n");

  const ids = {
    ultrahonk_verifier:        verifierId,
    covenant_registry:         registryId,
    covenant_settlement:       settlementId,
    covenant_compliance_bridge: bridgeId,
  };

  // Update public/contract-ids.json
  const contractIdsPath = join(ROOT, "public/contract-ids.json");
  const contractIdsJson = {
    network: "testnet",
    deployed_at: new Date().toISOString(),
    contracts: ids,
  };
  writeFileSync(contractIdsPath, JSON.stringify(contractIdsJson, null, 2));
  log("write", `contract-ids.json updated`);

  // Update contracts.ts CONTRACTS constant
  const contractsTsPath = join(ROOT, "src/lib/contracts.ts");
  let contractsTs = readFileSync(contractsTsPath, "utf8");
  contractsTs = contractsTs.replace(
    /export const CONTRACTS = \{[^}]+\} as const;/s,
    `export const CONTRACTS = {
  ultrahonk_verifier:        "${ids.ultrahonk_verifier}",
  covenant_registry:          "${ids.covenant_registry}",
  covenant_settlement:        "${ids.covenant_settlement}",
  covenant_compliance_bridge: "${ids.covenant_compliance_bridge}",
} as const;`,
  );
  writeFileSync(contractsTsPath, contractsTs);
  log("write", `contracts.ts updated`);

  // Update replit.md deployed contracts table
  const replitMdPath = join(ROOT, "replit.md");
  let replitMd = readFileSync(replitMdPath, "utf8");
  replitMd = replitMd.replace(
    /## Deployed Contracts \(Stellar Testnet\)[\s\S]*?\n\n/,
    `## Deployed Contracts (Stellar Testnet)

| Contract | ID |
|---|---|
| UltraHonkVerifier | \`${ids.ultrahonk_verifier}\` |
| CovenantRegistry | \`${ids.covenant_registry}\` |
| CovenantSettlement | \`${ids.covenant_settlement}\` |
| ComplianceBridge | \`${ids.covenant_compliance_bridge}\` |

`,
  );
  writeFileSync(replitMdPath, replitMd);
  log("write", `replit.md updated`);

  // Update test-onchain.mjs CONTRACTS constant
  const testScriptPath = join(ROOT, "scripts/test-onchain.mjs");
  let testScript = readFileSync(testScriptPath, "utf8");
  testScript = testScript.replace(
    /const CONTRACTS\s*=\s*\{[^}]+\};/s,
    `const CONTRACTS  = {
  registry:   "${ids.covenant_registry}",
  settlement: "${ids.covenant_settlement}",
  verifier:   "${ids.ultrahonk_verifier}",
  bridge:     "${ids.covenant_compliance_bridge}",
};`,
  );
  writeFileSync(testScriptPath, testScript);
  log("write", `test-onchain.mjs updated`);

  console.log("\n" + "=".repeat(70));
  console.log(" ✅  DEPLOYMENT COMPLETE");
  console.log("=".repeat(70));
  console.log(` UltraHonkVerifier:        ${ids.ultrahonk_verifier}`);
  console.log(` CovenantRegistry:          ${ids.covenant_registry}`);
  console.log(` CovenantSettlement:        ${ids.covenant_settlement}`);
  console.log(` ComplianceBridge:          ${ids.covenant_compliance_bridge}`);
  console.log("=".repeat(70));
  console.log(` VK G2 generator (hex):     ${G2_GEN_HEX}`);
  console.log(` Issuer root:               ${ISSUER_ROOT_HEX}`);
  console.log(` Sanction root:             ${SANCTION_ROOT_HEX}`);
  console.log("=".repeat(70));
  console.log("");
  console.log(" Next step: node scripts/test-onchain.mjs");
  console.log("=".repeat(70));

  return ids;
}

main().catch(err => {
  console.error("\n❌  DEPLOYMENT FAILED:", err.message);
  console.error(err.stack);
  process.exit(1);
});
