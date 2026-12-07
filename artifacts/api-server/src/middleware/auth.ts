// ============================================================================
// Covenant API — Authentication & Authorization Middleware
// ============================================================================
// Three protection levels:
//   requireApiKey          — any valid API key (callers, VASPs)
//   requireAdminKey        — admin API key only (issuer-root updates, governance)
//   requireRegulatorKey    — raw regulator key, used ONLY for POST /regulator/login
//   requireRegulatorSession— short-lived signed session token (all other regulator routes)
//
// Keys are loaded from environment variables. In production, rotate via secret
// manager (HashiCorp Vault, AWS Secrets Manager) and never hardcode.
//
// Header: Authorization: Bearer <key|token>
// ============================================================================

import type { Request, Response, NextFunction } from "express";
import { auditLog } from "../lib/auditLog.js";
import { validateSessionToken, type SessionPayload } from "../lib/sessionStore.js";

// ── Extend Express Request with regulator session ─────────────────────────────
declare global {
  namespace Express {
    interface Request {
      regulatorSession?: SessionPayload;
    }
  }
}

function extractBearer(req: Request): string | null {
  const header = req.headers.authorization ?? "";
  if (header.startsWith("Bearer ")) return header.slice(7).trim();
  const xKey = req.headers["x-api-key"];
  if (typeof xKey === "string" && xKey.length > 0) return xKey.trim();
  return null;
}

/**
 * First-party browser request detection.
 *
 * In local development the Vite dev-server proxy injects API_KEY into every
 * /api request coming from the SPA (see vite.config.ts). The production
 * container has no such proxy: the same Express server serves both the SPA and
 * the API, so browser calls arrive with no Authorization header and would all
 * 401 — breaking credential issuance, settlements, ASP and RWA flows.
 *
 * Treat a request as first-party when the browser itself labels it
 * same-origin (`Sec-Fetch-Site` is a forbidden header page JS cannot set) or
 * when Origin/Referer resolves to this server's own host. This only grants the
 * same access the SPA already has through the dev proxy — admin and regulator
 * routes are untouched and still require their own keys.
 */
function isFirstPartyBrowserRequest(req: Request): boolean {
  const secFetchSite = req.headers["sec-fetch-site"];
  if (typeof secFetchSite === "string" && secFetchSite === "same-origin") return true;

  const host = req.get("host");
  if (!host) return false;

  for (const raw of [req.headers.origin, req.headers.referer]) {
    if (typeof raw !== "string" || raw.length === 0) continue;
    try {
      if (new URL(raw).host === host) return true;
    } catch {
      // malformed Origin/Referer — ignore and fall through
    }
  }
  return false;
}

export function requireApiKey(req: Request, res: Response, next: NextFunction): void {
  const apiKey = process.env.API_KEY;
  if (!apiKey) {
    if (process.env.NODE_ENV === "production") {
      res.status(503).json({ error: "API access unavailable — API_KEY not configured" });
      return;
    }
    next();
    return;
  }
  const provided = extractBearer(req);
  // Same-origin SPA calls carry no key in a single-container deployment; let
  // them through the same way the dev proxy does. An explicitly supplied but
  // wrong key is still rejected.
  if (!provided && isFirstPartyBrowserRequest(req)) {
    next();
    return;
  }
  if (!provided || provided !== apiKey) {
    auditLog("api_auth_failure", { ip: req.ip, path: req.path });
    res.status(401).json({ error: "Unauthorized — valid API key required (Authorization: Bearer <key>)" });
    return;
  }
  next();
}

export function requireAdminKey(req: Request, res: Response, next: NextFunction): void {
  const adminKey = process.env.ADMIN_API_KEY;
  if (!adminKey) {
    const devBypass = process.env.NODE_ENV !== "production" && process.env.ALLOW_DEV_AUTH_BYPASS === "true";
    if (!devBypass) {
      res.status(503).json({ error: "Admin operations unavailable — ADMIN_API_KEY not configured (set ALLOW_DEV_AUTH_BYPASS=true for demo mode)" });
      return;
    }
    auditLog("admin_dev_bypass", { ip: req.ip, path: req.path });
    next();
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

/**
 * Raw key check — used ONLY for POST /api/regulator/login.
 * All other regulator routes must use requireRegulatorSession.
 */
export function requireRegulatorKey(req: Request, res: Response, next: NextFunction): void {
  const regulatorKey = process.env.REGULATOR_API_KEY;
  if (!regulatorKey) {
    const devBypass = process.env.NODE_ENV !== "production" && process.env.ALLOW_DEV_AUTH_BYPASS === "true";
    if (!devBypass) {
      res.status(503).json({ error: "Regulator access unavailable — REGULATOR_API_KEY not configured (set ALLOW_DEV_AUTH_BYPASS=true for demo mode)" });
      return;
    }
    // Dev mode: skip key check, always audit-log the bypass
    auditLog("regulator_dev_bypass", { ip: req.ip, path: req.path });
    next();
    return;
  }
  const provided = extractBearer(req);
  if (!provided || provided !== regulatorKey) {
    auditLog("regulator_auth_failure", { ip: req.ip, path: req.path });
    res.status(401).json({ error: "Unauthorized — regulator key required" });
    return;
  }
  next();
}

/**
 * Session-token check — required for all regulator routes except login.
 * Validates the HMAC-signed session token, checks expiry, checks revocation,
 * then attaches the decoded payload to req.regulatorSession for downstream
 * use (jurisdiction scoping, audit trail identity).
 */
export function requireRegulatorSession(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearer(req);
  if (!token) {
    res.status(401).json({ error: "Regulator session required — POST /api/regulator/login first" });
    return;
  }
  const session = validateSessionToken(token);
  if (!session) {
    auditLog("regulator_session_invalid", { ip: req.ip, path: req.path });
    res.status(401).json({ error: "Invalid or expired session — please log in again" });
    return;
  }
  req.regulatorSession = session;
  auditLog("regulator_access", {
    ip: req.ip,
    path: req.path,
    method: req.method,
    sub: session.sub,
    jurisdictions: session.jurisdictions,
  });
  next();
}
