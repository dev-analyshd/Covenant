import { useState, useEffect } from "react";
import { Landmark, ShieldCheck, ShieldAlert, FileSignature, Loader2, RefreshCcw } from "lucide-react";
import { toast } from "sonner";
import { useCovenantStore } from "../lib/store";
import {
  registerRwaInstrument,
  attestRwaInstrument,
  fetchRwaRegistry,
  fetchJurisdictionMatrix,
  issueSettlementCertificate,
  fetchRwaStats,
  fetchRwaAttestors,
  RWAInstrumentSummary,
  JurisdictionEntry,
  SettlementCertificate,
  RwaStats,
  RwaAttestor,
} from "../lib/rwa";

const INSTRUMENT_TYPES = [
  { value: "invoice", label: "Invoice / Receivable" },
  { value: "warehouse_receipt", label: "Warehouse Receipt" },
  { value: "tbill_basket", label: "T-Bill Basket" },
  { value: "trade_finance", label: "Trade Finance Note" },
  { value: "real_estate", label: "Real Estate" },
];

export default function RWA() {
  const { credentials, settlements } = useCovenantStore();
  const activeTier = credentials[0]?.tier ?? 0;

  const [instruments, setInstruments] = useState<RWAInstrumentSummary[]>([]);
  const [matrix, setMatrix] = useState<Record<string, JurisdictionEntry>>({});
  const [stats, setStats] = useState<RwaStats | null>(null);
  const [attestors, setAttestors] = useState<RwaAttestor[]>([]);
  const [loading, setLoading] = useState(false);

  const [instrumentType, setInstrumentType] = useState("invoice");
  const [faceValueUsd, setFaceValueUsd] = useState("250000");
  const [reserveRatioPct, setReserveRatioPct] = useState("115");
  const [jurisdiction, setJurisdiction] = useState("US");
  const [attestorName, setAttestorName] = useState("");
  const [registering, setRegistering] = useState(false);

  const [certSettlementHash, setCertSettlementHash] = useState("");
  const [certJurisdiction, setCertJurisdiction] = useState("US");
  const [certificate, setCertificate] = useState<SettlementCertificate | null>(null);
  const [issuingCert, setIssuingCert] = useState(false);

  async function refresh() {
    setLoading(true);
    try {
      const [reg, mat, st, att] = await Promise.all([
        fetchRwaRegistry(),
        fetchJurisdictionMatrix(),
        fetchRwaStats(),
        fetchRwaAttestors(),
      ]);
      setInstruments(reg.instruments);
      setMatrix(mat.matrix);
      setStats(st);
      setAttestors(att.attestors);
    } catch (err: any) {
      toast.error(err.message ?? "Failed to load RWA data");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { refresh(); }, []);

  async function handleRegister() {
    if (!credentials[0]?.nullifier) {
      toast.error("Issue a ZK compliance credential first (Credentials page)");
      return;
    }
    setRegistering(true);
    try {
      const result = await registerRwaInstrument({
        instrumentType,
        issuerNullifier: credentials[0].nullifier,
        complianceTier: activeTier,
        faceValueUsd: Number(faceValueUsd),
        reserveRatioBps: Math.round(Number(reserveRatioPct) * 100),
        jurisdiction,
        attestorName: attestorName || undefined,
      });
      toast.success(
        result.zkVerified
          ? `Instrument ${result.instrumentId} registered — ZK-verified (${result.reserveRatioBand})`
          : `Instrument ${result.instrumentId} registered — ${result.reserveRatioBand}`
      );
      await refresh();
    } catch (err: any) {
      toast.error(err.message ?? "Registration failed");
    } finally {
      setRegistering(false);
    }
  }

  async function handleAttest(id: string) {
    const instrument = instruments.find((i) => i.id === id);
    const ratio = window.prompt("Current reserve ratio, as a percentage (e.g. 118 = 118%)", "115");
    if (!ratio) return;
    try {
      const opts = instrument?.attestorName
        ? { attestorName: instrument.attestorName, faceValueUsd: Number(faceValueUsd) }
        : undefined;
      const result = await attestRwaInstrument(id, Math.round(Number(ratio) * 100), opts);
      toast.success(result.zkVerified ? "Attestation refreshed — ZK-verified" : "Attestation refreshed");
      await refresh();
    } catch (err: any) {
      toast.error(err.message ?? "Attestation failed");
    }
  }

  async function handleIssueCertificate() {
    const hash = certSettlementHash || settlements[0]?.settlementHash;
    if (!hash) {
      toast.error("Enter a settlement hash, or create a settlement first");
      return;
    }
    setIssuingCert(true);
    try {
      const result = await issueSettlementCertificate({ settlementHash: hash, jurisdiction: certJurisdiction });
      setCertificate(result.certificate);
      toast.success(`Certificate ${result.certificate.id} issued (${result.certificate.settlementMode})`);
    } catch (err: any) {
      toast.error(err.message ?? "Certificate issuance failed");
    } finally {
      setIssuingCert(false);
    }
  }

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      <div className="flex items-center gap-3">
        <Landmark className="w-6 h-6 text-[var(--accent)]" />
        <div>
          <h1 className="text-xl font-semibold text-[var(--text-primary)]">RWA & Cross-Reality Settlement</h1>
          <p className="text-sm text-[var(--text-secondary)]">
            Register real-world-asset-backed instruments with banded reserve-coherence attestation, and bridge
            on-chain settlements to legally recognized off-chain confirmation documents.
          </p>
        </div>
      </div>

      {stats && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[
            { label: "Instruments", value: stats.totalInstruments },
            { label: "Active", value: stats.activeInstruments },
            { label: "Dormant", value: stats.dormantInstruments },
            { label: "Certificates issued", value: stats.totalCertificatesIssued },
          ].map((s) => (
            <div key={s.label} className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-elevated)] p-4">
              <div className="text-2xl font-semibold text-[var(--text-primary)]">{s.value}</div>
              <div className="text-xs text-[var(--text-secondary)] mt-1">{s.label}</div>
            </div>
          ))}
        </div>
      )}

      <div className="grid md:grid-cols-2 gap-6">
        {/* Registration */}
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-elevated)] p-5 space-y-4">
          <h2 className="font-medium text-[var(--text-primary)]">Register an RWA instrument</h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Requires compliance tier ≥ 3. Only banded face value and reserve ratio are ever exposed publicly —
            never exact figures or issuer identity.
          </p>

          <label className="block text-xs text-[var(--text-secondary)]">Instrument type</label>
          <select
            className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)]"
            value={instrumentType}
            onChange={(e) => setInstrumentType(e.target.value)}
          >
            {INSTRUMENT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>

          <label className="block text-xs text-[var(--text-secondary)]">Face value (USD)</label>
          <input
            className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)]"
            value={faceValueUsd}
            onChange={(e) => setFaceValueUsd(e.target.value)}
            inputMode="decimal"
          />

          <label className="block text-xs text-[var(--text-secondary)]">Reserve ratio (%)</label>
          <input
            className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)]"
            value={reserveRatioPct}
            onChange={(e) => setReserveRatioPct(e.target.value)}
            inputMode="decimal"
          />

          <label className="block text-xs text-[var(--text-secondary)]">Jurisdiction</label>
          <select
            className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)]"
            value={jurisdiction}
            onChange={(e) => setJurisdiction(e.target.value)}
          >
            {Object.keys(matrix).map((j) => <option key={j} value={j}>{j}</option>)}
          </select>

          <label className="block text-xs text-[var(--text-secondary)]">Attestor (optional — enables real ZK proof)</label>
          <select
            className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)]"
            value={attestorName}
            onChange={(e) => setAttestorName(e.target.value)}
          >
            <option value="">None — server-computed (legacy)</option>
            {attestors.map((a) => <option key={a.name} value={a.name}>{a.name} ({a.jurisdiction})</option>)}
          </select>
          {attestorName && (
            <p className="text-xs text-[var(--text-tertiary)]">
              A real BN254 UltraHonk proof will be generated over the rwa_reserve_coherence circuit, binding
              `coherent`/ratio-tier to the proof instead of a bare server-computed boolean.
            </p>
          )}

          <button
            onClick={handleRegister}
            disabled={registering || activeTier < 3}
            className="w-full rounded-md bg-[var(--accent)] text-white text-sm font-medium py-2 disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {registering ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
            Register instrument
          </button>
          {activeTier < 3 && (
            <p className="text-xs text-amber-500">Your active credential tier ({activeTier || "none"}) is below the required tier 3.</p>
          )}
        </div>

        {/* Cross-Reality Settlement Certificate */}
        <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-elevated)] p-5 space-y-4">
          <h2 className="font-medium text-[var(--text-primary)]">Issue a Cross-Reality Settlement Certificate</h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Bridges an on-chain settlement hash to a legally formatted confirmation document, using the mode
            (onchain-native / hybrid / traditional-reference) configured for the counterparty's jurisdiction.
          </p>

          <label className="block text-xs text-[var(--text-secondary)]">Settlement hash</label>
          <input
            className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)] font-mono"
            placeholder={settlements[0]?.settlementHash ?? "0x..."}
            value={certSettlementHash}
            onChange={(e) => setCertSettlementHash(e.target.value)}
          />

          <label className="block text-xs text-[var(--text-secondary)]">Jurisdiction</label>
          <select
            className="w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-base)] px-3 py-2 text-sm text-[var(--text-primary)]"
            value={certJurisdiction}
            onChange={(e) => setCertJurisdiction(e.target.value)}
          >
            {Object.keys(matrix).map((j) => <option key={j} value={j}>{j} — {matrix[j].mode}</option>)}
          </select>

          <button
            onClick={handleIssueCertificate}
            disabled={issuingCert}
            className="w-full rounded-md border border-[var(--border-default)] text-sm font-medium py-2 disabled:opacity-50 flex items-center justify-center gap-2 text-[var(--text-primary)]"
          >
            {issuingCert ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSignature className="w-4 h-4" />}
            Issue certificate
          </button>

          {certificate && (
            <div className="rounded-md bg-[var(--bg-base)] border border-[var(--border-default)] p-3 text-xs space-y-1">
              <div className="font-mono">{certificate.id} · {certificate.settlementMode}</div>
              <div className="text-[var(--text-secondary)]">{certificate.legalText}</div>
              <div className="font-mono text-[var(--text-tertiary)] break-all">HMAC: {certificate.hmacSignature}</div>
            </div>
          )}
        </div>
      </div>

      {/* Registry */}
      <div className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-elevated)] p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-medium text-[var(--text-primary)]">Instrument registry</h2>
          <button onClick={refresh} className="text-xs text-[var(--text-secondary)] flex items-center gap-1">
            <RefreshCcw className={`w-3 h-3 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-[var(--text-secondary)] border-b border-[var(--border-default)]">
                <th className="py-2 pr-4">ID</th>
                <th className="py-2 pr-4">Type</th>
                <th className="py-2 pr-4">Face value</th>
                <th className="py-2 pr-4">Reserve ratio</th>
                <th className="py-2 pr-4">Jurisdiction</th>
                <th className="py-2 pr-4">Settlement mode</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 pr-4"></th>
              </tr>
            </thead>
            <tbody>
              {instruments.map((i) => (
                <tr key={i.id} className="border-b border-[var(--border-default)] last:border-0">
                  <td className="py-2 pr-4 font-mono text-xs">{i.id}</td>
                  <td className="py-2 pr-4">{i.instrumentType}</td>
                  <td className="py-2 pr-4">{i.faceValueBand}</td>
                  <td className="py-2 pr-4 flex items-center gap-1">
                    {i.coherent ? <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" /> : <ShieldAlert className="w-3.5 h-3.5 text-red-500" />}
                    {i.reserveRatioBand}
                  </td>
                  <td className="py-2 pr-4">{i.jurisdiction}</td>
                  <td className="py-2 pr-4">{i.settlementMode}</td>
                  <td className="py-2 pr-4">
                    <span className={i.status === "ACTIVE" ? "text-emerald-500" : "text-amber-500"}>{i.status}</span>
                  </td>
                  <td className="py-2 pr-4">
                    <button onClick={() => handleAttest(i.id)} className="text-xs text-[var(--accent)]">Re-attest</button>
                  </td>
                </tr>
              ))}
              {instruments.length === 0 && (
                <tr><td colSpan={8} className="py-6 text-center text-[var(--text-secondary)] text-xs">No instruments registered yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <p className="text-xs text-[var(--text-tertiary)]">
        Registering/re-attesting with an attestor selected generates a real BN254 UltraHonk proof over the
        rwa_reserve_coherence circuit (see /api/prove/rwa-coherence) — coherent/ratio-tier are bound inside the
        proof rather than being a bare server-computed boolean. Leaving the attestor unset falls back to the
        legacy server-computed path. Settlement certificates remain HMAC-signed API records, not court-recognized
        instruments by themselves. See docs/COVENANT_CONTINUUM.md and docs/CIRCUITS.md for the full design and
        stated limitations.
      </p>
    </div>
  );
}
