// ============================================================================
// Covenant — Regulator Session Routes
// ============================================================================
// POST /api/regulator/login        — exchange raw key for a session token
// POST /api/regulator/logout       — revoke current session token
// GET  /api/regulator/audit-log    — jurisdiction-scoped HMAC-chained log
// GET  /api/regulator/verify-chain — verify log chain integrity
// ============================================================================

import { Router } from "express";
import { requireRegulatorKey, requireRegulatorSession } from "../middleware/auth.js";
import { auditLog, readAuditLog, verifyChain, getChainHead } from "../lib/auditLog.js";
import { createSessionToken, revokeSessionToken } from "../lib/sessionStore.js";

const router = Router();

const VALID_JURISDICTIONS = new Set([
  "US", "EU", "UK", "SG", "JP", "AU", "CA", "CH", "FATF",
]);

// ── POST /api/regulator/login ─────────────────────────────────────────────────
// Validates the raw REGULATOR_API_KEY, issues a short-lived signed session
// token scoped to the requested jurisdictions. The raw key is never stored
// or returned in the response.
router.post("/regulator/login", requireRegulatorKey, (req, res) => {
  const { jurisdictions = ["FATF"], regulatorId, ttlMinutes } = req.body ?? {};

  const scopedJurisdictions: string[] = Array.isArray(jurisdictions)
    ? jurisdictions.filter((j: unknown) => typeof j === "string" && VALID_JURISDICTIONS.has(j))
    : [];

  if (scopedJurisdictions.length === 0) {
    res.status(400).json({
      error: "At least one valid jurisdiction required",
      valid: [...VALID_JURISDICTIONS],
    });
    return;
  }

  const id =
    typeof regulatorId === "string" && regulatorId.trim()
      ? `REG-${regulatorId.trim().replace(/[^A-Z0-9_-]/gi, "").toUpperCase()}`
      : `REG-${req.ip?.replace(/[^0-9]/g, "") || "ANON"}-${Date.now()}`;

  const ttl = typeof ttlMinutes === "number" && ttlMinutes > 0 && ttlMinutes <= 1440
    ? ttlMinutes
    : 480;

  const token = createSessionToken(id, scopedJurisdictions, ttl);
  const expUnix = Math.floor(Date.now() / 1000) + ttl * 60;

  auditLog("regulator_login", {
    ip: req.ip,
    regulatorId: id,
    jurisdictions: scopedJurisdictions,
    ttlMinutes: ttl,
  });

  res.json({
    token,
    regulatorId: id,
    jurisdictions: scopedJurisdictions,
    exp: expUnix,
    expiresAt: new Date(expUnix * 1000).toISOString(),
    ttlMinutes: ttl,
  });
});

// ── POST /api/regulator/logout ────────────────────────────────────────────────
// Revokes the current session token in the server-side store.
router.post("/regulator/logout", requireRegulatorSession, (req, res) => {
  const token = (req.headers.authorization ?? "").slice(7).trim();
  const revoked = revokeSessionToken(token);

  auditLog("regulator_logout", {
    ip: req.ip,
    sub: req.regulatorSession?.sub,
    jurisdictions: req.regulatorSession?.jurisdictions,
  });

  res.json({ success: revoked, message: revoked ? "Session revoked" : "Token not found" });
});

// ── GET /api/regulator/audit-log ─────────────────────────────────────────────
// Returns HMAC-chained audit log entries, filtered to the session's jurisdiction
// scope. Query params: limit (default 200), event (filter by event type).
router.get("/regulator/audit-log", requireRegulatorSession, (req, res) => {
  const session = req.regulatorSession!;
  const limit = Math.min(Number(req.query.limit) || 200, 1000);
  const eventFilter = typeof req.query.event === "string" ? req.query.event : undefined;

  const entries = readAuditLog({
    limit,
    jurisdictions: session.jurisdictions,
  }).filter((e) => !eventFilter || e.event === eventFilter);

  const head = getChainHead();

  res.json({
    entries,
    chainHead: head,
    regulatorId: session.sub,
    jurisdictions: session.jurisdictions,
    returnedCount: entries.length,
    sessionExp: session.exp,
  });
});

// ── GET /api/regulator/verify-chain ──────────────────────────────────────────
// Re-reads the entire audit log file and verifies every HMAC link in the chain.
// A broken chain means at least one entry was modified or deleted after writing.
router.get("/regulator/verify-chain", requireRegulatorSession, (req, res) => {
  const result = verifyChain();
  const head = getChainHead();

  auditLog("chain_verification", {
    ip: req.ip,
    sub: req.regulatorSession!.sub,
    result: result.valid ? "ok" : "broken",
    brokenAt: result.brokenAt,
    totalEntries: result.totalEntries,
  });

  res.json({
    ...result,
    chainHead: head,
    verifiedAt: new Date().toISOString(),
  });
});

export default router;
