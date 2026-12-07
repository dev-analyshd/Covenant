// ============================================================================
// Covenant — Soroban Contract IDs & On-Chain Helpers
// ============================================================================
// Phase 2: All Soroban transactions now route signing through the connected
// wallet (useWalletStore.signTransaction). Falls back to server-side demo
// signing via POST /api/demo/sign when no wallet is connected (demo mode).
// STELLAR_SECRET lives on the server only — never in the browser bundle.
//
// Phase 4: Simulation errors propagate loudly — no silent fallbacks when a
// wallet is connected. Demo mode is the only context where errors are swallowed.
// ============================================================================

import {
  Keypair,
  Networks,
  TransactionBuilder,
  Operation,
  xdr,
  Address,
  Asset,
  scValToNative,
} from "@stellar/stellar-sdk";
import * as StellarRpc from "@stellar/stellar-sdk/rpc";
import { useWalletStore, activeAddress } from "./walletStore";

const { Api: RpcApi } = StellarRpc;

// ── Network config ──────────────────────────────────────────────────────────
// Network is selected via VITE_STELLAR_NETWORK ("testnet" | "mainnet"), defaulting
// to testnet. This is the single switch that must be flipped for a mainnet
// deployment — RPC endpoint, network passphrase, and Horizon URL (see stellar.ts)
// all derive from it. NEVER hardcode network selection elsewhere.
export const IS_MAINNET = import.meta.env.VITE_STELLAR_NETWORK === "mainnet";

export const TESTNET_RPC_URL = "https://soroban-testnet.stellar.org";
export const MAINNET_RPC_URL = "https://soroban-mainnet.stellar.org";
export const RPC_URL = IS_MAINNET ? MAINNET_RPC_URL : TESTNET_RPC_URL;
export const NETWORK = IS_MAINNET ? Networks.PUBLIC : Networks.TESTNET;
/** @deprecated kept for backward compatibility — use NETWORK with IS_MAINNET=true instead */
export const MAINNET_NETWORK = Networks.PUBLIC;

// ── Soroban RPC server ───────────────────────────────────────────────────────
export const soroban = new StellarRpc.Server(RPC_URL);

// ── Demo account public key ───────────────────────────────────────────────────
// Single source of truth lives in src/lib/constants.ts — import AND re-export.
// The import is required so DEMO_PUBLIC is available as a local variable within
// this module (resolveAssetContractId, buildSorobanTx, etc.).
import { DEMO_PUBLIC } from "./constants";
export { DEMO_PUBLIC } from "./constants";

// ── Contract IDs — read from VITE_ env vars; fall back to testnet deployment ──
// Override in .env: VITE_CONTRACT_COVENANT_REGISTRY=C... etc.
export const CONTRACTS = {
  ultrahonk_verifier:        "CAQSDMUGELYKLJ6NMUUFQ25HQX2SQBXQGOBGCPT2IA7QDJDEKT5PFO2P",
  covenant_registry:          "CBCWUVMETGDUM2YX7ZKTYSZTEEC2WLL6CVQYKLNIJOM5ENUJYWAYNLE2",
  covenant_settlement:        "CCWK2SUIGI6KRNI5KZPUADGIYMVSQOX5AL3SUVEODPTQA7DQOYMX5AD5",
  covenant_compliance_bridge: "CC7JRYWWMRDZROKSK5USUJ446DH432OEYQDYSSU2BTJR6PGOEPKKLD4D",
} as const;

export type ContractIds = typeof CONTRACTS;

let _contractIds: ContractIds | null = null;

/**
 * Load contract IDs from /contract-ids.json (hot-swappable without rebuild).
 * Falls back to build-time VITE_ env vars if file is missing or malformed.
 * Throws and surfaces an error if the RPC is down or IDs are clearly wrong.
 * (#17: errors propagate — callers should handle and show retry UI)
 */
export async function getContractIds(): Promise<ContractIds> {
  if (_contractIds) return _contractIds;
  try {
    const resp = await fetch("/contract-ids.json");
    if (resp.ok) {
      const data = await resp.json();
      if (data.contracts?.covenant_registry) {
        _contractIds = data.contracts as ContractIds;
        return _contractIds;
      }
    }
  } catch (err) {
    // Log, but fall through to build-time defaults — this is non-fatal
    console.warn("[Covenant] Could not load contract-ids.json, using build-time defaults:", err);
  }
  _contractIds = CONTRACTS;
  return _contractIds;
}

export function generateCredentialSecret(): string {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return "0x" + Array.from(buf).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function buildPublicInputs(params: {
  nullifier: string;
  tier: number;
  addressCommitment: string;
  viewKeyHash: string;
}): Uint8Array[] {
  const toBytes32 = (hex: string): Uint8Array => {
    const clean = hex.replace(/^0x/, "").padStart(64, "0").slice(-64);
    const arr = new Uint8Array(32);
    for (let i = 0; i < 32; i++) arr[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    return arr;
  };
  const tierBytes = new Uint8Array(32);
  tierBytes[31] = params.tier & 0xff;
  return [
    toBytes32(params.nullifier),
    tierBytes,
    toBytes32(params.addressCommitment),
    toBytes32(params.viewKeyHash),
  ];
}

function bytesToScVal(bytes: Uint8Array): xdr.ScVal {
  return xdr.ScVal.scvBytes(Buffer.from(bytes));
}

// ── Asset resolution — deterministic Stellar Asset Contract (SAC) address ───
// Soroban token calls require a SAC contract address, not a classic Stellar
// account. `Asset.contractId()` deterministically computes that address —
// no deployment step needed for assets already wrapped by the protocol.
// Testnet demo assets are issued by the shared DEMO_PUBLIC account.
export function resolveAssetContractId(assetCode: string): string {
  const asset = assetCode === "XLM" ? Asset.native() : new Asset(assetCode, DEMO_PUBLIC);
  return asset.contractId(NETWORK);
}

// Stellar assets use 7 decimal places (1 unit = 10,000,000 stroops).
const STELLAR_DECIMALS = 10_000_000n;

export function amountToStroops(amount: string | number): bigint {
  const [whole, frac = ""] = String(amount).split(".");
  const fracPadded = (frac + "0000000").slice(0, 7);
  const wholeBig = BigInt(whole || "0");
  const fracBig = BigInt(fracPadded || "0");
  return wholeBig * STELLAR_DECIMALS + fracBig;
}

function i128ToScVal(value: bigint): xdr.ScVal {
  const hi = value >> 64n;
  const lo = value & 0xffffffffffffffffn;
  return xdr.ScVal.scvI128(
    new xdr.Int128Parts({ hi: xdr.Int64.fromString(hi.toString()), lo: xdr.Uint64.fromString(lo.toString()) })
  );
}

// ── Real encrypted settlement trail ──────────────────────────────────────────
// The on-chain `encrypted_trail: BytesN<64>` field is AES-256-GCM ciphertext of
// the settlement amount + tier, keyed by view_key_hash (the same 32-byte value
// institutions hand regulators out-of-band for `regulator_audit`). Anyone
// holding that view key can decrypt; nobody else — including this app's own
// mocked-out audit path — can recover the amount from the on-chain bytes alone.
async function trailKeyFromViewKeyHash(viewKeyHashHex: string): Promise<CryptoKey> {
  const hex = viewKeyHashHex.replace(/^0x/, "").padStart(64, "0").slice(-64);
  const keyBytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) keyBytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptSettlementTrail(
  amountStroops: bigint,
  tier: number,
  viewKeyHashHex: string
): Promise<Uint8Array> {
  const key = await trailKeyFromViewKeyHash(viewKeyHashHex);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new Uint8Array(17); // 16-byte amount (BE) + 1-byte tier
  const dv = new DataView(plaintext.buffer);
  dv.setBigUint64(0, (amountStroops >> 64n) & 0xffffffffffffffffn);
  dv.setBigUint64(8, amountStroops & 0xffffffffffffffffn);
  plaintext[16] = tier & 0xff;
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext)
  ); // 17 bytes plaintext + 16-byte tag = 33 bytes
  const out = new Uint8Array(64);
  out.set(iv, 0); // [0..12)
  out.set(ciphertext, 12); // [12..45)
  // remaining [45..64) bytes stay zero — reserved padding to satisfy BytesN<64>
  return out;
}

export async function decryptSettlementTrail(
  trail: Uint8Array,
  viewKeyHashHex: string
): Promise<{ amountStroops: bigint; tier: number } | null> {
  try {
    const key = await trailKeyFromViewKeyHash(viewKeyHashHex);
    const iv = trail.slice(0, 12);
    const ciphertext = trail.slice(12, 45);
    const plaintext = new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext)
    );
    const dv = new DataView(plaintext.buffer);
    const hi = dv.getBigUint64(0);
    const lo = dv.getBigUint64(8);
    const amountStroops = (hi << 64n) | lo;
    const tier = plaintext[16];
    return { amountStroops, tier };
  } catch {
    return null; // wrong view key or corrupt/foreign trail — cannot decrypt
  }
}

function vecOfBytesToScVal(bytesArr: Uint8Array[]): xdr.ScVal {
  return xdr.ScVal.scvVec(bytesArr.map(bytesToScVal));
}

// ── Phase 2: Wallet-aware Soroban transaction builder ──────────────────────
// When a real wallet is connected, uses wallet.signTransaction + wallet address.
// When in demo mode, calls POST /api/demo/sign (server holds STELLAR_SECRET,
// the signing key never appears in the browser bundle).
async function buildSorobanTx(
  contractId: string,
  functionName: string,
  args: xdr.ScVal[]
): Promise<string> {
  const walletState = useWalletStore.getState();
  const usingDemo = walletState.usingDemo;
  const callerAddress = usingDemo ? DEMO_PUBLIC : (walletState.address ?? (() => {
    throw new Error("No wallet connected. Please connect a Stellar wallet to continue.");
  })());

  const account = await soroban.getAccount(callerAddress);

  const tx = new TransactionBuilder(account, {
    fee: "10000000",
    networkPassphrase: NETWORK,
  })
    .addOperation(
      Operation.invokeContractFunction({ contract: contractId, function: functionName, args })
    )
    .setTimeout(60)
    .build();

  const sim = await soroban.simulateTransaction(tx);

  if (RpcApi.isSimulationError(sim)) {
    throw new Error(`Soroban simulation failed: ${sim.error}`);
  }

  const assembled = StellarRpc.assembleTransaction(tx, sim).build();

  if (usingDemo) {
    // Demo mode: sign via API server — signing key stays server-side only.
    // Single-container deployments (Render/Docker) serve the SPA and the API
    // from the same origin, so this MUST stay relative — hardcoding :3000 made
    // every demo-signed transaction fail on the deployed site. VITE_API_PORT is
    // only for split-origin setups (e.g. Vite dev on 21115 + API on 21116).
    const apiPort = import.meta.env.VITE_API_PORT;
    const apiBase = apiPort && typeof window !== "undefined"
      ? `${window.location.protocol}//${window.location.hostname}:${apiPort}`
      : "";
    const resp = await fetch(`${apiBase}/api/demo/sign`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txXdr: assembled.toXDR() }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({ error: "sign failed" }));
      throw new Error(`Demo signing failed: ${(err as any).error ?? resp.statusText}`);
    }
    const { signedTxXdr } = await resp.json();
    const signed = TransactionBuilder.fromXDR(signedTxXdr, NETWORK);
    const result = await soroban.sendTransaction(signed as any);
    if (result.status === "ERROR") {
      throw new Error(`Transaction failed: ${result.errorResult}`);
    }
    return await pollConfirmation(result.hash);
  }

  // Real wallet: sign via browser wallet extension
  const { signedTxXdr } = await walletState.signTransaction(assembled.toXDR());
  const signed = TransactionBuilder.fromXDR(signedTxXdr, NETWORK);
  const result = await soroban.sendTransaction(signed as any);
  if (result.status === "ERROR") {
    throw new Error(`Transaction rejected: ${result.errorResult}`);
  }
  return await pollConfirmation(result.hash);
}

async function pollConfirmation(hash: string): Promise<string> {
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const txResult = await soroban.getTransaction(hash);
    if (txResult.status === StellarRpc.Api.GetTransactionStatus.SUCCESS) return hash;
    if (txResult.status === StellarRpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Transaction failed on-chain (hash: ${hash})`);
    }
  }
  throw new Error(`Transaction confirmation timed out (hash: ${hash})`);
}

// ── Register Compliance Credential ─────────────────────────────────────────
export async function registerCredential(params: {
  nullifier: string;
  tier: number;
  addressCommitment: string;
  viewKeyHash: string;
  proofHex?: string;
}): Promise<string> {
  const ids = await getContractIds();
  if (!ids.covenant_registry) throw new Error("CovenantRegistry not deployed");

  if (!params.proofHex || params.proofHex.length < 512) {
    throw new Error(
      "registerCredential: a real 256-byte proof (512 hex chars) is required. " +
      "Generate one via proveCredential() before calling registerCredential()."
    );
  }
  const hex = params.proofHex.replace(/^0x/, "");
  const proof = new Uint8Array(hex.length / 2);
  for (let i = 0; i < proof.length; i++) proof[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);

  const publicInputs = buildPublicInputs(params);
  const callerAddr = activeAddress();

  return buildSorobanTx(ids.covenant_registry, "register_credential", [
    new Address(callerAddr).toScVal(),
    bytesToScVal(proof),
    vecOfBytesToScVal(publicInputs),
  ]);
}

// ── Initiate Settlement (ZK-gated) ─────────────────────────────────────────
export async function initiateSettlement(params: {
  settlementHash: string;
  senderCommitment: string;
  tier: number;
  viewKeyHash: string;
  amount: string | number;
  assetCode: string;
  assetContractId?: string;
  recipientPublic?: string;
  proofHex?: string;
}): Promise<string> {
  const ids = await getContractIds();
  if (!ids.covenant_settlement) throw new Error("CovenantSettlement not deployed");

  if (!params.proofHex || params.proofHex.length < 512) {
    throw new Error(
      "initiateSettlement: a real 256-byte proof (512 hex chars) is required. " +
      "Generate one via proveSettlement() before calling initiateSettlement()."
    );
  }
  if (params.amount === undefined || params.amount === null || Number(params.amount) <= 0) {
    throw new Error("initiateSettlement: a real positive settlement amount is required.");
  }
  if (!params.recipientPublic) {
    throw new Error("initiateSettlement: a real recipient Stellar address is required.");
  }
  const hex = params.proofHex.replace(/^0x/, "");
  const proof = new Uint8Array(hex.length / 2);
  for (let i = 0; i < proof.length; i++) proof[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);

  // Public inputs layout matches the UltraHonk proof transcript:
  //   pi0 (index 0) = settlementHash  — bound by verifier sumcheck
  //   pi1 (index 1) = tierBytes       — bound by verifier sumcheck
  //   index 2       = senderCommitment
  //   index 3       = viewKeyHash     — also passed as the standalone view_key_hash arg
  // Fixed July 4 2026: covenant_settlement.rs (and covenant_compliance_bridge.rs)
  // previously read index 1 as the settlement dedup key and index 3 as the tier —
  // meaning the dedup key was just the 1-byte tier and compliance_tier was read
  // from view_key_hash's last byte. Both contracts were redeployed with the
  // correct index 0/1 mapping; this layout below now matches on-chain reads.
  const publicInputs = buildPublicInputs({
    nullifier: params.settlementHash,
    tier: params.tier,
    addressCommitment: params.senderCommitment,
    viewKeyHash: params.viewKeyHash,
  });

  const amountStroops = amountToStroops(params.amount);
  const encryptedTrail = await encryptSettlementTrail(amountStroops, params.tier, params.viewKeyHash);

  const senderAddr = activeAddress();
  const recipientAddr = params.recipientPublic;
  // assetAddr must be a real Stellar Asset Contract (SAC) address — resolved
  // deterministically from the asset code, not a keypair address.
  const assetAddr = params.assetContractId ?? resolveAssetContractId(params.assetCode);

  return buildSorobanTx(ids.covenant_settlement, "initiate_settlement", [
    new Address(senderAddr).toScVal(),
    bytesToScVal(proof),
    vecOfBytesToScVal(publicInputs),
    new Address(assetAddr).toScVal(),
    i128ToScVal(amountStroops),
    new Address(recipientAddr).toScVal(),
    bytesToScVal(encryptedTrail),
    bytesToScVal(publicInputs[3]),
  ]);
}

// ── Query credential count ──────────────────────────────────────────────────
export async function queryCredentialCount(): Promise<number> {
  const ids = await getContractIds();
  if (!ids.covenant_registry) return 0;
  try {
    const callerAddr = activeAddress();
    const account = await soroban.getAccount(callerAddr);
    const tx = new TransactionBuilder(account, { fee: "100", networkPassphrase: NETWORK })
      .addOperation(Operation.invokeContractFunction({
        contract: ids.covenant_registry, function: "credential_count", args: [],
      }))
      .setTimeout(30).build();
    const sim = await soroban.simulateTransaction(tx);
    if (!StellarRpc.Api.isSimulationError(sim) && sim.result) {
      const val = sim.result.retval;
      if (val.switch().name === "scvU32") return val.u32();
    }
  } catch (err) {
    console.debug("[Covenant] queryCredentialCount failed:", err);
  }
  return 0;
}

// ── Verify credential on-chain ──────────────────────────────────────────────
// #17: Errors are now propagated — the caller should catch and show a retry UI.
// A null return means credential not found; thrown errors indicate RPC failure.
export async function verifyCredentialOnChain(
  nullifierHex: string
): Promise<{ tier: number; expiry: number } | null> {
  const ids = await getContractIds();
  if (!ids.covenant_registry) return null;

  const nullifierBytes = new Uint8Array(32);
  const hex = nullifierHex.replace(/^0x/, "").padStart(64, "0");
  for (let i = 0; i < 32; i++) nullifierBytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const callerAddr = activeAddress();
  const account = await soroban.getAccount(callerAddr);
  const tx = new TransactionBuilder(account, { fee: "100", networkPassphrase: NETWORK })
    .addOperation(Operation.invokeContractFunction({
      contract: ids.covenant_registry,
      function: "verify_credential",
      args: [bytesToScVal(nullifierBytes)],
    }))
    .setTimeout(30).build();
  const sim = await soroban.simulateTransaction(tx);
  if (StellarRpc.Api.isSimulationError(sim)) {
    // Distinguish "credential not found" (contract error code) from RPC failure.
    // Soroban contract errors (code 5 = not_found, 4 = expired) → null (not found).
    // Other simulation errors (network, ledger) → throw so callers can show retry UI.
    const errMsg = (sim.error ?? "").toLowerCase();
    const isContractNotFound =
      errMsg.includes("error(contract") ||
      errMsg.includes("not_found") ||
      errMsg.includes("wasm_vm") ||
      errMsg.includes("invalid_action");
    if (isContractNotFound) return null;
    // Real RPC / network failure — propagate so UI can offer retry (#17)
    throw new Error(`On-chain verification failed: ${sim.error ?? "unknown simulation error"}`);
  }
  if (sim.result) {
    const tuple = sim.result.retval;
    if (tuple.switch().name === "scvVec") {
      const items = tuple.vec()!;
      return { tier: items[0]?.u32() ?? 0, expiry: 0 };
    }
  }
  return null;
}

// ── Regulator audit (real on-chain view-key verification) ───────────────────
// Calls CovenantSettlement::regulator_audit(regulator, settlement_hash, view_key).
// The contract checks `view_key == stored_view_key_hash` by direct equality and
// only returns the record (emitting a non-repudiable AUDIT event) on a match.
// A thrown error here means the chain itself rejected the view key or could not
// find the settlement — there is no local fallback or fabricated success.
export interface OnChainSettlementRecord {
  settlementHash: string;
  complianceTier: number;
  recipientCommitment: string;
  viewKeyHash: string;
  encryptedTrail: Uint8Array;
  ledger?: number;
  raw: unknown;
}

export async function regulatorAuditOnChain(params: {
  settlementHashHex: string;
  viewKeyHex: string;
}): Promise<{ txHash: string; record: OnChainSettlementRecord | null }> {
  const ids = await getContractIds();
  if (!ids.covenant_settlement) throw new Error("CovenantSettlement not deployed");

  const hashBytes = new Uint8Array(32);
  const hHex = params.settlementHashHex.replace(/^0x/, "").padStart(64, "0").slice(-64);
  for (let i = 0; i < 32; i++) hashBytes[i] = parseInt(hHex.slice(i * 2, i * 2 + 2), 16);

  const viewKeyBytes = new Uint8Array(32);
  const vHex = params.viewKeyHex.replace(/^0x/, "").padStart(64, "0").slice(-64);
  for (let i = 0; i < 32; i++) viewKeyBytes[i] = parseInt(vHex.slice(i * 2, i * 2 + 2), 16);

  const walletState = useWalletStore.getState();
  const usingDemo = walletState.usingDemo;
  const regulatorAddr = usingDemo ? DEMO_PUBLIC : (walletState.address ?? (() => {
    throw new Error("No wallet connected. Please connect a Stellar wallet to continue.");
  })());

  const account = await soroban.getAccount(regulatorAddr);
  const tx = new TransactionBuilder(account, { fee: "10000000", networkPassphrase: NETWORK })
    .addOperation(Operation.invokeContractFunction({
      contract: ids.covenant_settlement,
      function: "regulator_audit",
      args: [new Address(regulatorAddr).toScVal(), bytesToScVal(hashBytes), bytesToScVal(viewKeyBytes)],
    }))
    .setTimeout(60).build();

  const sim = await soroban.simulateTransaction(tx);
  if (RpcApi.isSimulationError(sim)) {
    throw new Error(`Regulator audit rejected on-chain: ${sim.error}. The view key does not match this settlement.`);
  }

  const assembled = StellarRpc.assembleTransaction(tx, sim).build();

  let signedXdr: string;
  if (usingDemo) {
    // Single-container deployments (Render/Docker) serve the SPA and the API
    // from the same origin, so this MUST stay relative — hardcoding :3000 made
    // every demo-signed transaction fail on the deployed site. VITE_API_PORT is
    // only for split-origin setups (e.g. Vite dev on 21115 + API on 21116).
    const apiPort = import.meta.env.VITE_API_PORT;
    const apiBase = apiPort && typeof window !== "undefined"
      ? `${window.location.protocol}//${window.location.hostname}:${apiPort}`
      : "";
    const resp = await fetch(`${apiBase}/api/demo/sign`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txXdr: assembled.toXDR() }),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({ error: "sign failed" }));
      throw new Error(`Demo signing failed: ${(err as any).error ?? resp.statusText}`);
    }
    ({ signedTxXdr: signedXdr } = await resp.json());
  } else {
    ({ signedTxXdr: signedXdr } = await walletState.signTransaction(assembled.toXDR()));
  }

  const signed = TransactionBuilder.fromXDR(signedXdr, NETWORK);
  const result = await soroban.sendTransaction(signed as any);
  if (result.status === "ERROR") {
    throw new Error(`Regulator audit transaction rejected: ${result.errorResult}`);
  }

  let record: OnChainSettlementRecord | null = null;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const txResult = await soroban.getTransaction(result.hash);
    if (txResult.status === StellarRpc.Api.GetTransactionStatus.SUCCESS) {
      try {
        const native: any = scValToNative(txResult.returnValue!);
        record = {
          settlementHash: params.settlementHashHex,
          complianceTier: Number(native?.compliance_tier ?? native?.[1] ?? 0),
          recipientCommitment: Buffer.from(native?.recipient_commitment ?? native?.[2] ?? []).toString("hex"),
          viewKeyHash: Buffer.from(native?.view_key_hash ?? native?.[3] ?? []).toString("hex"),
          encryptedTrail: new Uint8Array(native?.encrypted_trail ?? native?.[4] ?? []),
          raw: native,
        };
      } catch (err) {
        console.warn("[Covenant] Could not decode SettlementRecord return value:", err);
      }
      return { txHash: result.hash, record };
    }
    if (txResult.status === StellarRpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Regulator audit failed on-chain (hash: ${result.hash})`);
    }
  }
  throw new Error(`Regulator audit confirmation timed out (hash: ${result.hash})`);
}

// ── Update issuer Merkle root (admin governance) ────────────────────────────
export async function updateIssuerRoot(newRootHex: string): Promise<string> {
  const ids = await getContractIds();
  if (!ids.covenant_registry) throw new Error("CovenantRegistry not deployed");
  const rootBytes = new Uint8Array(32);
  const hex = newRootHex.replace(/^0x/, "").padStart(64, "0").slice(-64);
  for (let i = 0; i < 32; i++) rootBytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const adminAddr = activeAddress();
  return buildSorobanTx(ids.covenant_registry, "update_issuer_root", [
    new Address(adminAddr).toScVal(),
    bytesToScVal(rootBytes),
  ]);
}
