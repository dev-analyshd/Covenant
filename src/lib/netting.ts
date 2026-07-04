// Behavioral Netting Pool — client for /api/netting/*.
// See artifacts/api-server/src/routes/netting.ts and docs/COVENANT_NEXUS.md
// for the concept and its stated limitations.

const API_BASE = import.meta.env.BASE_URL + "api";

export interface NettingIntentResult {
  success: boolean;
  status: "MATCHED" | "OPEN";
  intentId: string;
  matchId?: string;
  settlementHash?: string;
  matchedAmountBand?: string;
  estimatedBridgeFeeAvoidedUsd?: number;
  amountBand?: string;
  poolPosition?: number;
  note: string;
  limitation?: string;
  error?: string;
}

export async function submitNettingIntent(params: {
  fromAsset: string;
  toAsset: string;
  usdAmount: number;
  nullifier: string;
  complianceTier: number;
}): Promise<NettingIntentResult> {
  const resp = await fetch(`${API_BASE}/netting/intent`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error ?? "Netting pool request failed");
  return data;
}

export interface NettingStats {
  totalIntents: number;
  openIntents: number;
  matchedPairs: number;
  estimatedTotalBridgeFeeAvoidedUsd: number;
  matchToleranceApplied: number;
  disclosure: string;
}

export async function fetchNettingStats(): Promise<NettingStats> {
  const resp = await fetch(`${API_BASE}/netting/stats`);
  if (!resp.ok) throw new Error("Failed to fetch netting stats");
  return resp.json();
}
