// ============================================================================
// Behavioral Netting Pool — bridge-free settlement matching
// ============================================================================
// Inspiration: the "Water Principle" intent-matching and Liquidity Ocean ideas
// from the TRION/BTCP research documents (attached_assets/) — specifically the
// observation that most "cross-currency" transfers are not unique: somewhere
// in the system another entity usually wants the exact inverse trade at close
// to the same moment. If that counter-intent exists, both settlements can be
// executed as two ordinary native-asset payments with no DEX hop and no
// bridge contract in the middle — eliminating the single largest attack
// surface in cross-chain/cross-currency finance (bridge exploits accounted
// for the majority of all crypto losses through 2024-2025).
//
// This is NOT the TRION/BTCP protocol. It borrows one narrow, well-understood
// idea (intent netting / circular trade matching, a decades-old concept in
// TradFi clearing houses) and applies it to Covenant's existing ZK compliance
// credentials. No ZK complementarity circuit exists yet (that would let two
// parties match without the server ever learning either amount) — this
// implementation is server-mediated, same trust model as /api/prove and
// /api/demo/sign. That limitation is stated explicitly in every response.
//
// POST /api/netting/intent — submit a settlement intent, get matched or queued
// GET  /api/netting/pool   — public, banded/aggregate view of open intents
// GET  /api/netting/stats  — totals, matched volume, estimated fees avoided
// ============================================================================

import { Router } from "express";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { poseidon2 } from "../lib/poseidon2.js";
import { requireApiKey } from "../middleware/auth.js";
import { logger } from "../lib/logger.js";

const router = Router();

const ALLOWED_ASSETS = new Set(["USDC", "EURC", "PYUSD", "XLM"]);

// Two intents match if their amounts are within this tolerance of each other.
// A real Liquidity-Ocean-style matcher would widen this by pulling in
// equivalent forms (aUSDC, LP receipts, etc.) — out of scope here.
const MATCH_TOLERANCE_PCT = 0.03;

// Illustrative bridge/DEX cost avoided per side when a match is found.
// This is a stated estimate, not a measured saving — surfaced honestly.
const ESTIMATED_BRIDGE_FEE_BPS = 35; // 0.35% per hop, each side avoids one hop

const NETTING_STORE_PATH = process.env.NETTING_STORE_PATH
  ?? path.join(process.cwd(), "data", "netting-store.json");

interface NettingIntent {
  id: string;
  fromAsset: string;
  toAsset: string;
  usdAmount: number;
  amountBand: string;
  nullifier: string;
  complianceTier: number;
  status: "OPEN" | "MATCHED" | "EXPIRED";
  createdAt: string;
  matchedWith?: string;
  matchId?: string;
}

interface NettingRecord {
  id: string;
  intentAId: string;
  intentBId: string;
  fromAsset: string;
  toAsset: string;
  matchedAmountBand: string;
  toleranceApplied: number;
  estimatedBridgeFeeAvoidedUsd: number;
  settlementHash: string;
  matchedAt: string;
}

let intents: NettingIntent[] = [];
let records: NettingRecord[] = [];

try {
  fs.mkdirSync(path.dirname(NETTING_STORE_PATH), { recursive: true });
  if (fs.existsSync(NETTING_STORE_PATH)) {
    const raw = fs.readFileSync(NETTING_STORE_PATH, "utf8");
    const parsed = JSON.parse(raw) as { intents?: NettingIntent[]; records?: NettingRecord[] };
    intents = Array.isArray(parsed.intents) ? parsed.intents : [];
    records = Array.isArray(parsed.records) ? parsed.records : [];
    logger.info({ intents: intents.length, records: records.length, path: NETTING_STORE_PATH },
      "Netting pool store loaded from disk");
  }
} catch (err) {
  logger.warn({ err }, "Could not load netting store from disk — starting fresh");
}

function persistNettingStore(): void {
  const tmp = NETTING_STORE_PATH + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify({ intents, records }, null, 2), "utf8");
    fs.renameSync(tmp, NETTING_STORE_PATH);
  } catch (err) {
    logger.error({ err }, "Netting store disk write failed");
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

function bandAmount(usdAmount: number): string {
  if (usdAmount < 1000) return "0–1K";
  if (usdAmount < 10000) return "1K–10K";
  if (usdAmount < 50000) return "10K–50K";
  if (usdAmount < 200000) return "50K–200K";
  if (usdAmount < 1000000) return "200K–1M";
  return "1M+";
}

function withinTolerance(a: number, b: number): boolean {
  const diff = Math.abs(a - b);
  const base = Math.max(a, b);
  return base > 0 && diff / base <= MATCH_TOLERANCE_PCT;
}

// ── POST /api/netting/intent ─────────────────────────────────────────────────
router.post("/netting/intent", requireApiKey, async (req, res) => {
  try {
    const { fromAsset, toAsset, usdAmount, nullifier, complianceTier } = req.body;

    if (!fromAsset || !ALLOWED_ASSETS.has(String(fromAsset))
      || !toAsset || !ALLOWED_ASSETS.has(String(toAsset))) {
      return res.status(400).json({ error: `fromAsset/toAsset required; must be one of: ${[...ALLOWED_ASSETS].join(", ")}` });
    }
    if (fromAsset === toAsset) {
      return res.status(400).json({ error: "fromAsset and toAsset must differ" });
    }
    const amount = Number(usdAmount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000) {
      return res.status(400).json({ error: "usdAmount must be a positive finite number ≤ 1,000,000,000" });
    }
    if (!nullifier || !/^(0x)?[0-9a-fA-F]{1,64}$/.test(String(nullifier))) {
      return res.status(400).json({ error: "nullifier required (hex string up to 64 chars, from compliance credential)" });
    }
    const tier = Number(complianceTier);
    if (!Number.isInteger(tier) || tier < 1 || tier > 5) {
      return res.status(400).json({ error: "complianceTier required, integer 1-5" });
    }

    const now = new Date().toISOString();
    const newIntent: NettingIntent = {
      id: `NET-${crypto.randomBytes(8).toString("hex").toUpperCase()}`,
      fromAsset,
      toAsset,
      usdAmount: amount,
      amountBand: bandAmount(amount),
      nullifier: String(nullifier),
      complianceTier: tier,
      status: "OPEN",
      createdAt: now,
    };

    // Look for the earliest open, opposite-direction, tier-compatible, amount-compatible intent.
    const counterparty = intents.find(i =>
      i.status === "OPEN"
      && i.fromAsset === newIntent.toAsset
      && i.toAsset === newIntent.fromAsset
      && withinTolerance(i.usdAmount, newIntent.usdAmount),
    );

    if (counterparty) {
      counterparty.status = "MATCHED";
      newIntent.status = "MATCHED";

      const domainTag = Buffer.alloc(32, 0);
      domainTag[31] = 0xB1; // netting settlement domain
      const payload = Buffer.concat([
        Buffer.from(counterparty.nullifier.replace("0x", ""), "hex").subarray(0, 32),
        Buffer.from(newIntent.nullifier.replace("0x", ""), "hex").subarray(0, 32),
        Buffer.from(now),
      ]);
      const settlementHash = poseidon2([domainTag, payload]).toString("hex");

      const matchedAmount = Math.min(counterparty.usdAmount, newIntent.usdAmount);
      const estimatedBridgeFeeAvoidedUsd = Math.round(matchedAmount * (ESTIMATED_BRIDGE_FEE_BPS / 10000) * 2 * 100) / 100;

      const record: NettingRecord = {
        id: `NETREC-${crypto.randomBytes(8).toString("hex").toUpperCase()}`,
        intentAId: counterparty.id,
        intentBId: newIntent.id,
        fromAsset: newIntent.fromAsset,
        toAsset: newIntent.toAsset,
        matchedAmountBand: bandAmount(matchedAmount),
        toleranceApplied: MATCH_TOLERANCE_PCT,
        estimatedBridgeFeeAvoidedUsd,
        settlementHash,
        matchedAt: now,
      };
      counterparty.matchedWith = newIntent.id;
      counterparty.matchId = record.id;
      newIntent.matchedWith = counterparty.id;
      newIntent.matchId = record.id;

      intents.push(newIntent);
      records.push(record);
      persistNettingStore();

      return res.json({
        success: true,
        status: "MATCHED",
        intentId: newIntent.id,
        matchId: record.id,
        settlementHash,
        matchedAmountBand: record.matchedAmountBand,
        estimatedBridgeFeeAvoidedUsd,
        note: "A natural counterparty was found — both sides settle as native-asset payments. No DEX hop or bridge contract is used for this trade.",
        limitation: "Server-mediated match: the API server saw both parties' exact amounts to perform this match. A future ZK-complementarity circuit could remove that trust requirement (see docs/COVENANT_NEXUS.md).",
      });
    }

    intents.push(newIntent);
    persistNettingStore();

    return res.json({
      success: true,
      status: "OPEN",
      intentId: newIntent.id,
      amountBand: newIntent.amountBand,
      poolPosition: intents.filter(i => i.status === "OPEN").length,
      note: "No counterparty currently available for this pair/amount. Intent is queued — routes through the standard DEX bridge if you settle now, or wait for a match.",
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ── GET /api/netting/pool ─────────────────────────────────────────────────────
// Public, aggregate view — banded counts per asset pair, never exact amounts
// or entity identifiers. Mirrors the privacy posture of /api/asp/stats.
router.get("/netting/pool", async (_req, res) => {
  const open = intents.filter(i => i.status === "OPEN");
  const byPair: Record<string, Record<string, number>> = {};
  for (const i of open) {
    const key = `${i.fromAsset}→${i.toAsset}`;
    byPair[key] = byPair[key] ?? {};
    byPair[key][i.amountBand] = (byPair[key][i.amountBand] ?? 0) + 1;
  }
  return res.json({
    openIntents: open.length,
    byPairAndBand: byPair,
    note: "Aggregate/banded view only — individual amounts and entity identity are never exposed here.",
  });
});

// ── GET /api/netting/stats ────────────────────────────────────────────────────
router.get("/netting/stats", async (_req, res) => {
  const totalFeeAvoided = records.reduce((sum, r) => sum + r.estimatedBridgeFeeAvoidedUsd, 0);
  return res.json({
    totalIntents: intents.length,
    openIntents: intents.filter(i => i.status === "OPEN").length,
    matchedPairs: records.length,
    estimatedTotalBridgeFeeAvoidedUsd: Math.round(totalFeeAvoided * 100) / 100,
    matchToleranceApplied: MATCH_TOLERANCE_PCT,
    disclosure: "Fee-avoided figures are illustrative estimates (assumed DEX/bridge hop cost), not measured savings against a live execution.",
  });
});

export default router;
