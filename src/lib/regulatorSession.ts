// ============================================================================
// Covenant — Regulator Session Client
// ============================================================================
// Manages the regulator's short-lived session token in sessionStorage.
// sessionStorage is cleared when the tab closes — credentials never persist
// across browser sessions. The raw API key is never stored; only the token.
// ============================================================================

const SESSION_KEY = "covenant_regulator_session";

export interface RegulatorSession {
  token: string;
  regulatorId: string;
  jurisdictions: string[];
  exp: number;
  expiresAt: string;
}

export function saveSession(session: RegulatorSession): void {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function getSession(): RegulatorSession | null {
  const raw = sessionStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as RegulatorSession;
    if (Math.floor(Date.now() / 1000) >= s.exp) {
      clearSession();
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

export function clearSession(): void {
  sessionStorage.removeItem(SESSION_KEY);
}

export function isAuthenticated(): boolean {
  return getSession() !== null;
}

export function secondsRemaining(session: RegulatorSession): number {
  return Math.max(0, session.exp - Math.floor(Date.now() / 1000));
}

// ── API calls ─────────────────────────────────────────────────────────────────

export async function regulatorLogin(
  key: string,
  jurisdictions: string[],
  regulatorId?: string,
): Promise<RegulatorSession> {
  const res = await fetch("/api/regulator/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ jurisdictions, regulatorId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error ?? "Login failed");
  const session: RegulatorSession = {
    token: data.token,
    regulatorId: data.regulatorId,
    jurisdictions: data.jurisdictions,
    exp: data.exp,
    expiresAt: data.expiresAt,
  };
  saveSession(session);
  return session;
}

export async function regulatorLogout(token: string): Promise<void> {
  await fetch("/api/regulator/logout", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => {});
  clearSession();
}

export interface AuditLogEntry {
  seq: number;
  ts: string;
  event: string;
  data: Record<string, unknown>;
  pid: number;
  prev: string;
  hmac: string;
}

export interface AuditLogResponse {
  entries: AuditLogEntry[];
  chainHead: { seq: number; hmac: string };
  regulatorId: string;
  jurisdictions: string[];
  returnedCount: number;
  sessionExp: number;
}

export async function fetchAuditLog(
  token: string,
  opts?: { limit?: number; event?: string },
): Promise<AuditLogResponse> {
  const params = new URLSearchParams();
  if (opts?.limit) params.set("limit", String(opts.limit));
  if (opts?.event) params.set("event", opts.event);
  const qs = params.size ? `?${params}` : "";
  const res = await fetch(`/api/regulator/audit-log${qs}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error ?? "Failed to fetch audit log");
  return data as AuditLogResponse;
}

export interface ChainVerifyResult {
  valid: boolean;
  brokenAt?: number;
  totalEntries: number;
  chainHead: { seq: number; hmac: string };
  verifiedAt: string;
}

export async function verifyAuditChain(token: string): Promise<ChainVerifyResult> {
  const res = await fetch("/api/regulator/verify-chain", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error ?? "Chain verification failed");
  return data as ChainVerifyResult;
}
