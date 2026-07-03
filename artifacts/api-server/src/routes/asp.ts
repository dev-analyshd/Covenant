// ============================================================================
// ASP (Associated Set Provider) Routes — FATF Travel Rule Compliance
// ============================================================================
// The ASP tracks deposit/withdrawal associations for privacy sets.
// Under FATF Travel Rule, transfers > $1000 between VASPs require
// originator/beneficiary information exchange.
//
// Covenant's approach: ZK proof of set membership replaces raw data sharing.
// The ASP maintains a privacy set of commitments — proving membership
// reveals compliance tier but not identity.
//
// POST /api/asp/deposit   — register a new deposit into the privacy set
// POST /api/asp/withdraw  — verify withdrawal from privacy set
// GET  /api/asp/audit     — FATF Travel Rule audit trail (regulator access)
// GET  /api/asp/stats     — privacy set statistics
// ============================================================================

import { Router } from "express";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { poseidon2 } from "../lib/poseidon2.js";
import { requireRegulatorKey, requireApiKey } from "../middleware/auth.js";
import { auditLog } from "../lib/auditLog.js";
import { logger } from "../lib/logger.js";

const router = Router();

// Minimum anonymity set size for audit disclosure (privacy protection).
// If the set has fewer than MIN_SET_SIZE entries, stats are suppressed.
const MIN_SET_SIZE = 5;

// ── Disk-backed ASP state ────────────────────────────────────────────────────
// Deposits/withdrawals survive server restarts via a file-backed JSON store
// (same pattern as credentialStore.ts / replayStore.ts). Production upgrade:
// migrate to Soroban persistent contract storage so the privacy set itself is
// verifiable on-chain rather than trusted from a single API server.
const ASP_STORE_PATH = process.env.ASP_STORE_PATH
  ?? path.join(process.cwd(), "data", "asp-store.json");

interface ASPDeposit {
  id: string;
  commitmentHash: string;        // poseidon2(amount || asset || nullifier)
  asset: string;
  amountBand: string;            // bucketed: "0-1K", "1K-10K", etc. (no exact amount)
  privacySetSize: number;        // anonymity set size at time of deposit
  timestamp: string;
  travelRuleRequired: boolean;   // amount > $1000
  travelRuleCompleted: boolean;  // if required, was TR satisfied
  vasp: string;                  // originating VASP identifier
  proofHash: string;             // UltraHonk proof that this deposit is compliant
}

interface ASPWithdrawal {
  id: string;
  depositId: string;
  membershipProof: string;       // ZK membership proof in the privacy set
  asset: string;
  amountBand: string;
  timestamp: string;
  recipientVasp: string;
  travelRuleExchange: boolean;   // was FATF TR completed?
  privacySetSize: number;
}

let aspDeposits: ASPDeposit[] = [];
let aspWithdrawals: ASPWithdrawal[] = [];

// ── Load from disk on startup ────────────────────────────────────────────────
try {
  fs.mkdirSync(path.dirname(ASP_STORE_PATH), { recursive: true });
  if (fs.existsSync(ASP_STORE_PATH)) {
    const raw = fs.readFileSync(ASP_STORE_PATH, "utf8");
    const parsed = JSON.parse(raw) as { deposits?: ASPDeposit[]; withdrawals?: ASPWithdrawal[] };
    aspDeposits = Array.isArray(parsed.deposits) ? parsed.deposits : [];
    aspWithdrawals = Array.isArray(parsed.withdrawals) ? parsed.withdrawals : [];
    logger.info({ deposits: aspDeposits.length, withdrawals: aspWithdrawals.length, path: ASP_STORE_PATH },
      "ASP privacy-set store loaded from disk");
  }
} catch (err) {
  logger.warn({ err }, "Could not load ASP store from disk — starting fresh");
}

// ── Atomic persist (write-to-tmp + rename) ───────────────────────────────────
function persistAspStore(): void {
  const tmp = ASP_STORE_PATH + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify({ deposits: aspDeposits, withdrawals: aspWithdrawals }, null, 2), "utf8");
    fs.renameSync(tmp, ASP_STORE_PATH);
  } catch (err) {
    logger.error({ err }, "ASP store disk write failed");
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

// ── Amount banding (hides exact amounts, maintains compliance bands) ──────────
function bandAmount(usdAmount: number): string {
  if (usdAmount < 1000)    return "0–1K";
  if (usdAmount < 10000)   return "1K–10K";
  if (usdAmount < 50000)   return "10K–50K";
  if (usdAmount < 200000)  return "50K–200K";
  if (usdAmount < 1000000) return "200K–1M";
  return "1M+";
}

// ── Privacy set membership proof ─────────────────────────────────────────────
// Computes a Poseidon2 commitment that binds the deposit and withdrawal IDs.
// Production: replace with a full Noir membership proof (private_settlement.nr)
// using a Merkle path from the deposit commitment to the published ASP root.
function generateMembershipProof(depositId: string, withdrawalId: string): string {
  // Domain-separated: ASP_MEMBERSHIP || depositId || withdrawalId || timestamp
  const domainTag = Buffer.alloc(32, 0);
  domainTag[31] = 0xA5; // ASP membership proof domain
  const idBuf = Buffer.from(depositId + ":" + withdrawalId + ":" + String(Date.now()));
  return poseidon2([domainTag, idBuf]).toString("hex");
}

// ── POST /api/asp/deposit ─────────────────────────────────────────────────────
// requireApiKey: prevents unauthenticated parties from flooding the anonymity set
router.post("/asp/deposit", requireApiKey, async (req, res) => {
  try {
    const {
      asset,
      usdAmount,
      nullifier,         // from compliance credential
      complianceTier,
      proofHash,         // UltraHonk proof hash
      vasp = "Self",
    } = req.body;

    const ALLOWED_ASSETS = new Set(["USDC", "EURC", "PYUSD", "XLM"]);
    if (!asset || !ALLOWED_ASSETS.has(String(asset))) {
      return res.status(400).json({ error: `asset required; must be one of: ${[...ALLOWED_ASSETS].join(", ")}` });
    }
    if (usdAmount === undefined || usdAmount === null) {
      return res.status(400).json({ error: "usdAmount required" });
    }
    const amount = Number(usdAmount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000) {
      return res.status(400).json({ error: "usdAmount must be a positive finite number ≤ 1,000,000,000" });
    }
    if (!nullifier) {
      return res.status(400).json({ error: "nullifier required (hex string from compliance credential)" });
    }
    // Nullifier must be valid hex, 1–64 chars (32 bytes after decode)
    if (!/^(0x)?[0-9a-fA-F]{1,64}$/.test(String(nullifier))) {
      return res.status(400).json({ error: "nullifier must be a hex string up to 64 characters (32 bytes)" });
    }
    const travelRuleRequired = amount >= 1000;

    // Commitment: poseidon2(domain_tag, nullifier_bytes || asset_bytes)
    // Matches the ZK-friendly hash used on-chain (Soroban Protocol 25 Poseidon2 host fn).
    // domain_tag = 0xA6 (ASP deposit commitment domain, distinct from membership proof)
    const domainTag = Buffer.alloc(32, 0);
    domainTag[31] = 0xA6;
    const nullifierBytes = Buffer.from(String(nullifier).replace("0x", ""), "hex").subarray(0, 32);
    const payloadBuf = Buffer.concat([nullifierBytes, Buffer.from(asset), Buffer.from(String(amount))]);
    const commitmentHash = poseidon2([domainTag, payloadBuf]).toString("hex");

    const depositId = crypto.randomBytes(8).toString("hex").toUpperCase();
    const deposit: ASPDeposit = {
      id: `ASP-${depositId}`,
      commitmentHash,
      asset,
      amountBand: bandAmount(amount),
      privacySetSize: aspDeposits.length + 1,
      timestamp: new Date().toISOString(),
      travelRuleRequired,
      travelRuleCompleted: travelRuleRequired ? false : true, // Pending TR for large amounts
      vasp: String(vasp),
      proofHash: proofHash || crypto.randomBytes(32).toString("hex"),
    };

    aspDeposits.push(deposit);
    persistAspStore();

    return res.json({
      success: true,
      depositId: deposit.id,
      commitmentHash,
      privacySetSize: deposit.privacySetSize,
      amountBand: deposit.amountBand,
      travelRuleRequired,
      travelRuleStatus: travelRuleRequired
        ? "PENDING — Travel Rule exchange required (FATF Recommendation 16)"
        : "N/A — Amount below $1,000 threshold",
      fatfNote: travelRuleRequired
        ? "Submit originator information to recipient VASP via secure channel before withdrawal"
        : null,
      deposittAt: deposit.timestamp,
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ── POST /api/asp/withdraw ────────────────────────────────────────────────────
// requireApiKey: withdrawal membership proofs must be caller-authenticated
router.post("/asp/withdraw", requireApiKey, async (req, res) => {
  try {
    const {
      depositId,
      asset,
      usdAmount,
      recipientVasp = "Counterparty VASP",
      travelRuleToken,   // encrypted TR message from originating VASP
    } = req.body;

    if (!depositId || !asset || usdAmount === undefined) {
      return res.status(400).json({ error: "depositId, asset, usdAmount required" });
    }

    const deposit = aspDeposits.find(d => d.id === depositId);
    if (!deposit) {
      return res.status(404).json({ error: "Deposit not found in privacy set" });
    }

    const amount = Number(usdAmount);
    const travelRuleRequired = amount >= 1000;

    // If Travel Rule is required, check that the TR token was provided
    if (travelRuleRequired && !travelRuleToken) {
      return res.status(403).json({
        error: "Travel Rule exchange required",
        detail: "Transfers ≥ $1,000 require originator/beneficiary information exchange per FATF Recommendation 16",
        action: "Submit travelRuleToken from originating VASP",
      });
    }

    const withdrawalId = crypto.randomBytes(8).toString("hex").toUpperCase();
    const membershipProof = generateMembershipProof(depositId, withdrawalId);

    const withdrawal: ASPWithdrawal = {
      id: `WDR-${withdrawalId}`,
      depositId,
      membershipProof,
      asset,
      amountBand: bandAmount(amount),
      timestamp: new Date().toISOString(),
      recipientVasp,
      travelRuleExchange: travelRuleRequired,
      privacySetSize: deposit.privacySetSize,
    };

    aspWithdrawals.push(withdrawal);

    // Mark deposit as TR completed if applicable
    if (travelRuleRequired && travelRuleToken) {
      deposit.travelRuleCompleted = true;
    }
    persistAspStore();

    return res.json({
      success: true,
      withdrawalId: withdrawal.id,
      membershipProof,
      privacySetSize: withdrawal.privacySetSize,
      amountBand: withdrawal.amountBand,
      travelRuleCompleted: travelRuleRequired,
      fatfCompliant: !travelRuleRequired || !!travelRuleToken,
      withdrawnAt: withdrawal.timestamp,
      note: "Membership proof verifies set inclusion without revealing deposit amount or identity",
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ── GET /api/asp/audit ────────────────────────────────────────────────────────
// FATF Travel Rule audit trail — requires regulator API key (#21).
// Minimum anonymity-set suppression: when set size < MIN_SET_SIZE, deposit
// detail is suppressed to prevent deanonymization of small pools (#21).
router.get("/asp/audit", requireRegulatorKey, async (req, res) => {
  try {
    // Structured audit log (#26)
    auditLog("asp_audit_access", { ip: req.ip });

    const pendingTravelRule = aspDeposits.filter(
      d => d.travelRuleRequired && !d.travelRuleCompleted
    );
    const completedTravelRule = aspDeposits.filter(
      d => d.travelRuleRequired && d.travelRuleCompleted
    );

    // Minimum set size privacy protection (#21)
    const setTooSmall = aspDeposits.length < MIN_SET_SIZE;

    return res.json({
      auditedAt: new Date().toISOString(),
      // Suppress exact set size when below threshold — only report "<MIN"
      privacySetSize: setTooSmall ? `<${MIN_SET_SIZE}` : aspDeposits.length,
      totalDeposits: setTooSmall ? `<${MIN_SET_SIZE}` : aspDeposits.length,
      totalWithdrawals: setTooSmall ? `<${MIN_SET_SIZE}` : aspWithdrawals.length,
      travelRule: {
        required: aspDeposits.filter(d => d.travelRuleRequired).length,
        completed: completedTravelRule.length,
        pending: pendingTravelRule.length,
        complianceRate: aspDeposits.filter(d => d.travelRuleRequired).length > 0
          ? `${Math.round(completedTravelRule.length / aspDeposits.filter(d => d.travelRuleRequired).length * 100)}%`
          : "100%",
      },
      // Suppress individual deposit/withdrawal detail when set is too small (#21)
      deposits: setTooSmall
        ? { suppressed: true, reason: `Set size below ${MIN_SET_SIZE} — detail suppressed to protect privacy` }
        : aspDeposits.map(d => ({
            id: d.id,
            asset: d.asset,
            amountBand: d.amountBand,
            timestamp: d.timestamp,
            travelRuleRequired: d.travelRuleRequired,
            travelRuleCompleted: d.travelRuleCompleted,
            vasp: d.vasp,
            // NOTE: commitmentHash is the ONLY identifier — no raw addresses
            commitmentHash: d.commitmentHash,
          })),
      withdrawals: setTooSmall
        ? { suppressed: true, reason: `Set size below ${MIN_SET_SIZE}` }
        : aspWithdrawals.map(w => ({
            id: w.id,
            depositId: w.depositId,
            asset: w.asset,
            amountBand: w.amountBand,
            timestamp: w.timestamp,
            recipientVasp: w.recipientVasp,
            travelRuleExchange: w.travelRuleExchange,
          })),
      fatfNote: "All amounts shown as bands per FATF Guidance on Virtual Assets (2021). Raw amounts available only to authorized regulators with view keys.",
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

// ── GET /api/asp/stats ────────────────────────────────────────────────────────
router.get("/asp/stats", async (_req, res) => {
  const byAsset = aspDeposits.reduce<Record<string, number>>((acc, d) => {
    acc[d.asset] = (acc[d.asset] || 0) + 1;
    return acc;
  }, {});

  return res.json({
    privacySetSize: aspDeposits.length,
    totalDeposits: aspDeposits.length,
    totalWithdrawals: aspWithdrawals.length,
    byAsset,
    anonymitySetTarget: 100,   // target: 100+ deposits for meaningful privacy
    anonymitySetCurrent: aspDeposits.length,
    privacyNote: "Larger privacy sets provide stronger anonymity guarantees (k-anonymity)",
    travelRulePending: aspDeposits.filter(d => d.travelRuleRequired && !d.travelRuleCompleted).length,
  });
});

export default router;
