// ============================================================================
// ASP Panel — Phase 3: Two-Sided Cross-VASP Travel Rule Exchange (IVMS101)
// ============================================================================
// Now shows the full two-sided TR handshake:
//   1. Originator (Covenant VASP) initiates TR with IVMS101 payload
//   2. Counterparty VASP acknowledges / rejects
//   3. ZK commitment logged on Stellar without exposing PII
//   4. TR token returned for use in withdrawal proof
// ============================================================================

import { useState, useCallback, useEffect } from "react";
import {
  Users, Shield, AlertCircle, CheckCircle2, Loader2,
  ArrowDown, ArrowUp, Lock, Info, ExternalLink, Database,
  Activity, Globe, ArrowRight, Clock, RefreshCw, Key, Send
} from "lucide-react";
import { useCovenantStore, ASPDeposit, ASPWithdrawal } from "../lib/store";

const API_BASE = "/api";

async function apiPost(path: string, body: object) {
  const r = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error((e as any).error || `HTTP ${r.status}`);
  }
  return r.json();
}

async function apiGet(path: string) {
  const r = await fetch(`${API_BASE}${path}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

const ASSETS = ["USDC", "EURC", "PYUSD", "GYEN", "XLM"];

function randHex(n: number) {
  const buf = new Uint8Array(n);
  crypto.getRandomValues(buf);
  return "0x" + Array.from(buf).map(b => b.toString(16).padStart(2, "0")).join("");
}

function TravelRuleBadge({ required, completed }: { required: boolean; completed: boolean }) {
  if (!required) return (
    <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: "rgba(16,185,129,0.1)", color: "#34d399", border: "1px solid rgba(16,185,129,0.2)" }}>
      N/A ({"<"}$1K)
    </span>
  );
  if (completed) return (
    <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: "rgba(16,185,129,0.1)", color: "#34d399", border: "1px solid rgba(16,185,129,0.2)" }}>
      ✓ TR Completed
    </span>
  );
  return (
    <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: "rgba(245,158,11,0.1)", color: "#fbbf24", border: "1px solid rgba(245,158,11,0.2)" }}>
      ⚠ TR Pending
    </span>
  );
}

function TRStatusBadge({ status }: { status: string }) {
  const styles: Record<string, { bg: string; color: string; border: string; label: string }> = {
    pending:      { bg: "rgba(245,158,11,0.1)",  color: "#fbbf24", border: "rgba(245,158,11,0.25)",  label: "⟳ Pending" },
    acknowledged: { bg: "rgba(59,130,246,0.1)",  color: "#60a5fa", border: "rgba(59,130,246,0.25)",  label: "⟲ Acknowledged" },
    completed:    { bg: "rgba(16,185,129,0.1)",  color: "#34d399", border: "rgba(16,185,129,0.25)",  label: "✓ Completed" },
    rejected:     { bg: "rgba(239,68,68,0.1)",   color: "#f87171", border: "rgba(239,68,68,0.25)",   label: "✗ Rejected" },
    expired:      { bg: "rgba(100,116,139,0.1)", color: "#94a3b8", border: "rgba(100,116,139,0.25)", label: "⌀ Expired" },
  };
  const s = styles[status] ?? styles.pending;
  return (
    <span className="text-xs px-2 py-0.5 rounded-full font-medium" style={{ background: s.bg, color: s.color, border: `1px solid ${s.border}` }}>
      {s.label}
    </span>
  );
}

type Tab = "deposit" | "withdraw" | "travel-rule" | "audit";

interface Vasp { id: string; name: string; lei: string; jurisdiction: string; supportedAssets: string[]; bic: string }
interface TRExchange {
  exchangeId?: string;
  id?: string;
  status: string;
  counterpartyVasp?: { id: string; name: string; lei: string; jurisdiction: string };
  counterpartyVaspId?: string;
  amount: number;
  asset: string;
  zkCommitment: string;
  initiatedAt: string;
  respondedAt?: string;
  completedAt?: string;
  trToken?: string;
  counterpartyResponse?: { status: string; reason?: string; beneficiaryConfirmation?: string; respondedBy: string; timestamp: string };
  encryptedPayloadSize?: number;
  ivmsVersion?: string;
  pollUrl?: string;
}

export default function ASPPanel() {
  const { aspDeposits, aspWithdrawals, credentials, addASPDeposit, addASPWithdrawal } = useCovenantStore();

  const [tab, setTab] = useState<Tab>("deposit");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  // Deposit form
  const [depositForm, setDepositForm] = useState({ asset: "USDC", usdAmount: "", vasp: "Self / Retail" });

  // Withdrawal form
  const [withdrawForm, setWithdrawForm] = useState({
    depositId: "",
    asset: "USDC",
    usdAmount: "",
    recipientVasp: "meridian-bank",
    travelRuleToken: "",
  });

  // Travel Rule form
  const [trForm, setTrForm] = useState({
    counterpartyVaspId: "meridian-bank",
    asset: "USDC",
    amount: "",
    originatorName: "Jane Smith",
    originatorAccount: "",
    originatorCountry: "US",
    beneficiaryName: "John Doe",
    beneficiaryAccount: "",
    beneficiaryCountry: "SG",
  });
  const [vasps, setVasps] = useState<Vasp[]>([]);
  const [trExchange, setTrExchange] = useState<TRExchange | null>(null);
  const [trPolling, setTrPolling] = useState(false);
  const [trHistory, setTrHistory] = useState<TRExchange[]>([]);

  // Audit data
  const [auditData, setAuditData] = useState<any>(null);

  // A deposit's nullifier must come from a real ZK credential — fabricating a
  // random one would let anyone flood the anonymity set without a compliance
  // proof. handleDeposit checks credentials.length before calling this.
  const bestNullifier = credentials.length > 0 ? credentials[0].nullifier : null;

  // Load VASPs on mount
  useEffect(() => {
    apiGet("/vasp/tr/vasps").then(d => setVasps(d.vasps ?? [])).catch(() => {});
  }, []);

  // Poll TR exchange status
  useEffect(() => {
    if (!trExchange || !trPolling) return;
    if (trExchange.status === "completed" || trExchange.status === "rejected" || trExchange.status === "expired") {
      setTrPolling(false);
      return;
    }
    const id = (trExchange.exchangeId ?? trExchange.id)!;
    const interval = setInterval(async () => {
      try {
        const updated = await apiGet(`/vasp/tr/status/${id}`);
        setTrExchange(updated);
        if (updated.status === "completed" || updated.status === "rejected") {
          setTrPolling(false);
          clearInterval(interval);
          if (updated.status === "completed") {
            setSuccess(`TR exchange ${id} completed. Token: ${updated.trToken?.slice(0, 20)}…`);
          }
        }
      } catch {}
    }, 1000);
    return () => clearInterval(interval);
  }, [trExchange, trPolling]);

  const handleDeposit = useCallback(async () => {
    if (!depositForm.usdAmount) { setError("Enter amount"); return; }
    if (!bestNullifier) {
      setError("A ZK compliance credential is required to deposit into the privacy set. Issue one in the Credentials tab first.");
      return;
    }
    setError(""); setSuccess(""); setLoading(true);
    try {
      const result = await apiPost("/asp/deposit", {
        asset: depositForm.asset,
        usdAmount: parseFloat(depositForm.usdAmount),
        nullifier: bestNullifier,
        complianceTier: credentials[0].tier,
        vasp: depositForm.vasp,
        // Derived from the credential's own real proof bytes, not fabricated —
        // ties this deposit's proof hash to the actual on-chain credential.
        proofHash: credentials[0].proofBytes.slice(0, 64),
      });

      const deposit: ASPDeposit = {
        id: result.depositId,
        commitmentHash: result.commitmentHash,
        asset: depositForm.asset,
        amountBand: result.amountBand,
        privacySetSize: result.privacySetSize,
        timestamp: new Date(),
        travelRuleRequired: result.travelRuleRequired,
        travelRuleCompleted: !result.travelRuleRequired,
        vasp: depositForm.vasp,
      };

      addASPDeposit(deposit);
      setSuccess(`Deposit ${result.depositId} added to privacy set (size: ${result.privacySetSize})`);
      setDepositForm(f => ({ ...f, usdAmount: "" }));
    } catch (e: any) {
      setError(e.message);
    }
    setLoading(false);
  }, [depositForm, bestNullifier, credentials, addASPDeposit]);

  const handleWithdraw = useCallback(async () => {
    if (!withdrawForm.depositId || !withdrawForm.usdAmount) { setError("Select deposit and enter amount"); return; }
    const amount = parseFloat(withdrawForm.usdAmount);
    const travelRuleRequired = amount >= 1000;
    if (travelRuleRequired && !withdrawForm.travelRuleToken) {
      setError("Travel Rule exchange required for amounts ≥ $1,000. Complete TR exchange in the 'Travel Rule' tab first.");
      return;
    }
    setError(""); setSuccess(""); setLoading(true);
    try {
      const result = await apiPost("/asp/withdraw", {
        depositId: withdrawForm.depositId,
        asset: withdrawForm.asset,
        usdAmount: amount,
        recipientVasp: withdrawForm.recipientVasp,
        travelRuleToken: withdrawForm.travelRuleToken || undefined,
      });

      const withdrawal: ASPWithdrawal = {
        id: result.withdrawalId,
        depositId: withdrawForm.depositId,
        membershipProof: result.membershipProof,
        asset: withdrawForm.asset,
        amountBand: result.amountBand,
        timestamp: new Date(),
        recipientVasp: withdrawForm.recipientVasp,
        travelRuleExchange: travelRuleRequired,
        privacySetSize: result.privacySetSize,
      };

      addASPWithdrawal(withdrawal);
      setSuccess(`Withdrawal ${result.withdrawalId} proven — membership proof: ${result.membershipProof.slice(0, 16)}…`);
      setWithdrawForm(f => ({ ...f, usdAmount: "", travelRuleToken: "" }));
    } catch (e: any) {
      setError(e.message);
    }
    setLoading(false);
  }, [withdrawForm, addASPWithdrawal]);

  const handleInitiateTR = useCallback(async () => {
    if (!trForm.amount || !trForm.originatorName || !trForm.beneficiaryName) {
      setError("Fill in amount, originator name, and beneficiary name");
      return;
    }
    if (!trForm.originatorAccount || !trForm.beneficiaryAccount) {
      setError("Originator and beneficiary account numbers are required for the IVMS101 Travel Rule message — these cannot be fabricated.");
      return;
    }
    setError(""); setSuccess(""); setLoading(true); setTrExchange(null);
    try {
      const result = await apiPost("/vasp/tr/initiate", {
        counterpartyVaspId: trForm.counterpartyVaspId,
        asset: trForm.asset,
        amount: parseFloat(trForm.amount),
        originatorName: trForm.originatorName,
        originatorAccount: trForm.originatorAccount,
        originatorCountry: trForm.originatorCountry,
        beneficiaryName: trForm.beneficiaryName,
        beneficiaryAccount: trForm.beneficiaryAccount,
        beneficiaryCountry: trForm.beneficiaryCountry,
      });
      setTrExchange(result);
      setTrPolling(true);
      setSuccess(`TR exchange ${result.exchangeId} initiated with ${result.counterpartyVasp?.name}. Awaiting acknowledgment…`);
    } catch (e: any) {
      setError(e.message);
    }
    setLoading(false);
  }, [trForm]);

  const handlePollTR = useCallback(async () => {
    if (!trExchange) return;
    const id = (trExchange.exchangeId ?? trExchange.id)!;
    setLoading(true);
    try {
      const updated = await apiGet(`/vasp/tr/status/${id}`);
      setTrExchange(updated);
      if (updated.status === "completed" && updated.trToken) {
        setSuccess(`TR completed! Token: ${updated.trToken}`);
        setWithdrawForm(f => ({ ...f, travelRuleToken: updated.trToken }));
      }
    } catch (e: any) {
      setError(e.message);
    }
    setLoading(false);
  }, [trExchange]);

  const loadTRHistory = useCallback(async () => {
    try {
      const data = await apiGet("/vasp/tr/exchanges");
      setTrHistory(data.exchanges ?? []);
    } catch {}
  }, []);

  const loadAudit = async () => {
    setLoading(true);
    try { setAuditData(await apiGet("/asp/audit")); } catch (e: any) { setError(e.message); }
    setLoading(false);
  };

  const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: "deposit",      label: "Privacy Deposit",    icon: <ArrowDown size={12} /> },
    { id: "withdraw",     label: "Prove & Withdraw",   icon: <ArrowUp size={12} /> },
    { id: "travel-rule",  label: "Travel Rule (IVMS101)", icon: <Globe size={12} /> },
    { id: "audit",        label: "FATF Audit",         icon: <Activity size={12} /> },
  ];

  return (
    <div className="max-w-3xl mx-auto animate-in space-y-6">
      {/* Header */}
      <div className="glass p-6 sm:p-8">
        <div className="flex items-start gap-4 mb-5">
          <div className="w-12 h-12 rounded-xl flex items-center justify-center flex-shrink-0" style={{ background: "rgba(245,158,11,0.1)" }}>
            <Users style={{ color: "#fbbf24" }} size={22} />
          </div>
          <div>
            <h2 className="text-lg font-bold text-white">ASP — Associated Set Provider</h2>
            <p className="text-sm mt-0.5" style={{ color: "var(--color-text-muted)" }}>
              Privacy pool · ZK membership proofs · FATF Travel Rule (IVMS101) two-sided exchange
            </p>
          </div>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-4 gap-3 mb-5">
          {[
            { label: "Privacy Set",    value: aspDeposits.length.toString(),  color: "#fbbf24", icon: <Lock size={12}/> },
            { label: "Withdrawals",    value: aspWithdrawals.length.toString(), color: "#34d399", icon: <CheckCircle2 size={12}/> },
            { label: "TR Pending",     value: aspDeposits.filter(d => d.travelRuleRequired && !d.travelRuleCompleted).length.toString(), color: "#f87171", icon: <AlertCircle size={12}/> },
            { label: "TR Completed",   value: trHistory.filter(e => e.status === "completed").length.toString(), color: "#60a5fa", icon: <Globe size={12}/> },
          ].map(s => (
            <div key={s.label} className="rounded-xl p-3 text-center" style={{ background: `${s.color}08`, border: `1px solid ${s.color}20` }}>
              <div className="flex items-center justify-center gap-1 mb-1" style={{ color: s.color }}>
                {s.icon}
                <span className="text-xs font-medium">{s.label}</span>
              </div>
              <div className="text-xl font-bold mono" style={{ color: s.color }}>{s.value}</div>
            </div>
          ))}
        </div>

        {/* Tab selector */}
        <div className="flex gap-1 p-1 rounded-lg mb-5" style={{ background: "rgba(13,17,23,0.6)" }}>
          {TABS.map(t => (
            <button
              key={t.id}
              onClick={() => {
                setTab(t.id); setError(""); setSuccess("");
                if (t.id === "audit") loadAudit();
                if (t.id === "travel-rule") loadTRHistory();
              }}
              className="flex-1 py-2 text-xs font-semibold rounded-md transition-all flex items-center justify-center gap-1.5"
              style={{
                background: tab === t.id ? "rgba(245,158,11,0.15)" : "transparent",
                color: tab === t.id ? "#fbbf24" : "var(--color-text-muted)",
                border: tab === t.id ? "1px solid rgba(245,158,11,0.25)" : "1px solid transparent",
              }}
            >
              {t.icon}{t.label}
            </button>
          ))}
        </div>

        {error && (
          <div className="mb-4 p-3 rounded-lg flex items-start gap-2" style={{ background: "rgba(239,68,68,0.07)", border: "1px solid rgba(239,68,68,0.2)" }}>
            <AlertCircle size={13} style={{ color: "#f87171", flexShrink: 0, marginTop: 1 }} />
            <p className="text-xs" style={{ color: "#fca5a5" }}>{error}</p>
          </div>
        )}
        {success && (
          <div className="mb-4 p-3 rounded-lg flex items-start gap-2" style={{ background: "rgba(16,185,129,0.07)", border: "1px solid rgba(16,185,129,0.2)" }}>
            <CheckCircle2 size={13} style={{ color: "#34d399", flexShrink: 0, marginTop: 1 }} />
            <p className="text-xs mono" style={{ color: "#6ee7b7" }}>{success}</p>
          </div>
        )}

        {/* ── Deposit Tab ── */}
        {tab === "deposit" && (
          <div className="space-y-4">
            <div className="p-3 rounded-lg flex items-start gap-2" style={{ background: "rgba(245,158,11,0.06)", border: "1px solid rgba(245,158,11,0.15)" }}>
              <Info size={13} style={{ color: "#fbbf24", flexShrink: 0, marginTop: 1 }} />
              <p className="text-xs" style={{ color: "#fde68a" }}>
                Deposits record a <strong>Poseidon2 commitment</strong> — a one-way fingerprint — on Soroban.
                Your identity and exact amount are never revealed. Amounts ≥ $1,000 require Travel Rule.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--color-text-muted)" }}>Asset</label>
                <select className="input-field" value={depositForm.asset} onChange={e => setDepositForm(f => ({ ...f, asset: e.target.value }))}>
                  {ASSETS.map(a => <option key={a}>{a}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--color-text-muted)" }}>USD Amount</label>
                <input type="number" className="input-field" placeholder="e.g. 5000"
                  value={depositForm.usdAmount} onChange={e => setDepositForm(f => ({ ...f, usdAmount: e.target.value }))} />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--color-text-muted)" }}>Originating VASP</label>
              <select className="input-field" value={depositForm.vasp} onChange={e => setDepositForm(f => ({ ...f, vasp: e.target.value }))}>
                {["Self / Retail", ...vasps.map(v => v.name)].map(v => <option key={v}>{v}</option>)}
              </select>
            </div>
            {parseFloat(depositForm.usdAmount) >= 1000 && (
              <div className="p-3 rounded-lg flex items-start gap-2" style={{ background: "rgba(245,158,11,0.07)", border: "1px solid rgba(245,158,11,0.2)" }}>
                <AlertCircle size={13} style={{ color: "#fbbf24", flexShrink: 0, marginTop: 1 }} />
                <p className="text-xs" style={{ color: "#fde68a" }}>
                  FATF Travel Rule applies (≥$1,000). Complete a TR exchange in the <strong>Travel Rule</strong> tab before withdrawal.
                </p>
              </div>
            )}
            <button onClick={handleDeposit} disabled={loading || !depositForm.usdAmount} className="btn-primary w-full"
              style={{ padding: "0.75rem", background: "linear-gradient(135deg,#d97706,#f59e0b)" }}>
              {loading ? <><Loader2 size={16} className="animate-spin" /> Adding to Privacy Set…</> : <><Database size={16} /> Deposit to Privacy Set</>}
            </button>
          </div>
        )}

        {/* ── Withdraw Tab ── */}
        {tab === "withdraw" && (
          <div className="space-y-4">
            {aspDeposits.length === 0 ? (
              <div className="text-center py-8">
                <Database size={32} style={{ color: "#475569", margin: "0 auto 1rem" }} />
                <p className="text-sm" style={{ color: "var(--color-text-muted)" }}>No deposits yet — deposit first</p>
              </div>
            ) : (
              <>
                <div>
                  <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--color-text-muted)" }}>Deposit to Withdraw From</label>
                  <select className="input-field" value={withdrawForm.depositId} onChange={e => setWithdrawForm(f => ({ ...f, depositId: e.target.value }))}>
                    <option value="">Select deposit…</option>
                    {aspDeposits.map(d => (
                      <option key={d.id} value={d.id}>
                        {d.id} · {d.asset} · {d.amountBand} · {d.travelRuleRequired && !d.travelRuleCompleted ? "⚠ TR Pending" : "✓ OK"}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--color-text-muted)" }}>Asset</label>
                    <select className="input-field" value={withdrawForm.asset} onChange={e => setWithdrawForm(f => ({ ...f, asset: e.target.value }))}>
                      {ASSETS.map(a => <option key={a}>{a}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--color-text-muted)" }}>USD Amount</label>
                    <input type="number" className="input-field" placeholder="e.g. 5000"
                      value={withdrawForm.usdAmount} onChange={e => setWithdrawForm(f => ({ ...f, usdAmount: e.target.value }))} />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--color-text-muted)" }}>Recipient VASP</label>
                  <select className="input-field" value={withdrawForm.recipientVasp} onChange={e => setWithdrawForm(f => ({ ...f, recipientVasp: e.target.value }))}>
                    {vasps.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                    <option value="self">Self / Retail</option>
                  </select>
                </div>
                {parseFloat(withdrawForm.usdAmount) >= 1000 && (
                  <div>
                    <label className="block text-xs font-medium mb-1.5" style={{ color: "#fbbf24" }}>
                      TR Token (required ≥ $1,000 — from Travel Rule tab)
                    </label>
                    <input className="input-field font-mono text-xs" placeholder="TRT-… (from completed TR exchange)"
                      value={withdrawForm.travelRuleToken} onChange={e => setWithdrawForm(f => ({ ...f, travelRuleToken: e.target.value }))} />
                    <p className="text-xs mt-1" style={{ color: "var(--color-text-dim)" }}>
                      FATF Rec. 16 — complete TR exchange first, token auto-fills when exchange completes
                    </p>
                  </div>
                )}
                <button onClick={handleWithdraw}
                  disabled={loading || !withdrawForm.depositId || !withdrawForm.usdAmount}
                  className="btn-primary w-full"
                  style={{ padding: "0.75rem", background: "linear-gradient(135deg,#059669,#10b981)" }}>
                  {loading ? <><Loader2 size={16} className="animate-spin" /> Proving Membership…</> : <><Shield size={16} /> Prove Membership &amp; Withdraw</>}
                </button>
              </>
            )}
          </div>
        )}

        {/* ── Travel Rule Tab (Phase 3) ── */}
        {tab === "travel-rule" && (
          <div className="space-y-4">
            <div className="p-3 rounded-lg" style={{ background: "rgba(96,165,250,0.07)", border: "1px solid rgba(96,165,250,0.2)" }}>
              <div className="flex items-start gap-2">
                <Info size={13} style={{ color: "#60a5fa", flexShrink: 0, marginTop: 1 }} />
                <div className="text-xs space-y-1" style={{ color: "#93c5fd" }}>
                  <p className="font-semibold text-white">FATF Recommendation 16 — Two-Sided VASP Exchange</p>
                  <p>
                    Originator VASP sends an <strong>IVMS101-formatted message</strong> encrypted with AES-256-GCM.
                    Counterparty VASP acknowledges and returns a TR token. A Poseidon2 commitment is logged on Stellar
                    — without exposing PII to the public ledger.
                  </p>
                </div>
              </div>
            </div>

            {/* Counterparty VASP selector */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--color-text-muted)" }}>Counterparty VASP</label>
                <select className="input-field" value={trForm.counterpartyVaspId} onChange={e => setTrForm(f => ({ ...f, counterpartyVaspId: e.target.value }))}>
                  {vasps.map(v => <option key={v.id} value={v.id}>{v.name} ({v.jurisdiction})</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--color-text-muted)" }}>Asset &amp; Amount</label>
                <div className="flex gap-2">
                  <select className="input-field" style={{ width: "90px" }} value={trForm.asset} onChange={e => setTrForm(f => ({ ...f, asset: e.target.value }))}>
                    {ASSETS.map(a => <option key={a}>{a}</option>)}
                  </select>
                  <input type="number" className="input-field flex-1" placeholder="Amount (USD)"
                    value={trForm.amount} onChange={e => setTrForm(f => ({ ...f, amount: e.target.value }))} />
                </div>
              </div>
            </div>

            {/* Originator */}
            <div className="p-3 rounded-lg space-y-2" style={{ background: "rgba(6,9,16,0.7)", border: "1px solid rgba(59,130,246,0.2)" }}>
              <div className="flex items-center gap-1.5 mb-2">
                <div className="w-4 h-4 rounded-full bg-blue-500/20 flex items-center justify-center">
                  <ArrowRight size={9} style={{ color: "#60a5fa" }} />
                </div>
                <span className="text-xs font-semibold text-white">Originator (Covenant VASP)</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-dim)" }}>Full Name</label>
                  <input className="input-field text-xs" placeholder="Jane Smith" value={trForm.originatorName}
                    onChange={e => setTrForm(f => ({ ...f, originatorName: e.target.value }))} />
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-dim)" }}>Country (ISO)</label>
                  <input className="input-field text-xs" placeholder="US" maxLength={2} value={trForm.originatorCountry}
                    onChange={e => setTrForm(f => ({ ...f, originatorCountry: e.target.value.toUpperCase() }))} />
                </div>
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: "var(--color-text-dim)" }}>Account / Address (required)</label>
                <input className="input-field text-xs font-mono" placeholder="GBYD… (real Stellar address)"
                  value={trForm.originatorAccount} onChange={e => setTrForm(f => ({ ...f, originatorAccount: e.target.value }))} />
              </div>
            </div>

            {/* Beneficiary */}
            <div className="p-3 rounded-lg space-y-2" style={{ background: "rgba(6,9,16,0.7)", border: "1px solid rgba(16,185,129,0.2)" }}>
              <div className="flex items-center gap-1.5 mb-2">
                <div className="w-4 h-4 rounded-full bg-emerald-500/20 flex items-center justify-center">
                  <ArrowRight size={9} style={{ color: "#34d399" }} />
                </div>
                <span className="text-xs font-semibold text-white">Beneficiary ({vasps.find(v => v.id === trForm.counterpartyVaspId)?.name ?? "Counterparty VASP"})</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-dim)" }}>Full Name</label>
                  <input className="input-field text-xs" placeholder="John Doe" value={trForm.beneficiaryName}
                    onChange={e => setTrForm(f => ({ ...f, beneficiaryName: e.target.value }))} />
                </div>
                <div>
                  <label className="block text-xs mb-1" style={{ color: "var(--color-text-dim)" }}>Country (ISO)</label>
                  <input className="input-field text-xs" placeholder="SG" maxLength={2} value={trForm.beneficiaryCountry}
                    onChange={e => setTrForm(f => ({ ...f, beneficiaryCountry: e.target.value.toUpperCase() }))} />
                </div>
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: "var(--color-text-dim)" }}>Account / IBAN (required)</label>
                <input className="input-field text-xs font-mono" placeholder="GB29NWBK… (real account/IBAN)"
                  value={trForm.beneficiaryAccount} onChange={e => setTrForm(f => ({ ...f, beneficiaryAccount: e.target.value }))} />
              </div>
            </div>

            <button onClick={handleInitiateTR} disabled={loading || !trForm.amount}
              className="btn-primary w-full"
              style={{ padding: "0.75rem", background: "linear-gradient(135deg,#2563eb,#3b82f6)" }}>
              {loading ? <><Loader2 size={16} className="animate-spin" /> Initiating TR Exchange…</> : <><Send size={16} /> Initiate IVMS101 TR Exchange</>}
            </button>

            {/* TR Exchange Status Panel */}
            {trExchange && (
              <div className="p-4 rounded-lg space-y-3" style={{ background: "rgba(6,9,16,0.9)", border: "1px solid rgba(96,165,250,0.25)" }}>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">Exchange: {trExchange.exchangeId ?? trExchange.id}</span>
                  <TRStatusBadge status={trExchange.status} />
                </div>

                {/* Two-sided handshake flow */}
                <div className="flex items-center gap-2 py-3">
                  <div className="flex-1 text-center">
                    <div className="text-xs font-semibold" style={{ color: "#60a5fa" }}>Covenant VASP</div>
                    <div className="text-xs mt-0.5" style={{ color: "var(--color-text-dim)" }}>Originator</div>
                  </div>
                  <div className="flex-none flex flex-col items-center gap-1">
                    <div className="flex items-center gap-1">
                      <div className="h-px w-12" style={{ background: "#60a5fa" }} />
                      <ArrowRight size={12} style={{ color: "#60a5fa" }} />
                    </div>
                    <span className="text-xs" style={{ color: "#60a5fa" }}>IVMS101</span>
                    <div className="flex items-center gap-1">
                      {trExchange.status === "completed" || trExchange.status === "acknowledged" ? (
                        <>
                          <ArrowRight size={12} style={{ color: "#34d399", transform: "scaleX(-1)" }} />
                          <div className="h-px w-12" style={{ background: "#34d399" }} />
                        </>
                      ) : (
                        <>
                          <Clock size={10} style={{ color: "#475569" }} />
                          <div className="h-px w-12 border-dashed" style={{ borderColor: "#475569", borderTopWidth: 1 }} />
                        </>
                      )}
                    </div>
                    <span className="text-xs" style={{ color: trExchange.status === "completed" ? "#34d399" : "#475569" }}>
                      {trExchange.status === "completed" ? "Ack + Token" : "Awaiting…"}
                    </span>
                  </div>
                  <div className="flex-1 text-center">
                    <div className="text-xs font-semibold" style={{ color: "#34d399" }}>
                      {trExchange.counterpartyVasp?.name ?? trForm.counterpartyVaspId}
                    </div>
                    <div className="text-xs mt-0.5" style={{ color: "var(--color-text-dim)" }}>Beneficiary VASP</div>
                  </div>
                </div>

                <div className="space-y-1.5 text-xs">
                  {[
                    { label: "ZK Commitment", value: trExchange.zkCommitment?.slice(0, 24) + "…", mono: true },
                    { label: "Encrypted Payload", value: `${trExchange.encryptedPayloadSize ?? "?"} bytes (AES-256-GCM)`, mono: false },
                    { label: "IVMS Version", value: trExchange.ivmsVersion ?? "2023-01", mono: false },
                    { label: "Initiated", value: new Date(trExchange.initiatedAt).toLocaleTimeString(), mono: false },
                  ].map(row => (
                    <div key={row.label} className="flex justify-between">
                      <span style={{ color: "var(--color-text-dim)" }}>{row.label}</span>
                      <span className={row.mono ? "mono" : ""} style={{ color: "#94a3b8" }}>{row.value}</span>
                    </div>
                  ))}
                  {trExchange.status === "completed" && trExchange.trToken && (
                    <div className="mt-2 p-2 rounded" style={{ background: "rgba(16,185,129,0.1)", border: "1px solid rgba(16,185,129,0.2)" }}>
                      <div className="text-xs" style={{ color: "var(--color-text-dim)" }}>TR Token (use in withdrawal)</div>
                      <div className="mono text-xs mt-0.5" style={{ color: "#34d399", wordBreak: "break-all" }}>{trExchange.trToken}</div>
                    </div>
                  )}
                  {trExchange.counterpartyResponse?.reason && (
                    <div className="mt-2 p-2 rounded" style={{ background: "rgba(239,68,68,0.07)", border: "1px solid rgba(239,68,68,0.2)" }}>
                      <div className="text-xs" style={{ color: "#f87171" }}>Rejection reason: {trExchange.counterpartyResponse.reason}</div>
                    </div>
                  )}
                </div>

                {(trExchange.status === "pending" || trExchange.status === "acknowledged") && (
                  <button onClick={handlePollTR} disabled={loading || trPolling}
                    className="btn-secondary w-full text-xs" style={{ padding: "0.5rem" }}>
                    <RefreshCw size={12} className={trPolling ? "animate-spin" : ""} />
                    {trPolling ? "Polling automatically…" : "Refresh Status"}
                  </button>
                )}
              </div>
            )}

            {/* TR History */}
            {trHistory.length > 0 && (
              <div>
                <div className="label-sm mb-2">Recent TR Exchanges</div>
                <div className="space-y-2">
                  {trHistory.slice(0, 5).map(ex => (
                    <div key={ex.id} className="table-row text-xs">
                      <div className="flex-1 min-w-0">
                        <div className="font-medium text-white mono">{ex.id}</div>
                        <div style={{ color: "var(--color-text-dim)" }}>{ex.asset} · ${ex.amount?.toLocaleString?.()} · {ex.counterpartyVaspId}</div>
                      </div>
                      <TRStatusBadge status={ex.status} />
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── FATF Audit Tab ── */}
        {tab === "audit" && (
          <div className="space-y-4">
            {loading && (
              <div className="text-center py-6">
                <Loader2 size={24} className="animate-spin mx-auto mb-2" style={{ color: "#fbbf24" }} />
                <p className="text-sm" style={{ color: "var(--color-text-muted)" }}>Loading audit data…</p>
              </div>
            )}
            {auditData && !loading && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  {[
                    { label: "TR Required",       value: auditData.travelRule?.required ?? 0,          color: "#f87171" },
                    { label: "TR Completed",       value: auditData.travelRule?.completed ?? 0,         color: "#34d399" },
                    { label: "TR Compliance Rate", value: auditData.travelRule?.complianceRate ?? "N/A", color: "#60a5fa" },
                    { label: "Privacy Set Size",   value: auditData.privacySetSize ?? 0,                color: "#fbbf24" },
                  ].map(s => (
                    <div key={s.label} className="glass-subtle p-3">
                      <div className="text-xs mb-1" style={{ color: "var(--color-text-dim)" }}>{s.label}</div>
                      <div className="text-lg font-bold mono" style={{ color: s.color }}>{s.value}</div>
                    </div>
                  ))}
                </div>
                <div>
                  <div className="label-sm mb-2">Privacy Set Deposits</div>
                  {(auditData.deposits || []).length === 0 ? (
                    <p className="text-xs" style={{ color: "var(--color-text-dim)" }}>No deposits recorded</p>
                  ) : (
                    <div className="space-y-2">
                      {(auditData.deposits || []).map((d: any, i: number) => (
                        <div key={i} className="table-row text-xs">
                          <div className="flex-1 min-w-0">
                            <div className="font-medium text-white">{d.id}</div>
                            <div style={{ color: "var(--color-text-dim)" }}>{d.asset} · {d.amountBand} · {d.vasp}</div>
                          </div>
                          <TravelRuleBadge required={d.travelRuleRequired} completed={d.travelRuleCompleted} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="p-3 rounded-lg" style={{ background: "rgba(6,9,16,0.8)", border: "1px solid var(--color-border-subtle)" }}>
                  <div className="text-xs" style={{ color: "#64748b" }}>{auditData.fatfNote}</div>
                </div>
              </div>
            )}
            {!auditData && !loading && (
              <div className="text-center py-6">
                <button onClick={loadAudit} className="btn-secondary"><Activity size={14} /> Load FATF Audit Data</button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Membership proofs log */}
      {aspWithdrawals.length > 0 && (
        <div className="glass p-5">
          <div className="flex items-center gap-2 mb-4">
            <Shield size={14} style={{ color: "#34d399" }} />
            <h3 className="text-sm font-semibold text-white">Membership Proofs</h3>
            <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: "rgba(16,185,129,0.1)", color: "#34d399" }}>
              {aspWithdrawals.length} proven
            </span>
          </div>
          <div className="space-y-2">
            {aspWithdrawals.map(w => (
              <div key={w.id} className="table-row text-xs">
                <div className="w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0" style={{ background: "rgba(16,185,129,0.1)" }}>
                  <Shield size={13} style={{ color: "#34d399" }} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-white">{w.id}</div>
                  <div style={{ color: "var(--color-text-dim)" }}>Deposit: {w.depositId} · {w.asset} · {w.amountBand} → {w.recipientVasp}</div>
                  <div className="font-mono mt-0.5" style={{ color: "#475569" }}>proof: {w.membershipProof.slice(0, 20)}…</div>
                </div>
                <span className="text-xs px-2 py-0.5 rounded-full flex-shrink-0" style={{ background: "rgba(16,185,129,0.1)", color: "#34d399", border: "1px solid rgba(16,185,129,0.2)" }}>
                  ✓ Proven
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Technical note */}
      <div className="glass p-5">
        <div className="flex items-start gap-3">
          <Globe size={14} style={{ color: "#60a5fa", flexShrink: 0, marginTop: 2 }} />
          <div className="text-xs space-y-1.5" style={{ color: "#64748b" }}>
            <p className="font-semibold" style={{ color: "#94a3b8" }}>Production ASP Architecture</p>
            <p>
              Privacy sets use a Poseidon2 Merkle tree on Soroban. Withdrawals prove membership via
              the <code className="mono px-1 rounded" style={{ background: "rgba(59,130,246,0.1)", color: "#7dd3fc" }}>private_settlement.nr</code> circuit.
              Travel Rule exchanges use IVMS101 v2023-01 over AES-256-GCM (simulating VASP-to-VASP TLS bridge).
              Only a Poseidon2 commitment of the TR event is recorded on-chain — PII stays off-ledger.
            </p>
            <a href="https://www.fatf-gafi.org/en/topics/virtual-assets.html" target="_blank" rel="noopener noreferrer"
              className="flex items-center gap-1 hover:underline" style={{ color: "#60a5fa" }}>
              <ExternalLink size={10} /> FATF Virtual Asset Guidance
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
