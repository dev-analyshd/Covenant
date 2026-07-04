// ============================================================================
// Covenant — Trusted RWA Custodian/Auditor Attestor Registry
// ============================================================================
// Mirrors issuerRegistry.ts exactly, but for the trusted custodians/auditors
// who are allowed to attest to an RWA-backed instrument's reserve balance.
// The Merkle root here is what `rwa_reserve_coherence.nr`'s
// `trusted_attestor_root` public input must match — same trust-anchoring
// role the KYC issuer tree plays for `compliance_credential`.
//
// Attestor leaf encoding (matches Noir circuit):
//   attestation_leaf = poseidon2([attestation_hash, issuer_secret])
// This registry stores the attestor's own identity leaf:
//   attestor_leaf = poseidon2([attestor_pubkey_bytes])
// used to build the trusted-attestor root the same way issuerRegistry.ts
// builds the trusted-issuer root — a real custodian integration would sign
// attestation documents with a key rooted in this registry.
// ============================================================================

import fs from "fs";
import path from "path";
import { poseidon2 } from "./poseidon2.js";
import { logger } from "./logger.js";

const STORE_PATH = process.env.ATTESTOR_STORE_PATH
  ?? path.join(process.cwd(), "data", "attestors.json");

export interface AttestorEntry {
  name: string;
  pubkeyHex: string;
  jurisdiction: string;
  status: "active" | "revoked" | "pending";
  addedAt: string;
  revokedAt?: string;
  legalAgreementRef?: string;
}

interface AttestorStore {
  attestors: AttestorEntry[];
  version: number;
  lastUpdated: string;
}

const DEFAULT_ATTESTORS: AttestorEntry[] = [
  {
    name: "BNY Mellon Custody",
    pubkeyHex: "b1a2c3d4e5f60718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f708",
    jurisdiction: "US",
    status: "active",
    addedAt: "2026-01-01T00:00:00Z",
    legalAgreementRef: "AGR-BNYM-2026-001",
  },
  {
    name: "State Street Reserve Audit",
    pubkeyHex: "c2b3d4e5f60718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f7081b",
    jurisdiction: "US",
    status: "active",
    addedAt: "2026-01-01T00:00:00Z",
    legalAgreementRef: "AGR-STST-2026-001",
  },
  {
    name: "Deloitte Reserve Attestation",
    pubkeyHex: "d3c4e5f60718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f7081b2c",
    jurisdiction: "GLOBAL",
    status: "active",
    addedAt: "2026-01-01T00:00:00Z",
    legalAgreementRef: "AGR-DELOITTE-2026-001",
  },
  {
    name: "SGX Trustee Services",
    pubkeyHex: "e4d5f60718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f7081b2c3d",
    jurisdiction: "SG",
    status: "active",
    addedAt: "2026-01-01T00:00:00Z",
    legalAgreementRef: "AGR-SGX-2026-001",
  },
];

let _store: AttestorStore = {
  attestors: DEFAULT_ATTESTORS,
  version: 1,
  lastUpdated: new Date().toISOString(),
};

export function loadAttestorStore(): void {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, "utf-8");
      _store = JSON.parse(raw) as AttestorStore;
      logger.info({ count: _store.attestors.length, path: STORE_PATH }, "Attestor registry loaded from disk");
    } else {
      persistAttestorStore();
      logger.info({ count: _store.attestors.length, path: STORE_PATH }, "Attestor registry seeded with defaults");
    }
  } catch (err: any) {
    logger.warn({ err: err.message }, "Failed to load attestor registry; using defaults");
  }
}

export function persistAttestorStore(): void {
  try {
    fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
    fs.writeFileSync(STORE_PATH, JSON.stringify(_store, null, 2));
  } catch (err: any) {
    logger.error({ err: err.message }, "Failed to persist attestor registry");
  }
}

function attestorLeaf(attestor: AttestorEntry): Buffer {
  return poseidon2([Buffer.from(attestor.pubkeyHex, "hex")]);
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

export function getActiveAttestors(): AttestorEntry[] {
  return _store.attestors.filter(a => a.status === "active");
}

export function getAllAttestors(): AttestorEntry[] {
  return [..._store.attestors];
}

export function getAttestor(name: string): AttestorEntry | undefined {
  return _store.attestors.find(a => a.name.toLowerCase() === name.toLowerCase());
}

export function computeAttestorRoot(): { root: string; version: number; attestorCount: number; updatedAt: string } {
  const active = getActiveAttestors();
  const leaves = active.map(attestorLeaf);
  const root = merkleRoot(leaves);
  return {
    root: root.toString("hex"),
    version: _store.version,
    attestorCount: active.length,
    updatedAt: _store.lastUpdated,
  };
}

export function getAttestorProof(name: string): {
  found: boolean;
  attestor?: AttestorEntry;
  leaf?: string;
  merkleRoot?: string;
  path?: string[];
  indices?: number[];
  index?: number;
} {
  const active = getActiveAttestors();
  const idx = active.findIndex(a => a.name.toLowerCase() === name.toLowerCase());
  if (idx === -1) return { found: false };
  const attestor = active[idx];
  const leaves = active.map(attestorLeaf);
  const leaf = attestorLeaf(attestor);
  const root = merkleRoot(leaves);
  const { path, indices } = merkleProof(leaves, idx);
  return {
    found: true,
    attestor,
    leaf: leaf.toString("hex"),
    merkleRoot: root.toString("hex"),
    path: path.map(b => b.toString("hex")),
    indices,
    index: idx,
  };
}

export function addAttestor(entry: Omit<AttestorEntry, "addedAt">): AttestorEntry {
  const existing = _store.attestors.find(a => a.name.toLowerCase() === entry.name.toLowerCase());
  if (existing) throw new Error(`Attestor "${entry.name}" already exists`);
  const newEntry: AttestorEntry = { ...entry, addedAt: new Date().toISOString() };
  _store.attestors.push(newEntry);
  _store.version += 1;
  _store.lastUpdated = new Date().toISOString();
  persistAttestorStore();
  return newEntry;
}

export function updateAttestor(name: string, patch: Partial<Pick<AttestorEntry, "jurisdiction" | "status" | "legalAgreementRef">>): AttestorEntry {
  const idx = _store.attestors.findIndex(a => a.name.toLowerCase() === name.toLowerCase());
  if (idx === -1) throw new Error(`Attestor "${name}" not found`);
  if (patch.status === "revoked" && !_store.attestors[idx].revokedAt) {
    (_store.attestors[idx] as any).revokedAt = new Date().toISOString();
  }
  Object.assign(_store.attestors[idx], patch);
  _store.version += 1;
  _store.lastUpdated = new Date().toISOString();
  persistAttestorStore();
  return _store.attestors[idx];
}

export function removeAttestor(name: string): void {
  const before = _store.attestors.length;
  _store.attestors = _store.attestors.filter(a => a.name.toLowerCase() !== name.toLowerCase());
  if (_store.attestors.length === before) throw new Error(`Attestor "${name}" not found`);
  _store.version += 1;
  _store.lastUpdated = new Date().toISOString();
  persistAttestorStore();
}

loadAttestorStore();
