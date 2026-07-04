// RWA reserve-coherence registry + Cross-Reality Settlement Certificates.
// Client for /api/rwa/*. See artifacts/api-server/src/routes/rwa.ts and
// docs/COVENANT_CONTINUUM.md for the concept and its stated limitations.

const API_BASE = import.meta.env.BASE_URL + "api";

export type SettlementMode = "onchain-native" | "hybrid" | "traditional-reference";

export interface RWAInstrumentSummary {
  id: string;
  instrumentType: string;
  faceValueBand: string;
  reserveRatioBand: string;
  coherent: boolean;
  jurisdiction: string;
  settlementMode: SettlementMode;
  status: "ACTIVE" | "DORMANT";
  complianceTier: number;
  registeredAt: string;
  lastAttestedAt: string;
  attestationCount: number;
  attestorName?: string;
  instrumentNullifier?: string;
}

export interface RegisterRWAResult {
  success: boolean;
  instrumentId: string;
  faceValueBand: string;
  reserveRatioBand: string;
  coherent: boolean;
  reserveCommitment: string;
  settlementMode: SettlementMode;
  status: string;
  attestationValidityDays: number;
  zkVerified?: boolean;
  instrumentNullifier?: string;
  note: string;
  limitation: string;
  error?: string;
}

export interface RwaAttestor {
  name: string;
  pubkeyHex: string;
  jurisdiction: string;
  status: string;
}

export async function fetchRwaAttestors(): Promise<{ attestors: RwaAttestor[]; note: string }> {
  const resp = await fetch(`${API_BASE}/rwa/attestors`);
  if (!resp.ok) throw new Error("Failed to fetch attestor registry");
  return resp.json();
}

export async function registerRwaInstrument(params: {
  instrumentType: string;
  issuerNullifier: string;
  complianceTier: number;
  faceValueUsd: number;
  reserveRatioBps: number;
  jurisdiction: string;
  attestorName?: string;
}): Promise<RegisterRWAResult> {
  const resp = await fetch(`${API_BASE}/rwa/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error ?? "RWA registration failed");
  return data;
}

export async function attestRwaInstrument(
  id: string,
  reserveRatioBps: number,
  opts?: { faceValueUsd?: number; attestorName?: string }
) {
  const resp = await fetch(`${API_BASE}/rwa/${id}/attest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reserveRatioBps, ...opts }),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error ?? "RWA attestation failed");
  return data;
}

export async function fetchRwaRegistry(): Promise<{ instruments: RWAInstrumentSummary[]; note: string }> {
  const resp = await fetch(`${API_BASE}/rwa/registry`);
  if (!resp.ok) throw new Error("Failed to fetch RWA registry");
  return resp.json();
}

export interface JurisdictionEntry { mode: SettlementMode; rationale: string }

export async function fetchJurisdictionMatrix(): Promise<{ matrix: Record<string, JurisdictionEntry>; disclosure: string }> {
  const resp = await fetch(`${API_BASE}/rwa/jurisdiction-matrix`);
  if (!resp.ok) throw new Error("Failed to fetch jurisdiction matrix");
  return resp.json();
}

export interface SettlementCertificate {
  id: string;
  settlementHash: string;
  instrumentId?: string;
  jurisdiction: string;
  settlementMode: SettlementMode;
  issuedAt: string;
  hmacSignature: string;
  legalText: string;
}

export async function issueSettlementCertificate(params: {
  settlementHash: string;
  jurisdiction: string;
  instrumentId?: string;
}): Promise<{ success: boolean; certificate: SettlementCertificate; verification: string; limitation: string }> {
  const resp = await fetch(`${API_BASE}/rwa/certificate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error ?? "Certificate issuance failed");
  return data;
}

export interface RwaStats {
  totalInstruments: number;
  activeInstruments: number;
  dormantInstruments: number;
  coherentInstruments: number;
  byType: Record<string, number>;
  bySettlementMode: Record<string, number>;
  totalCertificatesIssued: number;
  attestationValidityDays: number;
}

export async function fetchRwaStats(): Promise<RwaStats> {
  const resp = await fetch(`${API_BASE}/rwa/stats`);
  if (!resp.ok) throw new Error("Failed to fetch RWA stats");
  return resp.json();
}
