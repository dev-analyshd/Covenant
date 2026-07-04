#!/usr/bin/env node
// ============================================================================
// Covenant — Sync on-chain issuer Merkle root with the live off-chain registry
// ============================================================================
// After any redeploy of CovenantRegistry, the on-chain trusted_issuer_root is
// reset to the deploy script's static placeholder value. This script pushes
// the *real* current Merkle root (computed by the API server from
// data/issuers.json) via CovenantRegistry::update_issuer_root(admin_root).
//
// Run from repo root:  node scripts/sync-issuer-root.mjs
// ============================================================================

import {
  Keypair, Networks, TransactionBuilder, BASE_FEE, Contract, xdr, Address,
} from "@stellar/stellar-sdk";
import * as StellarRpc from "@stellar/stellar-sdk/rpc";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const { Api } = StellarRpc;
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

const SECRET = process.env.STELLAR_SECRET;
if (!SECRET) {
  console.error("❌ STELLAR_SECRET environment variable is required.");
  process.exit(1);
}
const KEYPAIR = Keypair.fromSecret(SECRET);
const PUBLIC = KEYPAIR.publicKey();
const RPC_URL = "https://soroban-testnet.stellar.org";
const NETWORK = Networks.TESTNET;
const soroban = new StellarRpc.Server(RPC_URL);

const API_PORT = process.env.API_PORT || 3000;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function submitAndConfirm(tx) {
  const send = await soroban.sendTransaction(tx);
  if (send.status === "ERROR") {
    throw new Error(`Send failed: ${send.errorResult?.toXDR("base64") ?? "unknown"}`);
  }
  for (let i = 0; i < 30; i++) {
    await sleep(3000);
    const status = await soroban.getTransaction(send.hash);
    if (status.status === "SUCCESS") return { hash: send.hash, result: status.returnValue };
    if (status.status === "FAILED") {
      throw new Error(`Tx FAILED: ${send.hash} — ${status.resultXdr?.toXDR?.("base64") ?? ""}`);
    }
  }
  throw new Error(`Tx timeout: ${send.hash}`);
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

function bytesN32(hex) {
  const buf = Buffer.from(hex.replace(/^0x/, "").padStart(64, "0"), "hex");
  return xdr.ScVal.scvBytes(buf);
}

async function main() {
  const idsPath = join(ROOT, "public/contract-ids.json");
  const ids = JSON.parse(readFileSync(idsPath, "utf8")).contracts;
  console.log(`Registry contract: ${ids.covenant_registry}`);

  const res = await fetch(`http://localhost:${API_PORT}/api/issuers/root`);
  if (!res.ok) throw new Error(`Failed to fetch issuer root: ${res.status}`);
  const { root, issuerCount } = await res.json();
  console.log(`Computed off-chain issuer root: ${root} (${issuerCount} active issuers)`);

  const contract = new Contract(ids.covenant_registry);
  const adminScVal = xdr.ScVal.scvAddress(Address.fromString(PUBLIC).toScAddress());
  const op = contract.call("update_issuer_root", adminScVal, bytesN32(root));
  const { hash } = await buildSimSign([op]);
  console.log(`✅ update_issuer_root submitted: ${hash}`);
}

main().catch(err => {
  console.error("❌ FAILED:", err.message);
  process.exit(1);
});
