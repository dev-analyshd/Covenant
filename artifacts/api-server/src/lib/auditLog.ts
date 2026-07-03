// ============================================================================
// Covenant — Tamper-Evident HMAC-Chained Audit Log
// ============================================================================
// Each entry carries:
//   seq  — monotonically increasing sequence number
//   prev — hex HMAC of the immediately preceding entry (genesis = 64 zeros)
//   hmac — HMAC-SHA256(seq|ts|event|data|prev, AUDIT_HMAC_SECRET)
//
// The chain makes post-hoc modification detectable: altering any entry
// invalidates that entry's HMAC and every entry that follows it.
//
// Secret: AUDIT_HMAC_SECRET env var (falls back to REGULATOR_API_KEY::audit)
// Storage: NDJSON file at AUDIT_LOG_PATH; each line is one AuditEntry.
// ============================================================================

import fs from "fs";
import path from "path";
import { createHmac } from "crypto";
import { logger } from "./logger.js";

const LOG_PATH = process.env.AUDIT_LOG_PATH ?? path.join(process.cwd(), "data", "audit.log");

try {
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
} catch {}

function getAuditSecret(): string {
  const base = process.env.AUDIT_HMAC_SECRET ?? process.env.REGULATOR_API_KEY;
  return base ? base + "::audit-chain-v1" : "insecure-dev-only-audit-secret";
}

export interface AuditEntry {
  seq: number;
  ts: string;
  event: string;
  data: Record<string, unknown>;
  pid: number;
  prev: string;
  hmac: string;
}

const GENESIS_PREV = "0".repeat(64);

// ── Load chain head from last persisted entry ────────────────────────────────
let chainSeq = 0;
let chainHead = GENESIS_PREV;

(function loadChainHead() {
  try {
    if (!fs.existsSync(LOG_PATH)) return;
    const content = fs.readFileSync(LOG_PATH, "utf8").trim();
    if (!content) return;
    const lines = content.split("\n").filter(Boolean);
    const last = lines[lines.length - 1];
    const entry: AuditEntry = JSON.parse(last);
    if (typeof entry.seq === "number" && typeof entry.hmac === "string") {
      chainSeq = entry.seq;
      chainHead = entry.hmac;
    }
  } catch {
    // Non-fatal — starts fresh chain
  }
})();

function computeHmac(
  seq: number,
  ts: string,
  event: string,
  data: Record<string, unknown>,
  prev: string,
): string {
  const msg = `${seq}|${ts}|${event}|${JSON.stringify(data)}|${prev}`;
  return createHmac("sha256", getAuditSecret()).update(msg).digest("hex");
}

export function auditLog(event: string, data: Record<string, unknown> = {}): void {
  chainSeq += 1;
  const ts = new Date().toISOString();
  const prev = chainHead;
  const hmac = computeHmac(chainSeq, ts, event, data, prev);

  const entry: AuditEntry = {
    seq: chainSeq,
    ts,
    event,
    data,
    pid: process.pid,
    prev,
    hmac,
  };

  chainHead = hmac;

  try {
    fs.appendFileSync(LOG_PATH, JSON.stringify(entry) + "\n", "utf8");
  } catch (err) {
    logger.error({ err, event }, "Audit log write failed");
  }

  logger.info({ audit: true, event, seq: entry.seq, ...data }, `AUDIT: ${event}`);
}

export function getChainHead(): { seq: number; hmac: string } {
  return { seq: chainSeq, hmac: chainHead };
}

export function readAuditLog(opts?: {
  limit?: number;
  jurisdictions?: string[];
}): AuditEntry[] {
  try {
    if (!fs.existsSync(LOG_PATH)) return [];
    const content = fs.readFileSync(LOG_PATH, "utf8").trim();
    if (!content) return [];
    let entries: AuditEntry[] = content
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as AuditEntry);

    if (opts?.jurisdictions?.length) {
      const scope = opts.jurisdictions;
      const isFatf = scope.includes("FATF");
      entries = entries.filter((e) => {
        const j = e.data?.jurisdiction as string | undefined;
        if (!j) return true; // system events visible to all
        return isFatf || scope.includes(j);
      });
    }

    if (opts?.limit && opts.limit > 0) {
      entries = entries.slice(-opts.limit);
    }

    return entries;
  } catch {
    return [];
  }
}

export function verifyChain(): { valid: boolean; brokenAt?: number; totalEntries: number } {
  try {
    if (!fs.existsSync(LOG_PATH)) return { valid: true, totalEntries: 0 };
    const content = fs.readFileSync(LOG_PATH, "utf8").trim();
    if (!content) return { valid: true, totalEntries: 0 };

    const entries: AuditEntry[] = content
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));

    let prev = GENESIS_PREV;

    for (const entry of entries) {
      if (entry.prev !== prev) {
        return { valid: false, brokenAt: entry.seq, totalEntries: entries.length };
      }
      const expected = computeHmac(entry.seq, entry.ts, entry.event, entry.data, entry.prev);
      if (expected !== entry.hmac) {
        return { valid: false, brokenAt: entry.seq, totalEntries: entries.length };
      }
      prev = entry.hmac;
    }

    return { valid: true, totalEntries: entries.length };
  } catch {
    return { valid: false, totalEntries: 0 };
  }
}
