// ============================================================================
// Covenant — KYC Issuer Registry
// ============================================================================
// Maintains the canonical list of trusted KYC issuers, their Poseidon2 leaf
// hashes, and the resulting Merkle root. Persists to disk so the list
// survives restarts and can be updated by an admin without a redeploy.
//
// The Merkle root is what the on-chain CovenantRegistry stores as
// `trusted_issuer_root`. After any add/remove, an admin must call
// CovenantRegistry::update_issuer_root with the new root.
//
// Issuer leaf encoding (matches Noir circuit):
//   leaf = poseidon2([issuer_pubkey_bytes])
// Tree pairing uses poseidon2([left, right]) per level.
// ============================================================================

import fs from "fs";
import path from "path";
import { poseidon2 } from "./poseidon2.js";
import { logger } from "./logger.js";

// ── Disk persistence ─────────────────────────────────────────────────────────
const STORE_PATH = process.env.ISSUER_STORE_PATH
  ?? path.join(process.cwd(), "data", "issuers.json");

export interface IssuerEntry {
  name: string;
  pubkeyHex: string;     // 32-byte hex — canonical identifier for the circuit
  jurisdiction: string;  // "US", "EU", "GLOBAL", etc.
  status: "active" | "revoked" | "pending";
  addedAt: string;       // ISO timestamp
  revokedAt?: string;
  legalAgreementRef?: string; // e.g. "AGR-2026-001", external record
}

interface IssuerStore {
  issuers: IssuerEntry[];
  version: number;
  lastUpdated: string;
}

// ── Seeded defaults (these are the issuers both the browser and server agreed on) ──
const DEFAULT_ISSUERS: IssuerEntry[] = [
  {
    name: "Onfido",
    pubkeyHex: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a0",
    jurisdiction: "GLOBAL",
    status: "active",
    addedAt: "2026-01-01T00:00:00Z",
    legalAgreementRef: "AGR-ONFIDO-2026-001",
  },
  {
    name: "Jumio",
    pubkeyHex: "60303ae22b998861bce3b28f33eec1be758a213c86c93c076dbe9f558c11c752",
    jurisdiction: "GLOBAL",
    status: "active",
    addedAt: "2026-01-01T00:00:00Z",
    legalAgreementRef: "AGR-JUMIO-2026-001",
  },
  {
    name: "SumSub",
    pubkeyHex: "fd61a03af4f77d870fc21e05e7e80678095c92d808cf38b4fa4f58a2f6580802",
    jurisdiction: "GLOBAL",
    status: "active",
    addedAt: "2026-01-01T00:00:00Z",
    legalAgreementRef: "AGR-SUMSUB-2026-001",
  },
  {
    name: "Fractal ID",
    pubkeyHex: "a9993e364706816aba3e25717850c26c9cd0d89d7da46d69e7b7bcf7c82edafd",
    jurisdiction: "EU",
    status: "active",
    addedAt: "2026-01-01T00:00:00Z",
    legalAgreementRef: "AGR-FRACTAL-2026-001",
  },
  {
    name: "Veriff",
    pubkeyHex: "1ef7300d8961fb27252bc22c2c4803bc0a92ce2a9f0d9d12fc0c39e27cc4e01e",
    jurisdiction: "EU",
    status: "active",
    addedAt: "2026-01-01T00:00:00Z",
    legalAgreementRef: "AGR-VERIFF-2026-001",
  },
  {
    name: "Persona",
    pubkeyHex: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    jurisdiction: "US",
    status: "active",
    addedAt: "2026-01-01T00:00:00Z",
    legalAgreementRef: "AGR-PERSONA-2026-001",
  },
  {
    name: "Coinbase",
    pubkeyHex: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a0",
    jurisdiction: "US",
    status: "active",
    addedAt: "2026-01-01T00:00:00Z",
    legalAgreementRef: "AGR-COINBASE-2026-001",
  },
  {
    name: "Circle",
    pubkeyHex: "a9993e364706816aba3e25717850c26c9cd0d89d7da46d69e7b7bcf7c82edafd",
    jurisdiction: "US",
    status: "active",
    addedAt: "2026-01-01T00:00:00Z",
    legalAgreementRef: "AGR-CIRCLE-2026-001",
  },
];

let _store: IssuerStore = {
  issuers: DEFAULT_ISSUERS,
  version: 1,
  lastUpdated: new Date().toISOString(),
};

export function loadIssuerStore(): void {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, "utf-8");
      const parsed = JSON.parse(raw) as IssuerStore;
      _store = parsed;
      logger.info({ count: _store.issuers.length, path: STORE_PATH }, "Issuer registry loaded from disk");
    } else {
      persistIssuerStore();
      logger.info({ count: _store.issuers.length, path: STORE_PATH }, "Issuer registry seeded with defaults");
    }
  } catch (err: any) {
    logger.warn({ err: err.message }, "Failed to load issuer registry; using defaults");
  }
}

export function persistIssuerStore(): void {
  try {
    fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
    fs.writeFileSync(STORE_PATH, JSON.stringify(_store, null, 2));
  } catch (err: any) {
    logger.error({ err: err.message }, "Failed to persist issuer registry");
  }
}

// ── Merkle tree (Poseidon2) ───────────────────────────────────────────────────

function issuerLeaf(issuer: IssuerEntry): Buffer {
  return poseidon2([Buffer.from(issuer.pubkeyHex, "hex")]);
}

function merkleRoot(leaves: Buffer[]): Buffer {
  if (leaves.length === 0) return Buffer.alloc(32);
  if (leaves.length === 1) return leaves[0];
  const next: Buffer[] = [];
  for (let i = 0; i < leaves.length; i += 2) {
    const l = leaves[i];
    const r = i + 1 < leaves.length ? leaves[i + 1] : l;
    next.push(poseidon2([l, r]));
  }
  return merkleRoot(next);
}

function merkleProof(leaves: Buffer[], idx: number): { path: Buffer[]; indices: number[] } {
  const path: Buffer[] = [];
  const indices: number[] = [];
  let cur = [...leaves];
  let ci = idx;
  while (cur.length > 1) {
    const sib = ci % 2 === 0 ? ci + 1 : ci - 1;
    path.push(cur[sib] ?? cur[ci]);
    indices.push(ci % 2);
    const next: Buffer[] = [];
    for (let i = 0; i < cur.length; i += 2) {
      next.push(poseidon2([cur[i], i + 1 < cur.length ? cur[i + 1] : cur[i]]));
    }
    cur = next;
    ci = Math.floor(ci / 2);
  }
  return { path, indices };
}

// ── Public API ───────────────────────────────────────────────────────────────

export function getActiveIssuers(): IssuerEntry[] {
  return _store.issuers.filter(i => i.status === "active");
}

export function getAllIssuers(): IssuerEntry[] {
  return [..._store.issuers];
}

export function getIssuer(name: string): IssuerEntry | undefined {
  return _store.issuers.find(i => i.name.toLowerCase() === name.toLowerCase());
}

export function computeIssuerRoot(): { root: string; version: number; issuerCount: number; updatedAt: string } {
  const active = getActiveIssuers();
  const leaves = active.map(issuerLeaf);
  const root = merkleRoot(leaves);
  return {
    root: root.toString("hex"),
    version: _store.version,
    issuerCount: active.length,
    updatedAt: _store.lastUpdated,
  };
}

export function getIssuerProof(name: string): {
  found: boolean;
  issuer?: IssuerEntry;
  leaf?: string;
  merkleRoot?: string;
  path?: string[];
  indices?: number[];
  index?: number;
} {
  const active = getActiveIssuers();
  const idx = active.findIndex(i => i.name.toLowerCase() === name.toLowerCase());
  if (idx === -1) return { found: false };
  const issuer = active[idx];
  const leaves = active.map(issuerLeaf);
  const leaf = issuerLeaf(issuer);
  const root = merkleRoot(leaves);
  const { path, indices } = merkleProof(leaves, idx);
  return {
    found: true,
    issuer,
    leaf: leaf.toString("hex"),
    merkleRoot: root.toString("hex"),
    path: path.map(b => b.toString("hex")),
    indices,
    index: idx,
  };
}

export function addIssuer(entry: Omit<IssuerEntry, "addedAt">): IssuerEntry {
  const existing = _store.issuers.find(i => i.name.toLowerCase() === entry.name.toLowerCase());
  if (existing) throw new Error(`Issuer "${entry.name}" already exists`);
  const newEntry: IssuerEntry = { ...entry, addedAt: new Date().toISOString() };
  _store.issuers.push(newEntry);
  _store.version += 1;
  _store.lastUpdated = new Date().toISOString();
  persistIssuerStore();
  return newEntry;
}

export function updateIssuer(name: string, patch: Partial<Pick<IssuerEntry, "jurisdiction" | "status" | "legalAgreementRef">>): IssuerEntry {
  const idx = _store.issuers.findIndex(i => i.name.toLowerCase() === name.toLowerCase());
  if (idx === -1) throw new Error(`Issuer "${name}" not found`);
  if (patch.status === "revoked" && !_store.issuers[idx].revokedAt) {
    patch = { ...patch, revokedAt: new Date().toISOString() } as any;
    (_store.issuers[idx] as any).revokedAt = new Date().toISOString();
  }
  Object.assign(_store.issuers[idx], patch);
  _store.version += 1;
  _store.lastUpdated = new Date().toISOString();
  persistIssuerStore();
  return _store.issuers[idx];
}

export function removeIssuer(name: string): void {
  const before = _store.issuers.length;
  _store.issuers = _store.issuers.filter(i => i.name.toLowerCase() !== name.toLowerCase());
  if (_store.issuers.length === before) throw new Error(`Issuer "${name}" not found`);
  _store.version += 1;
  _store.lastUpdated = new Date().toISOString();
  persistIssuerStore();
}

export function getIssuerPubkeyMap(): Record<string, Buffer> {
  const map: Record<string, Buffer> = {};
  for (const issuer of getActiveIssuers()) {
    map[issuer.name] = Buffer.from(issuer.pubkeyHex, "hex");
  }
  return map;
}
