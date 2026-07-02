// ============================================================================
// Covenant API — Authentication & Authorization Middleware
// ============================================================================
// Three protection levels:
//   requireApiKey   — any valid API key (callers, VASPs)
//   requireAdminKey — admin API key only (issuer-root updates, governance)
//   requireRegulatorKey — regulator key (SAR/STR exports, audit access)
//
// Keys are loaded from environment variables. In production, rotate via secret
// manager (HashiCorp Vault, AWS Secrets Manager) and never hardcode.
//
// Header: Authorization: Bearer <key>
// ============================================================================

import type { Request, Response, NextFunction } from "express";
import { auditLog } from "../lib/auditLog.js";

function extractBearer(req: Request): string | null {
  const header = req.headers.authorization ?? "";
  if (header.startsWith("Bearer ")) return header.slice(7).trim();
  // Also accept X-API-Key for legacy callers
  const xKey = req.headers["x-api-key"];
  if (typeof xKey === "string" && xKey.length > 0) return xKey.trim();
  return null;
}

/** Require any valid API key. Rejects with 401 if missing/wrong. */
export function requireApiKey(req: Request, res: Response, next: NextFunction): void {
  const apiKey = process.env.API_KEY;
  if (!apiKey) {
    // API_KEY not configured — development/test mode, allow through but log.
    // In production this env var MUST be set; the caller should set it.
    next();
    return;
  }
  const provided = extractBearer(req);
  if (!provided || provided !== apiKey) {
    res.status(401).json({ error: "Unauthorized — valid API key required (Authorization: Bearer <key>)" });
    return;
  }
  next();
}

/** Require admin API key. Used for governance operations. */
export function requireAdminKey(req: Request, res: Response, next: NextFunction): void {
  const adminKey = process.env.ADMIN_API_KEY;
  if (!adminKey) {
    // ADMIN_API_KEY not configured — block all admin operations
    res.status(503).json({ error: "Admin operations unavailable — ADMIN_API_KEY not configured" });
    return;
  }
  const provided = extractBearer(req);
  if (!provided || provided !== adminKey) {
    auditLog("admin_auth_failure", { ip: req.ip, path: req.path });
    res.status(401).json({ error: "Unauthorized — admin key required" });
    return;
  }
  next();
}

/** Require regulator API key. Used for SAR/STR exports and audit endpoints. */
export function requireRegulatorKey(req: Request, res: Response, next: NextFunction): void {
  const regulatorKey = process.env.REGULATOR_API_KEY;
  if (!regulatorKey) {
    // REGULATOR_API_KEY not configured — block all regulatory data access
    res.status(503).json({ error: "Regulator access unavailable — REGULATOR_API_KEY not configured" });
    return;
  }
  const provided = extractBearer(req);
  if (!provided || provided !== regulatorKey) {
    auditLog("regulator_auth_failure", { ip: req.ip, path: req.path });
    res.status(401).json({ error: "Unauthorized — regulator key required" });
    return;
  }
  auditLog("regulator_access", { ip: req.ip, path: req.path, method: req.method });
  next();
}
