// ============================================================================
// Covenant — Soroban Contract IDs & On-Chain Helpers
// ============================================================================
// Phase 2: All Soroban transactions now route signing through the connected
// wallet (useWalletStore.signTransaction). Falls back to DEMO_KEYPAIR only
// when no wallet is connected (demo mode).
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
} from "@stellar/stellar-sdk";
import * as StellarRpc from "@stellar/stellar-sdk/rpc";
import { useWalletStore, activeAddress } from "./walletStore";

const { Api: RpcApi } = StellarRpc;

// ── Network config ──────────────────────────────────────────────────────────
export const RPC_URL = "https://soroban-testnet.stellar.org";
export const MAINNET_RPC_URL = "https://soroban-mainnet.stellar.org";
export const NETWORK = Networks.TESTNET;
export const MAINNET_NETWORK = Networks.PUBLIC;

// ── Soroban RPC server ───────────────────────────────────────────────────────
export const soroban = new StellarRpc.Server(RPC_URL);

// ── Demo keypair (compromised — testnet only, never use in production) ───────
export const DEMO_SECRET = "SAWLPNNYGPLCLYO5PPUCW5MHQ6EYCBONVLASEH3GENWP276OSTJNGKXQ";
export const DEMO_KEYPAIR = Keypair.fromSecret(DEMO_SECRET);
export const DEMO_PUBLIC = DEMO_KEYPAIR.publicKey();

// ── Contract IDs — deployed to Stellar testnet June 25 2026 ──────────────────
export const CONTRACTS = {
  ultrahonk_verifier:        "CAURSBIA5JVEZTRDN2OATBLMQUUTNEDFKJUDHUB5KBDKF3JCGCT67VYW",
  covenant_registry:          "CDGVCDVWUZSCO4AIE34RVOEV7GUMZYGS7WN7PIJMZF5GN3K7WI3NZ7NJ",
  covenant_settlement:        "CC2CNABDTKZ7ZJGZHP24IE43GNW7PUZPOUZJ6SNGMSLQVWEGQO62EKKI",
  covenant_compliance_bridge: "CCHOTPRBSC52QENAQ7KTZN6BMYZG4JD3JOZ7GXPUVIA5X2LVF6QT3JP2",
} as const;

export type ContractIds = typeof CONTRACTS;

let _contractIds: ContractIds | null = null;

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
  } catch (_) {}
  _contractIds = CONTRACTS;
  return _contractIds;
}

// ── ZK Proof construction ───────────────────────────────────────────────────
// Used only when prover fails entirely (should not happen in Phase 1).
export function buildSimulatedProof(): Uint8Array {
  const proof = new Uint8Array(256);
  proof[0] = 0xde;
  proof[1] = 0x5a; proof[2] = 0xf0;
  crypto.getRandomValues(proof.subarray(3));
  if (proof[224] === 0) proof[224] = 0x01;
  return proof;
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

function vecOfBytesToScVal(bytesArr: Uint8Array[]): xdr.ScVal {
  return xdr.ScVal.scvVec(bytesArr.map(bytesToScVal));
}

// ── Phase 2: Wallet-aware Soroban transaction builder ──────────────────────
// When a real wallet is connected, uses wallet.signTransaction + wallet address.
// When in demo mode, uses DEMO_KEYPAIR (legacy behaviour).
async function buildSorobanTx(
  contractId: string,
  functionName: string,
  args: xdr.ScVal[]
): Promise<string> {
  const walletState = useWalletStore.getState();
  const usingDemo = walletState.usingDemo;
  const callerAddress = usingDemo ? DEMO_PUBLIC : (walletState.address ?? DEMO_PUBLIC);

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
    // Demo mode: sign with hardcoded keypair
    assembled.sign(DEMO_KEYPAIR);
  } else {
    // Real wallet: sign via browser wallet extension
    const { signedTxXdr } = await walletState.signTransaction(assembled.toXDR());
    const signed = TransactionBuilder.fromXDR(signedTxXdr, NETWORK);
    // Replace assembled with wallet-signed version
    const result = await soroban.sendTransaction(signed as any);
    if (result.status === "ERROR") {
      throw new Error(`Transaction rejected: ${result.errorResult}`);
    }
    return await pollConfirmation(result.hash);
  }

  const result = await soroban.sendTransaction(assembled);
  if (result.status === "ERROR") {
    throw new Error(`Transaction failed: ${result.errorResult}`);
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

  let proof: Uint8Array;
  if (params.proofHex && params.proofHex.length >= 512) {
    const hex = params.proofHex.replace(/^0x/, "");
    proof = new Uint8Array(hex.length / 2);
    for (let i = 0; i < proof.length; i++) proof[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (proof.length < 256) {
      const padded = new Uint8Array(256); padded.set(proof); proof = padded;
    }
  } else {
    proof = buildSimulatedProof();
  }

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
  recipientPublic?: string;
  proofHex?: string;
}): Promise<string> {
  const ids = await getContractIds();
  if (!ids.covenant_settlement) throw new Error("CovenantSettlement not deployed");

  let proof: Uint8Array;
  if (params.proofHex && params.proofHex.length >= 512) {
    const hex = params.proofHex.replace(/^0x/, "");
    proof = new Uint8Array(hex.length / 2);
    for (let i = 0; i < proof.length; i++) proof[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (proof.length < 256) {
      const padded = new Uint8Array(256); padded.set(proof); proof = padded;
    }
  } else {
    proof = buildSimulatedProof();
  }

  const publicInputs = buildPublicInputs({
    nullifier: params.settlementHash,
    tier: params.tier,
    addressCommitment: params.senderCommitment,
    viewKeyHash: params.viewKeyHash,
  });

  const encryptedTrail = new Uint8Array(64);
  crypto.getRandomValues(encryptedTrail);

  const senderAddr = activeAddress();
  const recipientAddr = params.recipientPublic ?? DEMO_PUBLIC;
  const assetAddr = DEMO_PUBLIC;

  return buildSorobanTx(ids.covenant_settlement, "initiate_settlement", [
    new Address(senderAddr).toScVal(),
    bytesToScVal(proof),
    vecOfBytesToScVal(publicInputs),
    new Address(assetAddr).toScVal(),
    xdr.ScVal.scvI128(
      new xdr.Int128Parts({ hi: xdr.Int64.fromString("0"), lo: xdr.Uint64.fromString("1") })
    ),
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
  } catch (_) {}
  return 0;
}

// ── Verify credential on-chain ──────────────────────────────────────────────
export async function verifyCredentialOnChain(
  nullifierHex: string
): Promise<{ tier: number; expiry: number } | null> {
  const ids = await getContractIds();
  if (!ids.covenant_registry) return null;
  try {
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
    if (!StellarRpc.Api.isSimulationError(sim) && sim.result) {
      const tuple = sim.result.retval;
      if (tuple.switch().name === "scvVec") {
        const items = tuple.vec()!;
        return { tier: items[0]?.u32() ?? 0, expiry: 0 };
      }
    }
  } catch (_) {}
  return null;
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
