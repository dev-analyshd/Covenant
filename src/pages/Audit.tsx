import { useState, useEffect, useCallback } from "react";
import { useCovenantStore } from "../lib/store";
import { updateIssuerRoot, regulatorAuditOnChain, decryptSettlementTrail } from "../lib/contracts";
import {
  regulatorLogin, regulatorLogout, fetchAuditLog, verifyAuditChain,
  getSession, clearSession,
  type RegulatorSession, type AuditLogEntry, type ChainVerifyResult,
  secondsRemaining,
} from "../lib/regulatorSession";
import {
  KeyRound, Search, CheckCircle2, XCircle, Loader2, AlertTriangle,
  ExternalLink, Download, Eye, LogIn, LogOut, Shield, ShieldCheck,
  ShieldAlert, RefreshCw, Clock, Globe,
} from "lucide-react";
import { explorerTx, shortKey } from "../lib/stellar";
import { toast } from "sonner";

const ALL_JURISDICTIONS = ["US", "EU", "UK", "SG", "JP", "AU", "CA", "CH", "FATF"];

interface AuditResult {
  valid: boolean;
  settlementId: string;
  tier: number;
  amount: string;
  recipientCommitment: string;
  timestamp: string;
  viewKey: string;
  jurisdiction: string;
  txHash: string;
}

// ── Login panel ───────────────────────────────────────────────────────────────
function LoginPanel({ onLogin }: { onLogin: (s: RegulatorSession) => void }) {
  const [key, setKey] = useState("");
  const [selectedJurisdictions, setSelectedJurisdictions] = useState<string[]>(["US"]);
  const [regulatorId, setRegulatorId] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleJurisdiction = (j: string) => {
    setSelectedJurisdictions((prev) =>
      prev.includes(j) ? prev.filter((x) => x !== j) : [...prev, j]
    );
  };

  const handleLogin = async () => {
    if (!key.trim()) { setError("Enter your regulator API key"); return; }
    if (selectedJurisdictions.length === 0) { setError("Select at least one jurisdiction"); return; }
    setIsLoading(true);
    setError(null);
    try {
      const session = await regulatorLogin(key.trim(), selectedJurisdictions, regulatorId.trim() || undefined);
      toast.success("Session established", {
        description: `${session.regulatorId} · ${session.jurisdictions.join(", ")}`,
      });
      onLogin(session);
    } catch (err: any) {
      setError(err?.message ?? "Authentication failed");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-[60vh] flex items-center justify-center">
      <div
        className="w-full max-w-md rounded-xl overflow-hidden"
        style={{ background: "var(--bg-surface)", border: "1px solid var(--border-default)" }}
      >
        <div className="px-6 py-5" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
          <div className="flex items-center gap-3 mb-1">
            <div
              className="w-9 h-9 rounded-lg flex items-center justify-center"
              style={{ background: "var(--accent-primary-subtle)", color: "var(--accent-primary)" }}
            >
              <Shield size={18} />
            </div>
            <h1 className="text-lg font-bold" style={{ color: "var(--text-primary)" }}>
              Regulator Portal
            </h1>
          </div>
          <p className="text-xs mt-0.5 ml-12" style={{ color: "var(--text-tertiary)" }}>
            Authenticate to receive a jurisdiction-scoped session token
          </p>
        </div>

        <div className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-semibold mb-1.5 uppercase tracking-wider" style={{ color: "var(--text-tertiary)" }}>
              Regulator API Key
            </label>
            <div className="relative">
              <input
                type="password"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleLogin()}
                placeholder="Your REGULATOR_API_KEY"
                className="input-field pr-10 font-mono text-xs"
              />
              <KeyRound size={14} className="absolute right-3 top-1/2 -translate-y-1/2" style={{ color: "var(--text-tertiary)" }} />
            </div>
            <p className="text-[11px] mt-1" style={{ color: "var(--text-tertiary)" }}>
              Key is not stored — only the resulting session token is held in memory
            </p>
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1.5 uppercase tracking-wider" style={{ color: "var(--text-tertiary)" }}>
              Jurisdiction Scope
            </label>
            <div className="flex flex-wrap gap-1.5">
              {ALL_JURISDICTIONS.map((j) => (
                <button
                  key={j}
                  onClick={() => toggleJurisdiction(j)}
                  className="text-[11px] px-2.5 py-1 rounded-full font-medium transition-all"
                  style={{
                    background: selectedJurisdictions.includes(j) ? "var(--accent-primary-subtle)" : "var(--bg-elevated)",
                    border: `1px solid ${selectedJurisdictions.includes(j) ? "var(--accent-primary)" : "var(--border-subtle)"}`,
                    color: selectedJurisdictions.includes(j) ? "var(--accent-primary)" : "var(--text-secondary)",
                  }}
                >
                  {j}
                </button>
              ))}
            </div>
            <p className="text-[11px] mt-1.5" style={{ color: "var(--text-tertiary)" }}>
              FATF grants access to all jurisdictions
            </p>
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1.5 uppercase tracking-wider" style={{ color: "var(--text-tertiary)" }}>
              Regulator ID <span style={{ color: "var(--text-quaternary)" }}>(optional)</span>
            </label>
            <input
              type="text"
              value={regulatorId}
              onChange={(e) => setRegulatorId(e.target.value)}
              placeholder="e.g. FinCEN-4291 or FCA-UK"
              className="input-field"
            />
          </div>

          {error && (
            <div className="flex items-start gap-2 p-3 rounded-lg text-xs" style={{ background: "var(--accent-danger-subtle)", color: "var(--accent-danger)" }}>
              <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
              {error}
            </div>
          )}

          <button
            onClick={handleLogin}
            disabled={isLoading || !key.trim() || selectedJurisdictions.length === 0}
            className="w-full flex items-center justify-center gap-2 py-3 rounded-lg text-sm font-semibold transition-all"
            style={{
              background: "var(--accent-primary)",
              color: "#fff",
              opacity: isLoading || !key.trim() || selectedJurisdictions.length === 0 ? 0.5 : 1,
            }}
          >
            {isLoading ? <Loader2 size={15} className="animate-spin" /> : <LogIn size={15} />}
            {isLoading ? "Authenticating…" : "Establish Session"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Session info bar ──────────────────────────────────────────────────────────
function SessionBar({
  session,
  onLogout,
  onRefreshLog,
  onVerifyChain,
  chainStatus,
  isRefreshing,
  isVerifying,
}: {
  session: RegulatorSession;
  onLogout: () => void;
  onRefreshLog: () => void;
  onVerifyChain: () => void;
  chainStatus: "unknown" | "valid" | "broken";
  isRefreshing: boolean;
  isVerifying: boolean;
}) {
  const [secs, setSecs] = useState(secondsRemaining(session));

  useEffect(() => {
    const id = setInterval(() => setSecs(secondsRemaining(session)), 10_000);
    return () => clearInterval(id);
  }, [session]);

  const hours = Math.floor(secs / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  const timeStr = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;

  const chainColor = chainStatus === "valid"
    ? "var(--accent-success)"
    : chainStatus === "broken"
    ? "var(--accent-danger)"
    : "var(--text-tertiary)";

  const ChainIcon = chainStatus === "valid" ? ShieldCheck : chainStatus === "broken" ? ShieldAlert : Shield;

  return (
    <div
      className="flex items-center gap-3 px-4 py-2.5 rounded-lg flex-wrap"
      style={{ background: "var(--bg-surface)", border: "1px solid var(--border-default)" }}
    >
      <div className="flex items-center gap-2 flex-1 min-w-0">
        <Shield size={13} style={{ color: "var(--accent-primary)", flexShrink: 0 }} />
        <span className="text-xs font-semibold truncate" style={{ color: "var(--text-primary)" }}>
          {session.regulatorId}
        </span>
        <span className="text-xs" style={{ color: "var(--text-tertiary)" }}>·</span>
        <div className="flex items-center gap-1 flex-wrap">
          {session.jurisdictions.map((j) => (
            <span
              key={j}
              className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
              style={{ background: "var(--accent-primary-subtle)", color: "var(--accent-primary)" }}
            >
              {j}
            </span>
          ))}
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <Clock size={11} style={{ color: "var(--text-tertiary)" }} />
        <span className="text-[11px]" style={{ color: secs < 300 ? "var(--accent-warning)" : "var(--text-secondary)" }}>
          {timeStr} left
        </span>
      </div>

      <button
        onClick={onVerifyChain}
        disabled={isVerifying}
        className="flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1.5 rounded-lg transition-all"
        style={{ background: "var(--bg-elevated)", color: chainColor, border: `1px solid ${chainColor}20` }}
        title="Verify audit log chain integrity"
      >
        {isVerifying ? <Loader2 size={11} className="animate-spin" /> : <ChainIcon size={11} />}
        {chainStatus === "valid" ? "Chain OK" : chainStatus === "broken" ? "Chain Broken" : "Verify Chain"}
      </button>

      <button
        onClick={onRefreshLog}
        disabled={isRefreshing}
        className="flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1.5 rounded-lg transition-all"
        style={{ background: "var(--bg-elevated)", color: "var(--text-secondary)", border: "1px solid var(--border-subtle)" }}
      >
        <RefreshCw size={11} className={isRefreshing ? "animate-spin" : ""} />
        Refresh
      </button>

      <button
        onClick={onLogout}
        className="flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1.5 rounded-lg transition-all"
        style={{ background: "var(--accent-danger-subtle)", color: "var(--accent-danger)", border: "1px solid var(--accent-danger)20" }}
      >
        <LogOut size={11} />
        Logout
      </button>
    </div>
  );
}

// ── Server-fetched audit log ──────────────────────────────────────────────────
function ServerAuditLog({
  entries,
  chainHead,
  chainStatus,
  chainResult,
  isLoading,
}: {
  entries: AuditLogEntry[];
  chainHead: { seq: number; hmac: string } | null;
  chainStatus: "unknown" | "valid" | "broken";
  chainResult: ChainVerifyResult | null;
  isLoading: boolean;
}) {
  const EVENT_LABELS: Record<string, string> = {
    regulator_login: "Session Login",
    regulator_logout: "Session Logout",
    regulator_access: "Endpoint Access",
    regulator_session_invalid: "Invalid Token",
    regulator_auth_failure: "Auth Failure",
    sar_export: "SAR Export",
    str_export: "STR Export",
    chain_verification: "Chain Verified",
    issuer_root_update: "Issuer Root Update",
    asp_audit_access: "ASP Audit Access",
    admin_auth_failure: "Admin Auth Failure",
    api_auth_failure: "API Auth Failure",
  };

  const EVENT_COLORS: Record<string, string> = {
    regulator_login: "var(--accent-success)",
    regulator_logout: "var(--text-secondary)",
    regulator_access: "var(--accent-info)",
    sar_export: "var(--accent-primary)",
    str_export: "var(--accent-primary)",
    chain_verification: "var(--accent-success)",
    regulator_auth_failure: "var(--accent-danger)",
    regulator_session_invalid: "var(--accent-danger)",
    admin_auth_failure: "var(--accent-danger)",
    api_auth_failure: "var(--accent-warning)",
  };

  return (
    <div
      className="rounded-xl overflow-hidden"
      style={{ background: "var(--bg-surface)", border: "1px solid var(--border-default)" }}
    >
      <div className="px-5 py-4 flex items-center justify-between" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
        <div>
          <h2 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>Tamper-Evident Audit Log</h2>
          <p className="text-[11px] mt-0.5" style={{ color: "var(--text-tertiary)" }}>
            HMAC-SHA256 chain · {entries.length} entries in scope
          </p>
        </div>
        <div className="flex items-center gap-2">
          {chainHead && (
            <div className="text-right">
              <p className="text-[10px] uppercase tracking-wider font-semibold" style={{ color: "var(--text-tertiary)" }}>
                Chain Head #{chainHead.seq}
              </p>
              <p className="text-[10px] font-mono truncate max-w-[120px]" style={{ color: "var(--text-tertiary)" }}>
                {chainHead.hmac.slice(0, 16)}…
              </p>
            </div>
          )}
          {chainStatus !== "unknown" && (
            <span
              className="flex items-center gap-1 text-[10px] font-bold px-2 py-1 rounded-full"
              style={{
                background: chainStatus === "valid" ? "var(--accent-success-subtle)" : "var(--accent-danger-subtle)",
                color: chainStatus === "valid" ? "var(--accent-success)" : "var(--accent-danger)",
              }}
            >
              {chainStatus === "valid" ? <ShieldCheck size={10} /> : <ShieldAlert size={10} />}
              {chainStatus === "valid" ? `${chainResult?.totalEntries} verified` : `Broken at #${chainResult?.brokenAt}`}
            </span>
          )}
        </div>
      </div>

      {isLoading ? (
        <div className="p-8 flex items-center justify-center gap-2">
          <Loader2 size={16} className="animate-spin" style={{ color: "var(--text-tertiary)" }} />
          <span className="text-sm" style={{ color: "var(--text-secondary)" }}>Loading…</span>
        </div>
      ) : entries.length === 0 ? (
        <div className="p-8 text-center">
          <Eye size={24} className="mx-auto mb-2" style={{ color: "var(--text-tertiary)" }} />
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>No entries in your jurisdiction scope</p>
        </div>
      ) : (
        <div className="divide-y max-h-96 overflow-y-auto" style={{ borderColor: "var(--border-subtle)" }}>
          {[...entries].reverse().map((entry) => (
            <div key={entry.seq} className="px-5 py-3 flex items-start gap-3">
              <div
                className="w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 mt-0.5 text-[10px] font-bold"
                style={{ background: "var(--bg-elevated)", color: "var(--text-tertiary)" }}
              >
                {entry.seq}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className="text-[10px] font-semibold px-1.5 py-0.5 rounded"
                    style={{
                      background: `${EVENT_COLORS[entry.event] ?? "var(--text-secondary)"}20`,
                      color: EVENT_COLORS[entry.event] ?? "var(--text-secondary)",
                    }}
                  >
                    {EVENT_LABELS[entry.event] ?? entry.event}
                  </span>
                  {(entry.data as any)?.jurisdiction && (
                    <span className="text-[10px]" style={{ color: "var(--text-tertiary)" }}>
                      <Globe size={9} className="inline mr-0.5" />{(entry.data as any).jurisdiction as string}
                    </span>
                  )}
                  {(entry.data as any)?.sub && (
                    <span className="text-[10px] font-mono" style={{ color: "var(--text-tertiary)" }}>
                      {(entry.data as any).sub as string}
                    </span>
                  )}
                </div>
                <p className="text-[11px] mt-0.5" style={{ color: "var(--text-tertiary)" }}>
                  {new Date(entry.ts).toLocaleString()}
                </p>
              </div>
              <div
                className="text-[9px] font-mono truncate max-w-[80px] flex-shrink-0"
                style={{ color: "var(--text-quaternary, var(--text-tertiary))" }}
                title={`HMAC: ${entry.hmac}`}
              >
                {entry.hmac.slice(0, 8)}…
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────
export default function Audit() {
  const { credentials, settlements } = useCovenantStore();

  const [session, setSession] = useState<RegulatorSession | null>(() => getSession());

  // Settlement verify state
  const [settlementId, setSettlementId] = useState("");
  const [viewKey, setViewKey] = useState("");
  const [jurisdiction, setJurisdiction] = useState("US");
  const [isVerifying, setIsVerifying] = useState(false);
  const [result, setResult] = useState<AuditResult | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // Issuer root state
  const [newRoot, setNewRoot] = useState("");
  const [rootLabel, setRootLabel] = useState("");
  const [isUpdating, setIsUpdating] = useState(false);

  // Server audit log state
  const [logEntries, setLogEntries] = useState<AuditLogEntry[]>([]);
  const [chainHead, setChainHead] = useState<{ seq: number; hmac: string } | null>(null);
  const [chainStatus, setChainStatus] = useState<"unknown" | "valid" | "broken">("unknown");
  const [chainResult, setChainResult] = useState<ChainVerifyResult | null>(null);
  const [isLoadingLog, setIsLoadingLog] = useState(false);
  const [isVerifyingChain, setIsVerifyingChain] = useState(false);

  const loadLog = useCallback(async (tok: string) => {
    setIsLoadingLog(true);
    try {
      const data = await fetchAuditLog(tok);
      setLogEntries(data.entries);
      setChainHead(data.chainHead);
    } catch (err: any) {
      toast.error("Failed to load audit log", { description: err?.message });
    } finally {
      setIsLoadingLog(false);
    }
  }, []);

  useEffect(() => {
    if (session) loadLog(session.token);
  }, [session, loadLog]);

  const handleLogin = (s: RegulatorSession) => {
    setSession(s);
    setChainStatus("unknown");
    setChainResult(null);
  };

  const handleLogout = async () => {
    if (!session) return;
    await regulatorLogout(session.token);
    setSession(null);
    setLogEntries([]);
    setChainHead(null);
    setChainStatus("unknown");
    setChainResult(null);
    toast.success("Session ended");
  };

  const handleVerifyChain = async () => {
    if (!session) return;
    setIsVerifyingChain(true);
    try {
      const result = await verifyAuditChain(session.token);
      setChainResult(result);
      setChainHead(result.chainHead);
      setChainStatus(result.valid ? "valid" : "broken");
      if (result.valid) {
        toast.success(`Chain intact — ${result.totalEntries} entries verified`);
      } else {
        toast.error(`Chain broken at entry #${result.brokenAt}`, { description: "Audit log may have been tampered with" });
      }
      // Reload log to get latest
      await loadLog(session.token);
    } catch (err: any) {
      toast.error("Chain verification failed", { description: err?.message });
    } finally {
      setIsVerifyingChain(false);
    }
  };

  const handleVerifySettlement = async () => {
    if (!settlementId.trim() || !viewKey.trim()) {
      toast.error("Enter both a settlement ID and a view key");
      return;
    }
    setIsVerifying(true);
    setVerifyError(null);
    setResult(null);

    const sessionMatch = settlements.find(
      (s) => s.id === settlementId || s.settlementHash?.startsWith(settlementId)
    );
    const settlementHashHex = sessionMatch?.settlementHash ?? settlementId;

    try {
      const { txHash, record } = await regulatorAuditOnChain({ settlementHashHex, viewKeyHex: viewKey });
      let decryptedAmount: string | null = null;
      if (record?.encryptedTrail?.length) {
        const dec = await decryptSettlementTrail(record.encryptedTrail, viewKey);
        if (dec) decryptedAmount = (Number(dec.amountStroops) / 1e7).toString();
      }
      const auditResult: AuditResult = {
        valid: true,
        settlementId,
        tier: record?.complianceTier ?? sessionMatch?.tier ?? 0,
        amount: decryptedAmount
          ? `${decryptedAmount} ${sessionMatch?.fromAsset ?? ""}`.trim()
          : sessionMatch
          ? `${sessionMatch.amount} ${sessionMatch.fromAsset}`
          : "Amount decrypted on-chain only",
        recipientCommitment: record?.recipientCommitment ? `0x${record.recipientCommitment}` : "unavailable",
        timestamp: (sessionMatch?.timestamp ?? new Date()).toISOString(),
        viewKey,
        jurisdiction,
        txHash: sessionMatch?.txHash ?? txHash,
      };
      setResult(auditResult);
      // Reload log so the new regulator_access event shows up
      if (session) setTimeout(() => loadLog(session.token), 1500);
      toast.success("Settlement verified on-chain");
    } catch (err: any) {
      setVerifyError(err?.message || "On-chain audit failed — the view key may not match this settlement.");
    } finally {
      setIsVerifying(false);
    }
  };

  const handleUpdateRoot = async () => {
    if (!newRoot.trim()) { toast.error("Enter a new Merkle root"); return; }
    setIsUpdating(true);
    try {
      const hash = await updateIssuerRoot(newRoot.startsWith("0x") ? newRoot : "0x" + newRoot);
      toast.success("Issuer root updated", { description: `Tx: ${shortKey(hash)}` });
      setNewRoot(""); setRootLabel("");
    } catch (err: any) {
      toast.error("Update failed", { description: err?.message });
    } finally {
      setIsUpdating(false);
    }
  };

  const handleExportSAR = () => {
    const report = {
      type: "SAR",
      generated: new Date().toISOString(),
      jurisdiction,
      regulatorId: session?.regulatorId,
      jurisdictions: session?.jurisdictions,
      credentials: credentials.length,
      settlements: settlements.length,
      auditAccesses: logEntries.filter((e) => e.event === "regulator_access").length,
      chainHead,
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `covenant-sar-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("SAR report exported");
  };

  // ── Login gate ──────────────────────────────────────────────────────────────
  if (!session) {
    return (
      <div className="space-y-6 animate-in">
        <div>
          <h1 className="text-2xl font-bold" style={{ color: "var(--text-primary)" }}>Auditor Portal</h1>
          <p className="text-sm mt-0.5" style={{ color: "var(--text-secondary)" }}>
            Selective disclosure — verify compliance without revealing identity
          </p>
        </div>
        <LoginPanel onLogin={handleLogin} />
      </div>
    );
  }

  // ── Authenticated view ──────────────────────────────────────────────────────
  return (
    <div className="space-y-6 animate-in">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold" style={{ color: "var(--text-primary)" }}>Auditor Portal</h1>
          <p className="text-sm mt-0.5" style={{ color: "var(--text-secondary)" }}>
            Selective disclosure — verify compliance without revealing identity
          </p>
        </div>
        <button
          onClick={handleExportSAR}
          className="flex items-center gap-2 text-xs font-medium px-3 py-2 rounded-lg transition-all"
          style={{ background: "var(--bg-elevated)", color: "var(--text-secondary)", border: "1px solid var(--border-default)" }}
        >
          <Download size={13} /> Export SAR
        </button>
      </div>

      <SessionBar
        session={session}
        onLogout={handleLogout}
        onRefreshLog={() => loadLog(session.token)}
        onVerifyChain={handleVerifyChain}
        chainStatus={chainStatus}
        isRefreshing={isLoadingLog}
        isVerifying={isVerifyingChain}
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Verification form */}
        <div className="lg:col-span-1 space-y-4">
          <div
            className="rounded-xl overflow-hidden"
            style={{ background: "var(--bg-surface)", border: "1px solid var(--border-default)" }}
          >
            <div className="px-5 py-4" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
              <h2 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>Verify Settlement</h2>
              <p className="text-xs mt-0.5" style={{ color: "var(--text-tertiary)" }}>
                On-chain selective disclosure via view key
              </p>
            </div>
            <div className="p-5 space-y-4">
              {settlements.length > 0 && (
                <div>
                  <label className="block text-xs font-semibold mb-1.5 uppercase tracking-wider" style={{ color: "var(--text-tertiary)" }}>
                    Recent Settlements
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {settlements.slice(0, 6).map((s) => (
                      <button
                        key={s.id}
                        onClick={() => setSettlementId(s.id)}
                        className="text-[11px] px-2.5 py-1 rounded-full transition-all"
                        style={{
                          background: settlementId === s.id ? "var(--accent-primary-subtle)" : "var(--bg-elevated)",
                          border: `1px solid ${settlementId === s.id ? "var(--accent-primary)" : "var(--border-subtle)"}`,
                          color: "var(--text-secondary)",
                        }}
                      >
                        {s.id}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold mb-1.5 uppercase tracking-wider" style={{ color: "var(--text-tertiary)" }}>
                  Settlement ID
                </label>
                <div className="relative">
                  <input
                    type="text"
                    value={settlementId}
                    onChange={(e) => setSettlementId(e.target.value)}
                    placeholder="SETL-XXXX or settlement hash"
                    className="input-field pr-10 font-mono text-xs"
                  />
                  <Search size={14} className="absolute right-3 top-1/2 -translate-y-1/2" style={{ color: "var(--text-tertiary)" }} />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1.5 uppercase tracking-wider" style={{ color: "var(--text-tertiary)" }}>
                  Jurisdiction
                </label>
                <select value={jurisdiction} onChange={(e) => setJurisdiction(e.target.value)} className="input-field">
                  {session.jurisdictions.map((j) => <option key={j} value={j}>{j}</option>)}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1.5 uppercase tracking-wider" style={{ color: "var(--text-tertiary)" }}>
                  View Key
                </label>
                <div className="relative">
                  <input
                    type="password"
                    value={viewKey}
                    onChange={(e) => setViewKey(e.target.value)}
                    placeholder="0x… (poseidon2(secret, 1))"
                    className="input-field pr-10 font-mono text-xs"
                  />
                  <KeyRound size={14} className="absolute right-3 top-1/2 -translate-y-1/2" style={{ color: "var(--text-tertiary)" }} />
                </div>
              </div>

              {verifyError && (
                <div className="flex items-start gap-2 p-3 rounded-lg text-xs" style={{ background: "var(--accent-danger-subtle)", color: "var(--accent-danger)" }}>
                  <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
                  {verifyError}
                </div>
              )}

              <button
                onClick={handleVerifySettlement}
                disabled={isVerifying || !viewKey.trim() || !settlementId.trim()}
                className="w-full flex items-center justify-center gap-2 py-3 rounded-lg text-sm font-semibold transition-all"
                style={{
                  background: "var(--accent-primary)",
                  color: "#fff",
                  opacity: isVerifying || !viewKey.trim() || !settlementId.trim() ? 0.5 : 1,
                }}
              >
                {isVerifying ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />}
                {isVerifying ? "Verifying on-chain…" : "Audit Settlement"}
              </button>
            </div>
          </div>

          {/* Governance */}
          <div
            className="rounded-xl overflow-hidden"
            style={{ background: "var(--bg-surface)", border: "1px solid var(--border-default)" }}
          >
            <div className="px-5 py-4" style={{ borderBottom: "1px solid var(--border-subtle)" }}>
              <h2 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>Update Issuer Root</h2>
              <p className="text-xs mt-0.5" style={{ color: "var(--text-tertiary)" }}>Updates trusted issuer Merkle root on-chain</p>
            </div>
            <div className="p-5 space-y-3">
              <input type="text" value={rootLabel} onChange={(e) => setRootLabel(e.target.value)} placeholder="Label (e.g. Coinbase v2)" className="input-field" />
              <input type="text" value={newRoot} onChange={(e) => setNewRoot(e.target.value)} placeholder="New root (0x hex)" className="input-field font-mono text-xs" />
              <button
                onClick={handleUpdateRoot}
                disabled={isUpdating || !newRoot.trim()}
                className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg text-sm font-medium transition-all"
                style={{ background: "var(--bg-elevated)", color: "var(--text-secondary)", border: "1px solid var(--border-default)", opacity: isUpdating || !newRoot.trim() ? 0.5 : 1 }}
              >
                {isUpdating ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
                {isUpdating ? "Updating…" : "Update On-Chain"}
              </button>
            </div>
          </div>
        </div>

        {/* Results + audit log */}
        <div className="lg:col-span-2 space-y-4">
          {result && (
            <div
              className="rounded-xl overflow-hidden"
              style={{ background: "var(--bg-surface)", border: `1px solid ${result.valid ? "var(--accent-success)" : "var(--accent-danger)"}` }}
            >
              <div
                className="px-5 py-4 flex items-center gap-3"
                style={{ background: result.valid ? "var(--accent-success-subtle)" : "var(--accent-danger-subtle)", borderBottom: "1px solid var(--border-subtle)" }}
              >
                {result.valid
                  ? <CheckCircle2 size={18} style={{ color: "var(--accent-success)" }} />
                  : <XCircle size={18} style={{ color: "var(--accent-danger)" }} />}
                <div>
                  <p className="text-sm font-semibold" style={{ color: result.valid ? "var(--accent-success)" : "var(--accent-danger)" }}>
                    {result.valid ? "Settlement Verified On-Chain" : "Verification Failed"}
                  </p>
                  <p className="text-xs mt-0.5" style={{ color: "var(--text-tertiary)" }}>
                    {result.jurisdiction} · Access logged in HMAC-chained audit log
                  </p>
                </div>
              </div>
              {result.valid && (
                <>
                  <div className="p-5 grid grid-cols-2 gap-x-6 gap-y-3">
                    {[
                      { label: "Settlement ID", value: result.settlementId },
                      { label: "Compliance Tier", value: `Tier ${result.tier}` },
                      { label: "Amount (decrypted)", value: result.amount },
                      { label: "Timestamp", value: new Date(result.timestamp).toLocaleString() },
                      { label: "Proof System", value: "UltraHonk BN254" },
                      { label: "Audit Tx", value: shortKey(result.txHash) },
                    ].map(({ label, value }) => (
                      <div key={label}>
                        <p className="text-[10px] uppercase tracking-wider font-semibold mb-0.5" style={{ color: "var(--text-tertiary)" }}>{label}</p>
                        <p className="text-sm font-medium" style={{ color: "var(--text-primary)" }}>{value}</p>
                      </div>
                    ))}
                  </div>
                  <div className="px-5 pb-5 space-y-2">
                    <p className="text-[10px] uppercase tracking-wider font-semibold" style={{ color: "var(--text-tertiary)" }}>
                      Recipient Commitment (SHA-256)
                    </p>
                    <code className="text-xs block truncate" style={{ color: "var(--text-secondary)" }}>{result.recipientCommitment}</code>
                    {result.txHash && (
                      <a href={explorerTx(result.txHash)} target="_blank" rel="noopener noreferrer"
                        className="flex items-center gap-1 text-xs hover:underline" style={{ color: "var(--accent-primary)" }}>
                        <ExternalLink size={11} /> View on Stellar Expert
                      </a>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          <ServerAuditLog
            entries={logEntries}
            chainHead={chainHead}
            chainStatus={chainStatus}
            chainResult={chainResult}
            isLoading={isLoadingLog}
          />
        </div>
      </div>
    </div>
  );
}
