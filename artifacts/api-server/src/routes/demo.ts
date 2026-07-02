// ============================================================================
// Demo Signing Route — server-side transaction signing for testnet demo mode
// ============================================================================
// The demo Stellar secret is stored SERVER-SIDE only (STELLAR_SECRET env var).
// It never enters the browser bundle. The frontend builds an unsigned XDR
// transaction, POSTs it here, and receives the signed XDR back.
//
// ⚠️ TESTNET-ONLY: The demo key (SAWLPNN...) is publicly compromised.
//    Production signing must use a connected wallet extension (Freighter, LOBSTR).
//
// POST /api/demo/sign   { txXdr: string } → { signedTxXdr: string }
// GET  /api/demo/pubkey                  → { publicKey: string }
// ============================================================================

import { Router } from "express";
import { Keypair, TransactionBuilder, Networks } from "@stellar/stellar-sdk";

const router = Router();

const DEMO_SECRET = process.env.STELLAR_SECRET ?? "";
let DEMO_KEYPAIR: Keypair | null = null;
let DEMO_PUBLIC: string | null = null;

if (DEMO_SECRET) {
  try {
    DEMO_KEYPAIR = Keypair.fromSecret(DEMO_SECRET);
    DEMO_PUBLIC = DEMO_KEYPAIR.publicKey();
  } catch {
    console.warn("[demo] STELLAR_SECRET is set but invalid — demo signing disabled");
  }
}

// ── GET /api/demo/pubkey — returns the demo account public key ────────────────
// Safe to expose: the public key is not a secret.
// Returns null.publicKey when STELLAR_SECRET is not configured.
router.get("/demo/pubkey", (_req, res) => {
  res.json({
    publicKey: DEMO_PUBLIC,
    configured: !!DEMO_KEYPAIR,
    note: DEMO_KEYPAIR
      ? "Testnet demo account — DO NOT use on mainnet"
      : "STELLAR_SECRET not configured on server — connect a wallet instead",
  });
});

// ── POST /api/demo/sign — sign an XDR transaction with the demo key ──────────
// Request body: { txXdr: string }  (base64 XDR of unsigned transaction)
// Response:     { signedTxXdr: string }
router.post("/demo/sign", (req, res) => {
  if (!DEMO_KEYPAIR) {
    return res.status(503).json({
      error: "Demo signing not configured — set STELLAR_SECRET on the server or connect a wallet",
    });
  }

  const { txXdr } = req.body;
  if (!txXdr || typeof txXdr !== "string") {
    return res.status(400).json({ error: "txXdr (base64 XDR string) required" });
  }

  try {
    const tx = TransactionBuilder.fromXDR(txXdr, Networks.TESTNET);
    tx.sign(DEMO_KEYPAIR);
    return res.json({ signedTxXdr: tx.toXDR() });
  } catch (err: any) {
    return res.status(400).json({ error: `Failed to sign transaction: ${err.message}` });
  }
});

export default router;
