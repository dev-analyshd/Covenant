// ============================================================================
// Covenant — Structured Audit Log
// ============================================================================
// Append-only structured audit trail for sensitive admin and regulator actions.
// Persisted to AUDIT_LOG_PATH (default: ./data/audit.log).
//
// Events logged:
//   issuer_root_update  — PUT /api/issuer-root
//   regulator_access    — any regulator endpoint access
//   sar_export          — POST /api/export/sar
//   str_export          — POST /api/export/str
//   asp_audit_access    — GET /api/asp/audit
//   admin_auth_failure  — failed admin auth attempt
//   regulator_auth_failure — failed regulator auth attempt
// ============================================================================

import fs from "fs";
import path from "path";
import { logger } from "./logger.js";

const LOG_PATH = process.env.AUDIT_LOG_PATH ?? path.join(process.cwd(), "data", "audit.log");

// Ensure the data directory exists
try {
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
} catch {
  // ignore
}

export interface AuditEntry {
  ts: string;
  event: string;
  data: Record<string, unknown>;
  pid: number;
}

/**
 * Append one entry to the audit log. Thread-safe via synchronous append.
 * In production, ship this to a SIEM or immutable log store.
 */
export function auditLog(event: string, data: Record<string, unknown> = {}): void {
  const entry: AuditEntry = {
    ts: new Date().toISOString(),
    event,
    data,
    pid: process.pid,
  };

  // Write to structured log file (one JSON object per line — NDJSON)
  try {
    fs.appendFileSync(LOG_PATH, JSON.stringify(entry) + "\n", "utf8");
  } catch (err) {
    // Non-fatal: log to stderr if file write fails
    logger.error({ err, event }, "Audit log write failed");
  }

  // Also emit to pino logger so it appears in standard log stream
  logger.info({ audit: true, event, ...data }, `AUDIT: ${event}`);
}
