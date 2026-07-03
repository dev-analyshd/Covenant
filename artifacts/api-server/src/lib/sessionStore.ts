// ============================================================================
// Covenant — Regulator Session Store
// ============================================================================
// Issues HMAC-SHA256–signed session tokens. Regulators authenticate once with
// their raw API key (POST /api/regulator/login) and receive a short-lived token
// encoding their identity and jurisdiction scope. All subsequent regulator
// requests carry this token instead of the raw key.
//
// Token format: base64url(JSON(payload)).<hex-HMAC-SHA256>
// Secret:       SESSION_SECRET env var (falls back to REGULATOR_API_KEY + salt)
// TTL:          480 minutes (8 hours) by default
// Revocation:   in-memory blocklist (cleared on restart — intentional)
// ============================================================================

import { createHmac, randomBytes } from "crypto";
import { logger } from "./logger.js";

export interface SessionPayload {
  jti: string;
  sub: string;
  jurisdictions: string[];
  iat: number;
  exp: number;
}

interface StoredSession {
  payload: SessionPayload;
  revoked: boolean;
}

const sessions = new Map<string, StoredSession>();

function getSecret(): string {
  const base = process.env.SESSION_SECRET ?? process.env.REGULATOR_API_KEY;
  if (!base) return "insecure-dev-only-covenant-session";
  return base + "::covenant-session-v1";
}

function b64url(s: string): string {
  return Buffer.from(s).toString("base64url");
}

function sign(data: string): string {
  return createHmac("sha256", getSecret()).update(data).digest("hex");
}

export function createSessionToken(
  regulatorId: string,
  jurisdictions: string[],
  ttlMinutes = 480,
): string {
  const jti = randomBytes(16).toString("hex");
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    jti,
    sub: regulatorId,
    jurisdictions,
    iat: now,
    exp: now + ttlMinutes * 60,
  };
  const encoded = b64url(JSON.stringify(payload));
  const token = `${encoded}.${sign(encoded)}`;
  sessions.set(jti, { payload, revoked: false });
  logger.info({ jti, sub: regulatorId, jurisdictions }, "Regulator session created");
  return token;
}

export function validateSessionToken(token: string): SessionPayload | null {
  const dot = token.lastIndexOf(".");
  if (dot === -1) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (sign(encoded) !== sig) return null;
  let payload: SessionPayload;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (Math.floor(Date.now() / 1000) > payload.exp) return null;
  const stored = sessions.get(payload.jti);
  if (!stored || stored.revoked) return null;
  return payload;
}

export function revokeSessionToken(token: string): boolean {
  const dot = token.lastIndexOf(".");
  if (dot === -1) return false;
  const encoded = token.slice(0, dot);
  let payload: SessionPayload;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  const stored = sessions.get(payload.jti);
  if (!stored) return false;
  stored.revoked = true;
  logger.info({ jti: payload.jti }, "Regulator session revoked");
  return true;
}

// Prune expired sessions every minute
setInterval(() => {
  const now = Math.floor(Date.now() / 1000);
  for (const [jti, s] of sessions) {
    if (s.payload.exp < now) sessions.delete(jti);
  }
}, 60_000);
