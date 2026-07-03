// ============================================================================
// Covenant — Stellar Horizon Client
// ============================================================================
// Phase 2: sendPayment routes through the connected wallet when available.
// When a real wallet is connected (usingDemo === false), the tx is built,
// signed by the wallet extension, then submitted.
// Demo mode retains the old COVENANT_KEYPAIR path.
// ============================================================================

import {
  Horizon,
  Keypair,
  Networks,
  TransactionBuilder,
  BASE_FEE,
  Asset,
  Operation,
  Memo,
} from "@stellar/stellar-sdk";
import { useWalletStore } from "./walletStore";

// Network is selected via VITE_STELLAR_NETWORK ("testnet" | "mainnet"), the same
// switch used in contracts.ts — keep both files in sync when flipping to mainnet.
const IS_MAINNET = import.meta.env.VITE_STELLAR_NETWORK === "mainnet";

export const TESTNET_HORIZON = "https://horizon-testnet.stellar.org";
export const MAINNET_HORIZON = "https://horizon.stellar.org";
export const HORIZON_URL = IS_MAINNET ? MAINNET_HORIZON : TESTNET_HORIZON;

export const TESTNET_RPC = "https://soroban-testnet.stellar.org";
export const MAINNET_RPC = "https://soroban-mainnet.stellar.org";
export const RPC_URL = IS_MAINNET ? MAINNET_RPC : TESTNET_RPC;

export const NETWORK_PASSPHRASE = IS_MAINNET ? Networks.PUBLIC : Networks.TESTNET;

// COVENANT_KEYPAIR is an ephemeral key used ONLY for on-chain lookups (public key only).
// No secret ever enters the browser bundle.
//
// Signing paths:
//   Demo mode  → POST /api/demo/sign  (server-side, secret stays on server)
//   Wallet mode → wallet extension signTransaction()  (user holds key, never server)
//
// ⚠️ NEVER set a real secret via a VITE_ environment variable — VITE_ vars are
// bundled into the client-side JavaScript and visible to any user of the page.
export const COVENANT_KEYPAIR = Keypair.random(); // ephemeral — no secret in bundle
export const COVENANT_PUBLIC = COVENANT_KEYPAIR.publicKey();

export const server = new Horizon.Server(HORIZON_URL);

export interface StellarAccount {
  id: string;
  sequence: string;
  balances: Array<{
    balance: string;
    asset_type: string;
    asset_code?: string;
    asset_issuer?: string;
  }>;
  thresholds: { low_threshold: number; med_threshold: number; high_threshold: number };
  flags: { auth_required: boolean; auth_revocable: boolean; auth_clawback_enabled: boolean };
  last_modified_ledger: number;
}

export interface StellarTransaction {
  id: string;
  hash: string;
  created_at: string;
  source_account: string;
  fee_charged: string;
  operation_count: number;
  memo_type: string;
  memo?: string;
  successful: boolean;
  // NOTE: the raw Horizon SDK record's `ledger` field is an async link-follow
  // function (CallFunction<LedgerRecord>), not the sequence number — using it
  // directly stringifies the function body. The real sequence lives in
  // `ledger_attr`. fetchTransactions() below remaps this so callers always
  // get a plain number here.
  ledger: number;
}

export interface NetworkStats {
  fee_stats: {
    last_ledger: string;
    last_ledger_base_fee: string;
    ledger_capacity_usage: string;
    fee_charged: { max: string; min: string; mode: string; p10: string; p50: string; p90: string };
  };
  ledger: {
    sequence: number;
    closed_at: string;
    transaction_count: number;
    successful_transaction_count: number;
    failed_transaction_count: number;
    operation_count: number;
    base_fee_in_stroops: number;
  };
}

export async function fetchAccount(publicKey: string): Promise<StellarAccount> {
  const account = await server.loadAccount(publicKey);
  return account as unknown as StellarAccount;
}

export async function fetchTransactions(
  publicKey: string,
  limit = 20
): Promise<StellarTransaction[]> {
  const txs = await server.transactions().forAccount(publicKey).limit(limit).order("desc").call();
  // Horizon SDK records expose `ledger` as an async link-follow function and
  // put the actual sequence number in `ledger_attr` — remap here so every
  // consumer of StellarTransaction gets a plain number, never a function.
  return txs.records.map((r: any) => ({
    ...r,
    ledger: r.ledger_attr ?? r.ledger,
  })) as unknown as StellarTransaction[];
}

export async function fetchNetworkStats(): Promise<NetworkStats> {
  const [feeStats, ledgerData] = await Promise.all([
    fetch(`${TESTNET_HORIZON}/fee_stats`).then((r) => r.json()),
    fetch(`${TESTNET_HORIZON}/ledgers?order=desc&limit=1`).then((r) => r.json()),
  ]);
  const ledger = ledgerData?._embedded?.records?.[0] ?? ledgerData?.records?.[0] ?? null;
  return { fee_stats: feeStats, ledger };
}

export async function fetchOperations(publicKey: string, limit = 30) {
  const ops = await server.operations().forAccount(publicKey).limit(limit).order("desc").call();
  return ops.records;
}

// ── Live Stellar DEX path-finding ───────────────────────────────────────────
// Queries Horizon's real strict-send path-finding endpoint — no hardcoded or
// simulated exchange rates. Covenant's demo assets (USDC/EURC/PYUSD) are
// self-issued testnet tokens with no real counterparty liquidity, so this
// will honestly return "no path" for most pairs rather than fabricating a
// number. That is the correct behavior: an illiquid market has no rate.
export interface DexPathQuote {
  destinationAmount: string;
  sourceAmount: string;
  path: string[]; // asset codes, e.g. ["USDC", "XLM", "EURC"]
  rate: number;
}

function assetFor(code: string, issuer: string) {
  return code === "XLM" ? Asset.native() : new Asset(code, issuer);
}

export async function fetchDexPathQuote(
  sourceCode: string,
  destCode: string,
  sourceAmount: string,
  issuer: string
): Promise<DexPathQuote | null> {
  if (!sourceAmount || parseFloat(sourceAmount) <= 0) return null;
  try {
    const sourceAsset = assetFor(sourceCode, issuer);
    const destAsset = assetFor(destCode, issuer);
    const paths = await server
      .strictSendPaths(sourceAsset, sourceAmount, [destAsset])
      .call();
    const best = paths.records?.[0];
    if (!best) return null;
    const path = [
      sourceCode,
      ...(best.path ?? []).map((p: any) => p.asset_type === "native" ? "XLM" : p.asset_code),
      destCode,
    ];
    return {
      destinationAmount: best.destination_amount,
      sourceAmount: best.source_amount,
      path,
      rate: parseFloat(best.destination_amount) / parseFloat(best.source_amount),
    };
  } catch {
    return null; // No path found on-chain — never fabricate a synthetic rate
  }
}

export async function buildPaymentTx(
  fromSecret: string,
  toPublic: string,
  amount: string,
  assetCode: string = "XLM",
  memo: string = ""
) {
  const fromKp = Keypair.fromSecret(fromSecret);
  const account = await server.loadAccount(fromKp.publicKey());
  const asset = assetCode === "XLM" ? Asset.native() : new Asset(assetCode, toPublic);
  const txBuilder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  }).addOperation(
    Operation.payment({ destination: toPublic, asset, amount })
  );
  if (memo) txBuilder.addMemo(Memo.text(memo.slice(0, 28)));
  const tx = txBuilder.setTimeout(30).build();
  tx.sign(fromKp);
  return tx;
}

export async function submitTx(tx: any) {
  return server.submitTransaction(tx);
}

// ── Demo account public key (lazy-fetched from server) ───────────────────────
// The secret lives only on the server; the frontend only needs the public key
// to load the account sequence number for tx construction.
let _demoPubKey: string | null = null;
export async function getDemoPubKey(): Promise<string> {
  if (_demoPubKey) return _demoPubKey;
  try {
    const resp = await fetch("/api/demo/pubkey");
    if (resp.ok) {
      const data = await resp.json();
      if (data.publicKey) { _demoPubKey = data.publicKey; return _demoPubKey!; }
    }
  } catch { /* fall through */ }
  return COVENANT_PUBLIC; // ephemeral fallback — tx will fail if account not funded
}

// ── Send XLM payment (Phase 2: wallet-aware) ────────────────────────────────
// When a real wallet is connected:
//   1. Build the transaction with wallet's public key as source
//   2. Sign via the wallet extension (signTransaction)
//   3. Submit to Horizon
// When in demo mode: build the unsigned tx, POST to /api/demo/sign (server holds
//   the secret), receive signed XDR back, then submit.  The secret NEVER enters
//   the browser bundle.
export async function sendPayment(params: {
  toPublic: string;
  amount: string;
  memo?: string;
}): Promise<string> {
  const walletState = useWalletStore.getState();
  const usingDemo = walletState.usingDemo;

  if (usingDemo) {
    // Demo path: server-side signing — secret stays on the server
    const fromPublic = await getDemoPubKey();
    const account = await server.loadAccount(fromPublic);
    const txBuilder = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    }).addOperation(
      Operation.payment({
        destination: params.toPublic,
        asset: Asset.native(),
        amount: params.amount,
      })
    );
    if (params.memo) txBuilder.addMemo(Memo.text(params.memo.slice(0, 28)));
    const tx = txBuilder.setTimeout(30).build();

    const signResp = await fetch("/api/demo/sign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txXdr: tx.toXDR() }),
    });
    if (!signResp.ok) {
      const err = await signResp.json().catch(() => ({}));
      throw new Error(`Demo sign failed: ${(err as any).error || signResp.statusText}`);
    }
    const { signedTxXdr } = await signResp.json();

    const result = await fetch(`${TESTNET_HORIZON}/transactions`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ tx: signedTxXdr }),
    });
    const data = await result.json();
    if (!data.hash) {
      throw new Error(`Payment failed: ${data.title ?? data.extras?.result_codes?.transaction ?? "unknown error"}`);
    }
    return data.hash as string;
  }

  // Real wallet path: build → sign via extension → submit
  const fromPublic = walletState.address ?? COVENANT_PUBLIC;
  const account = await server.loadAccount(fromPublic);
  const txBuilder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  }).addOperation(
    Operation.payment({
      destination: params.toPublic,
      asset: Asset.native(),
      amount: params.amount,
    })
  );
  if (params.memo) txBuilder.addMemo(Memo.text(params.memo.slice(0, 28)));
  const tx = txBuilder.setTimeout(30).build();

  const { signedTxXdr } = await walletState.signTransaction(tx.toXDR());
  const result = await fetch(`${TESTNET_HORIZON}/transactions`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ tx: signedTxXdr }),
  });
  const data = await result.json();
  if (!data.successful && !data.hash) {
    throw new Error(`Payment failed: ${data.title ?? data.extras?.result_codes?.transaction ?? "unknown error"}`);
  }
  return data.hash as string;
}

export function formatXLM(val: string | number): string {
  const n = typeof val === "string" ? parseFloat(val) : val;
  return n.toFixed(7);
}

export function shortKey(key: string): string {
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

export function explorerTx(hash: string) {
  return `https://stellar.expert/explorer/testnet/tx/${hash}`;
}

export function explorerAccount(addr: string) {
  return `https://stellar.expert/explorer/testnet/account/${addr}`;
}

export function explorerContract(contractId: string) {
  return `https://stellar.expert/explorer/testnet/contract/${contractId}`;
}
