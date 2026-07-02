// ============================================================================
// Covenant — Persistent Credential Store
// ============================================================================
// AES-256-GCM encrypted credential store persisted to CREDENTIAL_STORE_PATH
// (default: ./data/credentials.json).  Survives server restarts.
//
// Design: map of credentialId → { encrypted, iv, tag }.  Written atomically
// (write-to-tmp + rename) to avoid partial-write corruption.
// ============================================================================

import fs from "fs";
import path from "path";
import { logger } from "./logger.js";

export interface StoredCredential {
  encrypted: string;
  iv: string;
  tag: string;
  storedAt: string;
}

const STORE_PATH = process.env.CREDENTIAL_STORE_PATH
  ?? path.join(process.cwd(), "data", "credentials.json");

// Ensure data directory exists
try {
  fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
} catch { /* ignore */ }

// ── Load from disk on startup ────────────────────────────────────────────────
let _store: Map<string, StoredCredential> = new Map();

function loadFromDisk(): void {
  try {
    if (!fs.existsSync(STORE_PATH)) return;
    const raw = fs.readFileSync(STORE_PATH, "utf8");
    const obj = JSON.parse(raw) as Record<string, StoredCredential>;
    _store = new Map(Object.entries(obj));
    logger.info({ count: _store.size, path: STORE_PATH }, "Credential store loaded from disk");
  } catch (err) {
    logger.warn({ err }, "Could not load credential store from disk — starting fresh");
    _store = new Map();
  }
}

loadFromDisk();

// ── Atomic write to disk ─────────────────────────────────────────────────────
function persistToDisk(): void {
  const obj: Record<string, StoredCredential> = {};
  for (const [k, v] of _store) obj[k] = v;
  const tmp = STORE_PATH + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
    fs.renameSync(tmp, STORE_PATH);
  } catch (err) {
    logger.error({ err }, "Credential store disk write failed");
    // Try to remove tmp file
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

// ── Public API ───────────────────────────────────────────────────────────────

export function storeCredential(id: string, credential: Omit<StoredCredential, "storedAt">): void {
  // Validate ID format: hex or alphanumeric, max 128 chars
  if (!/^[a-zA-Z0-9_\-]{1,128}$/.test(id)) {
    throw new Error("Invalid credential ID format");
  }
  _store.set(id, { ...credential, storedAt: new Date().toISOString() });
  persistToDisk();
}

export function getCredential(id: string): StoredCredential | undefined {
  return _store.get(id);
}

export function hasCredential(id: string): boolean {
  return _store.has(id);
}

export function deleteCredential(id: string): boolean {
  const deleted = _store.delete(id);
  if (deleted) persistToDisk();
  return deleted;
}

export function credentialCount(): number {
  return _store.size;
}
