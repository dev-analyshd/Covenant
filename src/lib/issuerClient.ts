// ============================================================================
// Covenant — KYC Issuer Registry Client
// ============================================================================
// Typed wrappers for the issuer registry API endpoints.
// ============================================================================

const API_BASE = import.meta.env.BASE_URL + "api";

export interface IssuerEntry {
  name: string;
  pubkeyHex: string;
  jurisdiction: string;
  status: "active" | "revoked" | "pending";
  addedAt: string;
  revokedAt?: string;
  legalAgreementRef?: string;
}

export interface IssuerRootInfo {
  root: string;
  version: number;
  issuerCount: number;
  updatedAt: string;
}

export interface IssuerListResponse {
  issuers: IssuerEntry[];
  activeCount: number;
  totalCount: number;
  merkleRoot: string;
  version: number;
  updatedAt: string;
}

export interface IssuerProof {
  found: boolean;
  issuer?: IssuerEntry;
  leaf?: string;
  merkleRoot?: string;
  path?: string[];
  indices?: number[];
  index?: number;
}

export async function fetchIssuers(): Promise<IssuerListResponse> {
  const resp = await fetch(`${API_BASE}/issuers`);
  if (!resp.ok) throw new Error("Failed to fetch issuer list");
  return resp.json();
}

export async function fetchIssuerRoot(): Promise<IssuerRootInfo> {
  const resp = await fetch(`${API_BASE}/issuers/root`);
  if (!resp.ok) throw new Error("Failed to fetch issuer root");
  return resp.json();
}

export async function fetchIssuerProof(name: string): Promise<IssuerProof> {
  const resp = await fetch(`${API_BASE}/issuers/${encodeURIComponent(name)}/proof`);
  if (!resp.ok) throw new Error(`Failed to fetch proof for issuer "${name}"`);
  return resp.json();
}

export async function addIssuer(
  entry: Pick<IssuerEntry, "name" | "pubkeyHex" | "jurisdiction"> & { legalAgreementRef?: string },
  adminKey: string
): Promise<{ issuer: IssuerEntry; newMerkleRoot: string; newVersion: number }> {
  const resp = await fetch(`${API_BASE}/issuers`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${adminKey}`,
    },
    body: JSON.stringify(entry),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error((err as any).error || `Add issuer failed: ${resp.status}`);
  }
  return resp.json();
}

export async function updateIssuer(
  name: string,
  patch: Partial<Pick<IssuerEntry, "jurisdiction" | "status" | "legalAgreementRef">>,
  adminKey: string
): Promise<{ issuer: IssuerEntry; newMerkleRoot: string; newVersion: number }> {
  const resp = await fetch(`${API_BASE}/issuers/${encodeURIComponent(name)}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${adminKey}`,
    },
    body: JSON.stringify(patch),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error((err as any).error || `Update issuer failed: ${resp.status}`);
  }
  return resp.json();
}

export async function removeIssuer(
  name: string,
  adminKey: string
): Promise<{ removed: string; newMerkleRoot: string; newVersion: number }> {
  const resp = await fetch(`${API_BASE}/issuers/${encodeURIComponent(name)}`, {
    method: "DELETE",
    headers: { "Authorization": `Bearer ${adminKey}` },
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error((err as any).error || `Remove issuer failed: ${resp.status}`);
  }
  return resp.json();
}
